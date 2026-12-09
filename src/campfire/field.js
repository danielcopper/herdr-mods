import { div } from "gpui-kit";
import { Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { NO_CAPABILITIES, VERBS } from "./conversation.js";
import { freshId } from "./ids.js";
import { Stopper } from "./stopper.js";
import { LINE_SIZE, arrowUp, dot, drawLine, statusLine, stopSquare } from "./look.js";
import { ICON_BUTTON, iconButton } from "../../lib/button.js";
import { REBOUND, enterFallback } from "../../lib/enter.js";

export const FIELD_ROWS = 8;
export const FIELD_SIZE = 14;
export const LOCKED_OPACITY = 0.45;
export const FIELD_PY = 8;
export const FIELD_BORDER = 1;
export const LOCKED_HEIGHT = ICON_BUTTON + 2 * (FIELD_PY + FIELD_BORDER);
export const FIELD_CONTEXT = "CampfireField";
export const RECALL_CONTEXT = "CampfireRecall";
export const FIELD_ACTIONS = {
  send: "campfire_send",
  queue: "campfire_queue",
  queueNext: "campfire_queue_next",
  sendNow: "campfire_send_now",
  leave: "campfire_leave_field",
  older: "campfire_recall_older",
  newer: "campfire_recall_newer",
};
export const FIELD_KEYS = [
  { keystroke: "enter", action: FIELD_ACTIONS.send, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "ctrl-x", action: FIELD_ACTIONS.queueNext, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "alt-enter", action: FIELD_ACTIONS.queue, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "ctrl-enter", action: FIELD_ACTIONS.sendNow, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "escape", action: FIELD_ACTIONS.leave, context: `${FIELD_CONTEXT} > Input` },
  { keystroke: "up", action: FIELD_ACTIONS.older, context: `${RECALL_CONTEXT} > Input` },
  { keystroke: "down", action: FIELD_ACTIONS.newer, context: `${RECALL_CONTEXT} > Input` },
];
export const FIELD_TEXT = {
  placeholder: "Nachricht an Claude Code",
  send: "Senden",
  stop: "Stop",
  queued: "Wartet",
  steer: "Jetzt senden",
  takeBack: "Zurück ins Feld",
  discard: "Verwerfen",
  failed: (reason) => `Nicht gesendet: ${reason}`,
  notConnected: "campfire-claude meldet sich nicht",
  notSentNow: (reason) => `Nicht jetzt gesendet: ${reason}`,
  notTakenOut: (reason) => `Nicht aus der Warteschlange genommen: ${reason}`,
  went: "Schon an Claude Code gesendet.",
  notStopped: (reason) => `Die Antwort hält nicht an: ${reason}`,
  rebound: REBOUND,
  armed: "Strg+X: Enter reiht ein, Esc bricht ab",
  notBound: (reason) => `Enter, Strg+X, Alt+Enter, Strg+Enter, Esc und die Pfeiltasten im Textfeld sind nicht gebunden: ${reason}`,
};
export const LANES = { steer: "steer", queue: "queue" };
const SENDS = new Set([FIELD_ACTIONS.send, FIELD_ACTIONS.queue, FIELD_ACTIONS.queueNext, FIELD_ACTIONS.sendNow]);

export const historyOf = (rows) =>
  rows.filter((row) => row.kind === "user" && !row.command && row.text.trim() !== "").map((row) => row.text)
    .filter((text, i, all) => text !== all[i - 1]);

const joined = (texts) => [...new Set(texts)].filter((text) => text.trim() !== "").join("\n\n");

export class Field {
  constructor(chat, cx) {
    this.chat = chat;
    this.input = TextareaState.new({ placeholder: FIELD_TEXT.placeholder });
    this.input.set_auto_grow(1, FIELD_ROWS);
    this.recalled = null;
    this.outbox = [];
    this.capabilities = NO_CAPABILITIES;
    this.served = [];
    this.unstopped = "";
    this.answering = false;
    this.stopper = new Stopper(chat, () => this.answering);
    this.gone = new Set();
    this.returning = new Set();
    this.reclaimed = new Set();
    this.setProblem("");
    this.keysProblem = "";
    this.armed = false;
    this.hasKeyboard = false;
    this.enter = enterFallback(this.input, {
      rebind: (cx) => this.bindKeys(cx),
      enter: (cx) => this.pressed(FIELD_ACTIONS.send, cx),
      enterNow: (cx) => this.pressed(FIELD_ACTIONS.sendNow, cx),
      rebound: (cx) => {
        this.setProblem(FIELD_TEXT.rebound);
        cx.notify();
      },
      changed: (cx) => this.edited(cx),
    });
    this.input.on("submit", (e, cx) => this.enter.submit(e, cx));
    this.input.on("focus", (_e, cx) => this.keyboard(true, cx));
    this.input.on("blur", (_e, cx) => {
      this.keyboard(false, cx);
      this.otherKey(cx);
    });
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

  pressed(action, cx) {
    if (this.chat.locked() && SENDS.has(action)) return;
    const armed = this.armed;
    this.armed = false;
    if (armed) cx.notify();
    const run = {
      [FIELD_ACTIONS.send]: () => this.send(armed ? LANES.queue : LANES.steer, cx),
      [FIELD_ACTIONS.queue]: () => this.send(LANES.queue, cx),
      [FIELD_ACTIONS.queueNext]: () => this.cutOrArm(cx),
      [FIELD_ACTIONS.sendNow]: () => this.sendNow(cx),
      [FIELD_ACTIONS.leave]: () => armed || this.chat.leaveField(cx),
      [FIELD_ACTIONS.older]: () => this.recall(true, cx),
      [FIELD_ACTIONS.newer]: () => this.recall(false, cx),
    };
    run[action]();
  }

  // Bound alone, not as gpui's two-key Ctrl+X Enter, which gpui drops after one second.
  cutOrArm(cx) {
    const { start, end } = this.input.selected_range();
    if (start === end) {
      if (!this.offersLane(LANES.queue)) return;
      this.armed = true;
      return cx.notify();
    }
    cx.write_to_clipboard(this.input.value().slice(start, end));
    // replace() empties every cursor's selection; set_selected_range keeps only the one copied.
    this.input.set_selected_range({ start, end });
    this.input.replace("");
  }

  keyboard(has, cx) {
    this.hasKeyboard = has;
    cx.notify();
  }

  otherKey(cx) {
    if (!this.armed) return;
    this.armed = false;
    cx.notify();
  }

  setText(text) {
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
    this.enter.reset(text);
  }

  putBack(texts) {
    this.recalled = null;
    this.setText(joined([...texts, this.input.value()]));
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
    const at = (this.recalled?.at ?? -1) + (older ? 1 : -1);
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

  empty() {
    return this.input.value().trim() === "";
  }

  taken(cx, more = false) {
    if (this.empty() && !more) return null;
    if (!this.chat.canSend()) {
      this.setProblem(FIELD_TEXT.failed(FIELD_TEXT.notConnected));
      cx.notify();
      return null;
    }
    const text = this.input.value();
    this.recalled = null;
    this.setText("");
    return text;
  }

  setProblem(text, state = "failed") {
    this.problem = { text, state };
  }

  offers(verb) {
    return this.capabilities.verbs.includes(verb);
  }

  offersLane(lane) {
    return this.offers(VERBS.send) && this.capabilities.lanes.includes(lane);
  }

  send(lane, cx) {
    if (!this.offersLane(lane)) return;
    const text = this.taken(cx);
    if (text !== null) this.post({ id: freshId("m"), text }, lane, cx);
  }

  canSendNow() {
    return this.offers(VERBS.stop) && this.offersLane(LANES.queue);
  }

  sendNow(cx) {
    if (!this.canSendNow()) return;
    const queued = this.offers(VERBS.discard) ? this.shownAbove().filter((m) => m.state === "queued") : [];
    const text = this.taken(cx, queued.length > 0);
    if (text === null) return;
    const stopping = this.answering || this.stopper.reportsRunning();
    cx.spawn(async (cx) => {
      const texts = [];
      let problem = "";
      const answers = await Promise.all(queued.map((m) => this.chat.tell(VERBS.discard, { id: m.id })));
      queued.forEach((m, i) => {
        const told = answers[i];
        if (!told.ok) problem = FIELD_TEXT.notTakenOut(told.reason);
        else if (!told.went) {
          this.gone.add(m.id);
          texts.push(m.text);
        }
      });
      const stop = stopping ? await this.stopper.stop(cx) : { ok: true };
      if (!stop.ok) problem = FIELD_TEXT.notStopped(stop.reason);
      const together = joined([...texts, text]);
      if (together) this.post({ id: freshId("m"), text: together }, LANES.queue, cx);
      if (problem) this.setProblem(problem);
      if (!together) this.chat.told(cx);
    });
  }

  post({ id, text }, lane, cx) {
    this.setProblem("");
    const sending = { id, text, state: "sending", acked: false };
    this.outbox = [...this.outbox.filter((m) => m.id !== id), sending];
    this.chat.sent(cx);
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(VERBS.send, { id, text, lane });
      if (told.ok) sending.acked = true;
      else if (this.served.some((m) => m.id === id)) {
        this.outbox = this.outbox.filter((m) => m !== sending);
        this.setProblem(FIELD_TEXT.notSentNow(told.reason));
      } else Object.assign(sending, { state: "failed", reason: told.reason });
      this.chat.told(cx);
    });
  }

  takeOut(m, verb, cx) {
    const back = verb === VERBS.takeBack;
    if (m.local) {
      this.outbox = this.outbox.filter((o) => o.id !== m.id);
      if (back) this.putBack([m.text]);
      return cx.notify();
    }
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(verb, { id: m.id });
      if (!told.ok) this.setProblem(FIELD_TEXT.notTakenOut(told.reason));
      else if (told.went) this.setProblem(FIELD_TEXT.went, "idle");
      else {
        this.gone.add(m.id);
        this.outbox = this.outbox.filter((o) => o.id !== m.id);
        if (back) this.putBack([m.text]);
        this.setProblem("");
      }
      this.chat.told(cx);
    });
  }

  stop(cx) {
    cx.spawn(async (cx) => {
      const told = await this.stopper.stop(cx);
      this.setProblem(told.ok ? "" : FIELD_TEXT.notStopped(told.reason));
      this.chat.told(cx);
    });
  }

  update(live, cx, capabilities = this.capabilities) {
    this.capabilities = capabilities;
    this.unstopped = live.unstopped;
    this.answering = live.connected && live.answering;
    const messages = live.messages;
    this.served = messages;
    const ids = new Set(messages.map((m) => m.id));
    for (const id of this.gone) if (!ids.has(id)) this.gone.delete(id);
    const returned = messages.filter((m) => m.state === "returned" && !this.returning.has(m.id));
    if (!returned.length) return;
    for (const m of returned) this.returning.add(m.id);
    this.putBack(returned.filter((m) => !this.reclaimed.has(m.id)).map((m) => m.text));
    if (!this.offers(VERBS.takeBack)) return;
    cx.spawn(async (cx) => {
      await Promise.all(returned.map((m) => this.chat.tell(VERBS.takeBack, { id: m.id })));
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
  reclaim() {
    const lost = [
      ...this.served.filter((m) => m.state === "failed"),
      ...this.outbox.filter((m) => m.state === "failed" || !m.acked),
    ];
    this.outbox = [];
    for (const m of lost) this.reclaimed.add(m.id);
    if (lost.length) this.putBack(lost.map((m) => m.text));
  }

  rowsBeside(ids) {
    return this.outbox.filter((m) => m.state === "sending" && !ids.has(m.id)).map(({ id, text }) => ({ id, kind: "user", text }));
  }

  shownAbove() {
    const shown = this.served.filter((m) => (m.state === "queued" || m.state === "failed") && !this.gone.has(m.id));
    const ids = new Set(this.served.map((m) => m.id));
    return [...shown, ...this.outbox.filter((m) => m.state === "failed" && !ids.has(m.id)).map((m) => ({ ...m, local: true }))];
  }

  message(m, look) {
    const { t } = look;
    const id = `campfire-message-${m.id}`;
    const action = (key, label, run) => ({ key, label, run });
    const actions = [
      this.offersLane(LANES.steer) && !this.chat.locked() && action("send", FIELD_TEXT.steer, (cx) => this.post(m, LANES.steer, cx)),
      (m.local || this.offers(VERBS.takeBack)) && action("take-back", FIELD_TEXT.takeBack, (cx) => this.takeOut(m, VERBS.takeBack, cx)),
      (m.local || this.offers(VERBS.discard)) && action("discard", FIELD_TEXT.discard, (cx) => this.takeOut(m, VERBS.discard, cx)),
    ].filter(Boolean);
    const queued = m.state === "queued";
    return drawLine(look, {
      id,
      mark: dot(t, queued ? "idle" : "failed"),
      name: queued ? FIELD_TEXT.queued : FIELD_TEXT.failed(m.reason ?? ""),
      wraps: !queued,
      detail: m.text.split("\n")[0],
      uiDetail: true,
      lit: true,
      measure: actions.map((a, i) => div().id(`${id}-${a.key}`).cursor_pointer().text_size(LINE_SIZE).text_color(i === 0 ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => a.run(cx)).child(a.label)),
    });
  }

  draw(look, column, padding, approvalRows) {
    const { t } = look;
    const above = this.shownAbove();
    const problems = [
      ["campfire-field-problem", this.problem.text, this.problem.state],
      ["campfire-field-unstopped", this.unstopped && FIELD_TEXT.notStopped(this.unstopped), "failed"],
      ["campfire-field-keys", this.keysProblem, "failed"],
      ["campfire-field-armed", this.armed && FIELD_TEXT.armed, "idle"],
    ].filter(([, text]) => text);
    const sends = this.offers(VERBS.send);
    const locked = this.chat.locked();
    const stops = (this.answering || this.stopper.reportsRunning()) && this.offers(VERBS.stop);
    const control = stops
      ? iconButton(t, "campfire-stop", stopSquare(t), false, (cx) => this.stop(cx), FIELD_TEXT.stop)
      : sends && !locked && iconButton(t, "campfire-send", arrowUp(t.surface), true, (cx) => this.send(LANES.steer, cx), FIELD_TEXT.send, { disabled: this.empty() });
    const box = h_flex().id("campfire-field").w_full().items_end().gap(10).pl(14).pr(8).py(FIELD_PY).rounded(10).border(FIELD_BORDER)
      .border_color(this.hasKeyboard ? t.input : t.border).bg(t.surface).when(locked, (el) => el.min_h(LOCKED_HEIGHT))
      .key_context(this.recalling() ? `${FIELD_CONTEXT} ${RECALL_CONTEXT}` : FIELD_CONTEXT)
      .map((el) => Object.values(FIELD_ACTIONS).reduce((el, action) => el.on_action(action, (_e, cx) => {
        cx.stop_propagation();
        this.pressed(action, cx);
      }), el))
      // A key a binding takes reaches neither: the field's own (Backspace, arrows) end the Ctrl+X at their release.
      .on_key_down((e, cx) => e.key !== "enter" && this.otherKey(cx))
      .on_key_up((e, cx) => e.key !== "x" && this.otherKey(cx))
      .child(div().flex_1().min_w(0).py(2.5)
        .child(Textarea.new(this.input).w_full().text_size(FIELD_SIZE).text_color(t.foreground).disabled(locked).when(locked, (el) => el.opacity(LOCKED_OPACITY))))
      .when(Boolean(control), (el) => el.child(control));
    const row = sends ? box : h_flex().w_full().justify_end().child(control);
    return h_flex().id("campfire-bottom").w_full().justify_center().px(padding).pt(6).pb(16).flex_none()
      .child(v_flex().w_full().max_w(column).gap(10)
        .children(approvalRows)
        .children(above.map((m) => this.message(m, look)))
        .children(problems.map(([id, text, state]) => statusLine(look, { id, text, state })))
        .when(sends || Boolean(control), (el) => el.child(row)));
  }
}
