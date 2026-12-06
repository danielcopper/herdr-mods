import { div } from "gpui-kit";
import { Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { NOW_PATH, SEND_PATH, STOP_PATH } from "./conversation.js";
import { freshId } from "./ids.js";
import { button } from "../../lib/button.js";
import { REBOUND, enterFallback } from "../../lib/enter.js";

export const FIELD_ROWS = 8;
export const FIELD_CONTEXT = "CampfireField";
export const RECALL_CONTEXT = "CampfireRecall";
export const FIELD_ACTIONS = {
  send: "campfire_send",
  sendNow: "campfire_send_now",
  leave: "campfire_leave_field",
  older: "campfire_recall_older",
  newer: "campfire_recall_newer",
};
export const FIELD_KEYS = [
  { keystroke: "enter", action: FIELD_ACTIONS.send, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "ctrl-enter", action: FIELD_ACTIONS.sendNow, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "escape", action: FIELD_ACTIONS.leave, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "up", action: FIELD_ACTIONS.older, context: `${RECALL_CONTEXT} > Input` },
  { keystroke: "down", action: FIELD_ACTIONS.newer, context: `${RECALL_CONTEXT} > Input` },
];
export const FIELD_TEXT = {
  placeholder: "Nachricht an Claude Code",
  send: "Senden",
  stop: "Stopp",
  queued: "Wartet",
  sendNow: "Jetzt senden",
  failed: (reason) => `Nicht gesendet: ${reason}`,
  resend: "Erneut senden",
  notConnected: "campfire-claude meldet sich nicht",
  notSentNow: (reason) => `Nicht jetzt gesendet: ${reason}`,
  notStopped: (reason) => `Die Antwort hält nicht an: ${reason}`,
  rebound: REBOUND,
  notBound: (reason) => `Enter, Strg+Enter, Esc und die Pfeiltasten im Textfeld sind nicht gebunden: ${reason}`,
};

export const historyOf = (rows) =>
  rows.filter((row) => row.kind === "user" && !row.command && row.text.trim() !== "").map((row) => row.text)
    .filter((text, i, all) => text !== all[i - 1]);

export class Field {
  constructor(chat, cx) {
    this.chat = chat;
    this.input = TextareaState.new({ placeholder: FIELD_TEXT.placeholder });
    this.input.set_auto_grow(1, FIELD_ROWS);
    this.recalled = null;
    this.outbox = [];
    this.problem = "";
    this.keysProblem = "";
    this.enter = enterFallback(this.input, {
      rebind: (cx) => this.bindKeys(cx),
      enter: (cx) => this.send(false, cx),
      enterNow: (cx) => this.send(true, cx),
      rebound: (cx) => {
        this.problem = FIELD_TEXT.rebound;
        cx.notify();
      },
      changed: (cx) => this.edited(cx),
    });
    this.input.on("submit", (e, cx) => this.enter.submit(e, cx));
    this.bindKeys(cx);
  }

  bindKeys(cx) {
    try {
      const count = cx.bind_keys(FIELD_KEYS);
      this.keysProblem = count === FIELD_KEYS.length ? "" : FIELD_TEXT.notBound(`${count} von ${FIELD_KEYS.length} gebunden`);
    } catch (e) {
      this.keysProblem = FIELD_TEXT.notBound(String(e?.message ?? e));
    }
  }

  setText(text) {
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.enter.reset(text);
  }

  edited(cx) {
    if (this.recalled && this.input.value() !== this.recalled.text) this.recalled = null;
    cx.notify();
  }

  recalling() {
    const text = this.input.value();
    return text === "" || (this.recalled !== null && text === this.recalled.text);
  }

  recall(older, cx) {
    const history = historyOf(this.chat.rows);
    const at = this.recalled ? this.recalled.at + (older ? 1 : -1) : older ? 0 : -1;
    if (at >= history.length) return;
    if (at < 0) {
      this.recalled = null;
      this.setText("");
    } else {
      this.recalled = { at, text: history[history.length - 1 - at] };
      this.setText(this.recalled.text);
    }
    cx.notify();
  }

  send(now, cx) {
    const text = this.input.value();
    if (text.trim() === "") return;
    if (!this.chat.canSend()) {
      this.problem = FIELD_TEXT.failed(FIELD_TEXT.notConnected);
      return cx.notify();
    }
    this.recalled = null;
    this.setText("");
    this.post({ id: freshId("m"), text }, now, cx);
  }

  post({ id, text }, now, cx) {
    this.problem = "";
    const sending = { id, text, state: "sending", acked: false };
    this.outbox = [...this.outbox.filter((m) => m.id !== id), sending];
    this.chat.sent(cx);
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(SEND_PATH, { id, text, ...(now ? { now: true } : {}) });
      if (told.ok) sending.acked = true;
      else Object.assign(sending, { state: "failed", reason: told.reason });
      this.chat.told(cx);
    });
  }

  sendNow(id, cx) {
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(NOW_PATH, { id });
      this.problem = told.ok ? "" : FIELD_TEXT.notSentNow(told.reason);
      this.chat.told(cx);
    });
  }

  stop(cx) {
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(STOP_PATH, {});
      this.problem = told.ok ? "" : FIELD_TEXT.notStopped(told.reason);
      this.chat.told(cx);
    });
  }

  // The sent messages the helper process has taken: a poll that starts after it took them serves them.
  acked() {
    return new Set(this.outbox.filter((m) => m.acked).map((m) => m.id));
  }

  settled(ids) {
    if (ids.size) this.outbox = this.outbox.filter((m) => !ids.has(m.id));
  }

  // Not sent again: the next helper process may serve another conversation (/clear, /resume).
  reclaim(served) {
    const lost = [...served.filter((m) => m.state === "failed"), ...this.outbox.filter((m) => m.state === "failed" || !m.acked)];
    this.outbox = [];
    if (!lost.length) return;
    this.recalled = null;
    this.setText([...new Set(lost.map((m) => m.text)), this.input.value()].filter((text) => text.trim() !== "").join("\n\n"));
  }

  rowsBeside(ids) {
    return this.outbox.filter((m) => m.state === "sending" && !ids.has(m.id)).map(({ id, text }) => ({ id, kind: "user", text }));
  }

  shownAbove(served) {
    const ids = new Set(served.map((m) => m.id));
    return [...served, ...this.outbox.filter((m) => m.state === "failed" && !ids.has(m.id))];
  }

  message(m, t) {
    const queued = m.state === "queued";
    return h_flex().id(`campfire-message-${m.id}`).w_full().gap(10).items_center().px(10).py(6).rounded(8).bg(t.raised)
      .child(div().flex_none().text_size(12).text_color(t.muted).child(queued ? FIELD_TEXT.queued : FIELD_TEXT.failed(m.reason ?? "")))
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).truncate().child(m.text.split("\n")[0]))
      .child(button(t, `campfire-message-${m.id}-button`, queued ? FIELD_TEXT.sendNow : FIELD_TEXT.resend, false, (cx) =>
        queued ? this.sendNow(m.id, cx) : this.post(m, false, cx)).flex_none());
  }

  draw(t, { messages, unstopped, working, column, padding }) {
    const above = this.shownAbove(messages);
    const problems = [
      ["campfire-field-problem", this.problem],
      ["campfire-field-unstopped", unstopped && FIELD_TEXT.notStopped(unstopped)],
      ["campfire-field-keys", this.keysProblem],
    ].filter(([, text]) => text);
    const box = h_flex().id("campfire-field").flex_1().min_w(0).px(12).py(8).rounded(10).border(1).border_color(t.border).bg(t.background)
      .key_context(this.recalling() ? `${FIELD_CONTEXT} ${RECALL_CONTEXT}` : FIELD_CONTEXT)
      .on_action(FIELD_ACTIONS.send, (_e, cx) => (cx.stop_propagation(), this.send(false, cx)))
      .on_action(FIELD_ACTIONS.sendNow, (_e, cx) => (cx.stop_propagation(), this.send(true, cx)))
      .on_action(FIELD_ACTIONS.leave, (_e, cx) => (cx.stop_propagation(), this.chat.leaveField(cx)))
      .on_action(FIELD_ACTIONS.older, (_e, cx) => (cx.stop_propagation(), this.recall(true, cx)))
      .on_action(FIELD_ACTIONS.newer, (_e, cx) => (cx.stop_propagation(), this.recall(false, cx)))
      .child(Textarea.new(this.input).flex_1().text_size(13.5).text_color(t.foreground));
    return h_flex().id("campfire-bottom").w_full().justify_center().px(padding).py(10).flex_none().border_t(1).border_color(t.border)
      .child(v_flex().w_full().max_w(column).gap(8)
        .children(above.map((m) => this.message(m, t)))
        .children(problems.map(([id, text]) => div().id(id).text_size(12).text_color(t.muted).child(text)))
        .child(h_flex().w_full().gap(8).items_end()
          .child(box)
          .child((working
            ? button(t, "campfire-stop", FIELD_TEXT.stop, false, (cx) => this.stop(cx))
            : button(t, "campfire-send", FIELD_TEXT.send, true, (cx) => this.send(false, cx))).flex_none())));
  }
}
