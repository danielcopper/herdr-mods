import { div } from "gpui-kit";
import { Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { NOW_PATH, SEND_PATH, STOP_PATH } from "./conversation.js";
import { takeBackEnter } from "../../lib/enter.js";

export const FIELD_ROWS = 8;
export const FIELD_CONTEXT = "CampfireField";
// Only while the field is empty or holds an unedited recalled message do the arrow keys recall; else they move the cursor.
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
  rebound: "Tasten neu gebunden – bitte Enter noch einmal",
  notBound: (reason) => `Enter, Strg+Enter, Esc und die Pfeiltasten im Textfeld sind nicht gebunden: ${reason}`,
};

// The field sends no command of Claude Code's prompt: a slash command, or a shell command after "!".
const isCommand = (text) => text.startsWith("/") || text.startsWith("! ");

export const historyOf = (rows) =>
  rows.filter((row) => row.kind === "user" && row.text.trim() !== "" && !isCommand(row.text)).map((row) => row.text)
    .filter((text, i, all) => text !== all[i - 1]);

const hexOf = (n, digits) => n.toString(16).padStart(digits, "0").slice(-digits);
export const messageId = () => `m${hexOf(Date.now(), 12)}${hexOf(Math.floor(Math.random() * 0x100000000), 8)}${hexOf(Math.floor(Math.random() * 0x100000000), 8)}`;

export class Field {
  constructor(chat, cx) {
    this.chat = chat;
    this.input = TextareaState.new({ placeholder: FIELD_TEXT.placeholder });
    this.input.set_auto_grow(1, FIELD_ROWS);
    this.before = "";
    this.now = "";
    this.recalled = null;
    this.outbox = [];
    this.problem = "";
    this.input.on("change", (_e, cx) => this.edited(cx));
    // A plain Enter or Ctrl+Enter gets here only where FIELD_KEYS are
    // missing (dropped by a load of keys.json), after herdr put a line break
    // in place of each selection and told "change".
    this.input.on("submit", (e, cx) => {
      if (e?.shift) return;
      this.now = this.before;
      this.bindKeys(cx);
      if (!takeBackEnter(this.input, this.before)) {
        this.problem = FIELD_TEXT.rebound;
        return cx.notify();
      }
      this.send(Boolean(e?.secondary), cx);
    });
    this.bindKeys(cx);
  }

  bindKeys(cx) {
    try {
      const count = cx.bind_keys(FIELD_KEYS);
      if (count !== FIELD_KEYS.length) this.problem = FIELD_TEXT.notBound(`${count} von ${FIELD_KEYS.length} gebunden`);
    } catch (e) {
      this.problem = FIELD_TEXT.notBound(String(e?.message ?? e));
    }
  }

  setText(text) {
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.before = this.now = text;
  }

  edited(cx) {
    this.before = this.now;
    this.now = this.input.value();
    if (this.recalled && this.now !== this.recalled.text) this.recalled = null;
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
    this.post({ id: messageId(), text }, now, cx);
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

  forget() {
    this.outbox = [];
  }

  rowsBeside(ids) {
    return this.outbox.filter((m) => m.state === "sending" && !ids.has(m.id)).map(({ id, text }) => ({ id, kind: "user", text }));
  }

  waiting(served) {
    const ids = new Set(served.map((m) => m.id));
    return [...served, ...this.outbox.filter((m) => m.state === "failed" && !ids.has(m.id))];
  }

  message(m, t) {
    const queued = m.state === "queued";
    return h_flex().id(`campfire-message-${m.id}`).w_full().gap(10).items_center().px(10).py(6).rounded(8).bg(t.raised)
      .child(div().flex_none().text_size(12).text_color(t.muted).child(queued ? FIELD_TEXT.queued : FIELD_TEXT.failed(m.reason ?? "")))
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).truncate().child(m.text.split("\n")[0]))
      .child(fieldButton(t, `campfire-message-${m.id}-button`, queued ? FIELD_TEXT.sendNow : FIELD_TEXT.resend, false, (cx) =>
        queued ? this.sendNow(m.id, cx) : this.post(m, false, cx)));
  }

  draw(t, { messages, working, column, padding }) {
    const waiting = this.waiting(messages);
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
        .children(waiting.map((m) => this.message(m, t)))
        .when(Boolean(this.problem), (el) => el.child(div().id("campfire-field-problem").text_size(12).text_color(t.muted).child(this.problem)))
        .child(h_flex().w_full().gap(8).items_end()
          .child(box)
          .child(working
            ? fieldButton(t, "campfire-stop", FIELD_TEXT.stop, false, (cx) => this.stop(cx))
            : fieldButton(t, "campfire-send", FIELD_TEXT.send, true, (cx) => this.send(false, cx)))));
  }
}

function fieldButton(t, id, label, primary, action) {
  return div().id(id).flex_none().px(12).py(7).rounded(6).text_size(12).cursor_pointer()
    .bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .hover((s) => s.bg(primary ? t.accent : t.hover))
    .on_click((_e, cx) => action(cx))
    .child(label);
}
