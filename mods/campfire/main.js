// Built from src/campfire/ and lib/ by `mise run build`; edit the modules there, not this file.

import { PathBuilder, View, div, image } from "gpui-kit";
import { Scrollbar, TextView, Textarea, TextareaState, VirtualListScrollHandle, h_flex, v_flex, v_virtual_list } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, focused, hc, home, nextCommand, notify, panes, props, readTextFile, run, settings, spaces, terminals, theme } from "herdr";

// ==== src/campfire/terminals.js ====

export const labelsOf = (list, terminal) => list.find((t) => t.address === terminal)?.labels ?? {};

// ==== lib/machine.js ====

// An id of another machine carries that machine's name before a "/".

export const onThisMachine = (id) => !String(id).includes("/");

// ==== src/campfire/conversation.js ====

export const LABEL = "campfire";
export const CONVERSATION_PATH = "/conversation";
export const TOKEN_HEADER = "x-campfire-token";
export const VERBS = { send: "send", stop: "stop", takeBack: "take-back", discard: "discard", reply: "reply" };
export const APPROVAL_CHOICES = { once: "once", always: "always", reject: "reject" };
export const ON_SCREEN_HEADER = "x-campfire-on-screen";
export const NO_CAPABILITIES = { verbs: [], lanes: [] };
const HELPER_ADDRESS = /^(http:\/\/127\.0\.0\.1:\d{1,5})#([0-9a-f]{32})$/;

// A terminal of another machine is not served yet.
export function helperAddress(list, terminal) {
  if (!terminal || !onThisMachine(terminal)) return null;
  const label = labelsOf(list, terminal)[LABEL];
  return typeof label === "string" && HELPER_ADDRESS.test(label) ? label : null;
}

function conversationRequest(address, version, onScreen) {
  const [, origin, token] = HELPER_ADDRESS.exec(address);
  const asked = version === null ? "" : `?version=${version}`;
  return [`${origin}${CONVERSATION_PATH}${asked}`, { headers: { [TOKEN_HEADER]: token, ...(onScreen ? { [ON_SCREEN_HEADER]: "1" } : {}) } }];
}

const KINDS = new Set(["user", "answer", "output", "thinking"]);
const STATES = new Set(["busy", "waiting", "idle"]);
const isMessage = (m) =>
  typeof m?.id === "string" && typeof m.text === "string" && (m.state === "queued" || m.state === "returned" || (m.state === "failed" && typeof m.reason === "string"));
const words = (list) => (Array.isArray(list) ? list.filter((w) => typeof w === "string") : []);
const SHOWN_CHOICES = new Set(Object.values(APPROVAL_CHOICES));
const optional = (v) => v === undefined || typeof v === "string";
const isField = (f) => typeof f?.name === "string" && typeof f.text === "string";
const isApproval = (a) =>
  typeof a?.id === "string" && typeof a.tool === "string" && typeof a.command === "string" && [a.description, a.rule, a.agent].every(optional) &&
  (a.fields === undefined || (Array.isArray(a.fields) && a.fields.every(isField)));
const approvalOf = ({ id, tool, command, description, fields, rule, agent, choices }) => ({
  id, tool, command, ...(description ? { description } : {}), ...(fields?.length ? { fields: fields.map(({ name, text }) => ({ name, text })) } : {}),
  ...(rule ? { rule } : {}), ...(agent ? { agent } : {}),
  choices: words(choices).filter((c) => SHOWN_CHOICES.has(c) && (c !== APPROVAL_CHOICES.always || rule)),
});
const isRow = (row) =>
  typeof row?.id === "string" && KINDS.has(row.kind) && typeof row.text === "string" && (row.ms === undefined || (row.kind === "thinking" && Number.isFinite(row.ms)));

function readRows(rows) {
  const read = rows.filter(isRow);
  return { rows: read, dropped: rows.length - read.length };
}

// Asked with the version it holds, the helper leaves the rows out: the
// answer then has no rows of its own.
function parseConversation(text, asked) {
  const answer = JSON.parse(text);
  const version = Number.isInteger(answer?.version) ? answer.version : null;
  const rows = answer?.rows;
  if (!Array.isArray(rows) && (version === null || version !== asked)) throw new Error("keine Zeilen in der Antwort");
  const live = answer?.live;
  const liveRows = readRows(Array.isArray(live?.rows) ? live.rows : []);
  return {
    version,
    capabilities: { verbs: words(answer?.capabilities?.verbs), lanes: words(answer?.capabilities?.lanes) },
    ...(Array.isArray(rows) ? readRows(rows) : {}),
    live: {
      connected: live?.connected === true,
      state: STATES.has(live?.state) ? live.state : "idle",
      answering: live?.answering === true,
      rows: liveRows.rows,
      dropped: liveRows.dropped,
      messages: Array.isArray(live?.messages) ? live.messages.filter(isMessage).map(({ id, text, state, reason }) => ({ id, text, state, ...(state === "failed" ? { reason } : {}) })) : [],
      unstopped: typeof live?.unstopped === "string" ? live.unstopped : "",
      approvals: Array.isArray(live?.approvals) ? live.approvals.filter(isApproval).map(approvalOf).filter((a) => a.choices.length > 0) : [],
    },
  };
}

function jsonOf(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function helperError(body) {
  const error = jsonOf(body)?.error;
  return typeof error === "string" ? error.trim() : "";
}

const helperFailure = (status, body) => helperError(body) || `der Helper-Prozess antwortete mit ${status}`;

export async function tellHelper(address, verb, body) {
  const [, origin, token] = HELPER_ADDRESS.exec(address);
  try {
    const response = await fetch(`${origin}/${verb}`, { method: "POST", headers: { [TOKEN_HEADER]: token, "content-type": "application/json" }, body: JSON.stringify(body) });
    const said = await response.text();
    return response.ok ? { ok: true, went: jsonOf(said)?.went === true } : { ok: false, reason: helperFailure(response.status, said) };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export async function askHelper(address, version = null, onScreen = false) {
  try {
    const response = await fetch(...conversationRequest(address, version, onScreen));
    const body = await response.text();
    return response.ok ? { status: "ready", ...parseConversation(body, version) } : { status: "failed", reason: helperFailure(response.status, body) };
  } catch (e) {
    return { status: "failed", reason: e.message };
  }
}

// ==== src/campfire/ids.js ====

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const freshId = (prefix) => `${prefix}${hex(crypto.getRandomValues(new Uint8Array(16)))}`;

// ==== src/campfire/stopper.js ====

export const STOP_CHECK_MS = 100;
export const STOP_CHECKS = 30;
export const STOP_REPEAT_MS = 1000;
export const STOP_TEXT = {
  running: `die Sitzung arbeitet nach ${(STOP_CHECKS * STOP_CHECK_MS) / 1000} s noch`,
};

const RUNNING = new Set(["working", "blocked"]);

// Escape is the person's own Stop: unlike $.turn.abort it also ends a Code Mode script that outlives the turn, and the
// dialog that script raised.
export class Stopper {
  constructor(chat, answering) {
    this.chat = chat;
    this.answering = answering;
    this.last = null;
  }

  status() {
    return agents().find((a) => a.address === this.chat.terminal)?.status ?? null;
  }

  reportsRunning() {
    return RUNNING.has(this.status());
  }

  running() {
    const status = this.status();
    return status === null ? this.answering() : RUNNING.has(status);
  }

  async stop(cx) {
    const terminal = this.chat.terminal;
    if (!terminal || !onThisMachine(terminal)) return this.chat.tell(VERBS.stop, {});
    // At an idle prompt a second Escape within about half a second opens Rewind or clears the prompt.
    if (!this.running()) return this.answering() ? this.chat.tell(VERBS.stop, {}) : { ok: true };
    if (this.last !== null && Date.now() - this.last < STOP_REPEAT_MS) return { ok: true };
    const at = Date.now();
    this.last = at;
    const pressed = await hc(["keys", terminal, "esc"]).then((ran) => ran.code === 0, () => false);
    if (!pressed) {
      if (this.last === at) this.last = null;
      return this.chat.tell(VERBS.stop, {});
    }
    for (let i = 0; i < STOP_CHECKS; i++) {
      if (!this.running()) return { ok: true };
      await cx.sleep(STOP_CHECK_MS);
    }
    return this.running() ? { ok: false, reason: STOP_TEXT.running } : { ok: true };
  }
}

// ==== lib/colors.js ====

// copper's colors for mods and tints of a theme's own, which every mod draws
// with beside the theme's names.

// copper's hues by its names, each as the theme name a mod draws it in on a
// theme without copper's colors (lasso's ui/tones.js says who takes orange's
// ansi11).
export const COPPER_HUES = { red: "ansi1", green: "ansi2", yellow: "ansi3", blue: "ansi4", violet: "ansi5", teal: "ansi6", orange: "ansi11" };

// A theme color: #rrggbb, or #rrggbbaa (herdr's translucent surfaces); OPAQUE
// only the first.
export const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
export const OPAQUE = /^#[0-9a-f]{6}$/i;
export const channels = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

// `hex` with `alpha`: its first six digits, so a color with alpha of its own
// takes this one instead; anything else gives `fallback` (by default `hex`
// as it is).
export const tint = (hex, alpha, fallback = hex) => (HEX.test(hex ?? "") ? `${hex.slice(0, 7)}${alpha}` : fallback);

// `top` (its first six digits) at `alpha` laid over the opaque `ground`, as
// an opaque #rrggbb: the same color whatever lies under it. `fallback` where
// `top` is no color or `ground` no opaque one.
export function layered(top, alpha, ground, fallback) {
  if (!HEX.test(top ?? "") || !OPAQUE.test(ground ?? "")) return fallback;
  const a = Number.parseInt(alpha, 16) / 255;
  const under = channels(ground);
  return `#${channels(top).map((c, i) => Math.round(c * a + under[i] * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
}

// copper's colors for mods (copper-design's herdr port carries them as
// copper-<color>-<key> since v0.4.0): of each base color, its tinted
// backgrounds, step 3 at rest and step 4 beside it, and its text color
// (copper-<color>-text), which reads at 4.5:1 or more on both and on the
// theme's background. ANSI_COPPER names the copper color of each slot of
// COPPER_HUES.
export const ANSI_COPPER = Object.fromEntries(Object.entries(COPPER_HUES).map(([color, tone]) => [tone, color]));
const COPPER_COLORS = [...Object.values(ANSI_COPPER), "neutral"];
const COPPER_KEYS = [3, 4, "text"];
export const copperKey = (color, key) => (key === undefined ? `copper-${color}` : `copper-${color}-${key}`);

// Whether the theme `t` carries every copper step and text color the mods take, each an
// opaque #rrggbb. One answer for the whole theme: a theme that misses one (a
// copper theme before v0.4.0, without text colors) draws in its own colors
// and their tints throughout.
export const copperColors = (t) => COPPER_COLORS.every((color) => COPPER_KEYS.every((key) => OPAQUE.test(t[copperKey(color, key)] ?? "")));

const copperThemes = new WeakMap();
export function copperOr(t, key, own) {
  if (!copperThemes.has(t)) copperThemes.set(t, copperColors(t));
  return copperThemes.get(t) ? (t[key] ?? own) : own;
}

// ==== src/campfire/look.js ====

export const FILL_ALPHA = "2e";
export const PICKED_ALPHA = "80";
export const STRIPE = 3;
export const DOT = 6;
export const PULSE = { from: 1, to: 0.28, period: 1600 };
export const LINE_HEIGHT = 22;
export const MARK_WIDTH = 14;
export const LINE_GAP = 8;
export const LINE_SIZE = 12;
export const LINE_UI_SIZE = 12.5;
export const MEASURE_SIZE = 11.5;
export const ARROW = 13;
export const STOP_SQUARE = 9;

const px = (n) => `${n}px`;

export const bubbleTone = (t, tone) => copperOr(t, copperKey(tone), t[COPPER_HUES[tone]] ?? t.accent);
export const bubbleFill = (t, tone) => copperOr(t, copperKey(tone, 4), layered(t[COPPER_HUES[tone]], FILL_ALPHA, t.surface, t.raised));
export const workingText = (t) => copperOr(t, copperKey("orange", "text"), t.working);
export const blockedText = (t) => copperOr(t, copperKey("red", "text"), t.blocked);
export const cardGround = (t) => copperOr(t, copperKey("neutral", 4), t.raised);
export const pickedLine = (t) => tint(t.accent, PICKED_ALPHA);

// A ring waits, as an idle agent's mark in herdr's side bar.
export function dot(t, state) {
  const el = div().flex_none().w(DOT).h(DOT).rounded(DOT / 2);
  if (state === "idle") return el.border(1.5).border_color(t.dim);
  if (state === "working") return el.bg(t.working).loop("opacity", PULSE);
  return el.bg(state === "failed" ? t.blocked : t.dim);
}

export function arrowUp(color) {
  const at = (n) => Math.round((n * ARROW) / 12 * 100) / 100;
  const path = PathBuilder.stroke(at(1.9)).move_to(at(6), at(10)).line_to(at(6), at(2.5))
    .move_to(at(2.8), at(5.6)).line_to(at(6), at(2.4)).line_to(at(9.2), at(5.6)).build();
  return window.paint_path(path, color).flex_none().w(ARROW).h(ARROW);
}

export const stopSquare = (t) => div().flex_none().w(STOP_SQUARE).h(STOP_SQUARE).rounded(2).bg(t.working).loop("opacity", PULSE);

// gpui clips overflow to a rectangle, not to rounded corners: a stripe at a rounded edge draws its two ends as paths.
function stripeAt(side, color, radius, endWidth, [top, bottom]) {
  const placed = (el) => (side === "right" ? el.right(0) : el.left(0)).absolute();
  const end = (path) => placed(window.paint_path(path.close().build(), color)).w(endWidth).h(radius);
  return [placed(div()).w(STRIPE).top(radius).bottom(radius).bg(color), end(top).top(0), end(bottom).bottom(0)];
}

export function cutStripe(color, radius) {
  const inset = radius - Math.sqrt(radius ** 2 - (radius - STRIPE) ** 2);
  return stripeAt("left", color, radius, STRIPE, [
    PathBuilder.fill().move_to(0, radius).line_to(STRIPE, radius).line_to(STRIPE, inset).arc_to(radius, radius, 0, false, false, 0, radius),
    PathBuilder.fill().move_to(0, 0).line_to(STRIPE, 0).line_to(STRIPE, radius - inset).arc_to(radius, radius, 0, false, true, 0, 0),
  ]);
}

// The shape of CSS's `box-shadow: inset` on a rounded box: each end lies between the corner's curve and that curve moved in by the stripe's width.
export function insetStripe(color, radius, side) {
  const [r, s] = [radius, STRIPE];
  const right = side === "right";
  const x = (n) => (right ? r + s - n : n);
  return stripeAt(side, color, r, r + s, [
    PathBuilder.fill().move_to(x(r), 0).arc_to(r, r, 0, false, right, x(0), r).line_to(x(s), r).arc_to(r, r, 0, false, !right, x(r + s), 0),
    PathBuilder.fill().move_to(x(0), 0).arc_to(r, r, 0, false, right, x(r), r).line_to(x(r + s), r).arc_to(r, r, 0, false, !right, x(s), 0),
  ]);
}

export const chevron = (t, open) => div().text_size(10).text_color(t.dim).child(open ? "▾" : "▸");

// A status text's name wraps (`wraps`): it says why, and a cut would lose it.
export function drawLine({ t, mono }, { id, mark, name, detail = "", measure = null, lit = false, uiName = false, uiDetail = false, wraps = false, fill = true }) {
  const font = (el, ui) => (ui ? el.text_size(LINE_UI_SIZE) : el.font_family(mono).text_size(LINE_SIZE));
  const nameEl = font(div().line_height(px(LINE_HEIGHT)).text_color(lit ? t.foreground : t.muted), uiName)
    .map((el) => (wraps ? el.flex_shrink(1).min_w(0) : el.flex_none()))
    .child(name);
  return h_flex().when(Boolean(id), (el) => el.id(id)).when(fill, (el) => el.w_full()).gap(LINE_GAP).items_start()
    .child(h_flex().flex_none().w(MARK_WIDTH).h(LINE_HEIGHT).items_center().justify_center().child(mark))
    .child(nameEl)
    .when(Boolean(detail), (el) => el.child(font(div().flex_1().min_w(0).truncate().line_height(px(LINE_HEIGHT)).text_color(t.dim), uiDetail).child(detail)))
    .when(measure !== null, (el) => el.child(h_flex().flex_none().ml_auto().gap(10).h(LINE_HEIGHT).items_center()
      .children(Array.isArray(measure) ? measure : [div().font_family(mono).text_size(MEASURE_SIZE).text_color(t.dim).child(measure)])));
}

export const statusLine = (look, { id, text, state = "failed", fill = true }) =>
  drawLine(look, { id, mark: dot(look.t, state), name: text, uiName: true, wraps: true, fill });

// ==== lib/button.js ====

export const ICON_BUTTON = 26;
export const OFF_OPACITY = 0.3;

const framed = (el, id) => el.id(id).rounded(6);
const clickable = (el, id, action) => framed(el, id).text_size(12).cursor_pointer().on_click((_e, cx) => action(cx));

// A button; `primary` is the solid one. A disabled one ignores clicks.
export function button(t, id, label, primary, action, { disabled = false } = {}) {
  return clickable(div(), id, (cx) => {
    if (!disabled) action(cx);
  })
    .px(12)
    .py(7)
    .opacity(disabled ? 0.5 : 1)
    .bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .when(primary, (el) => el.font_semibold())
    .hover((s) => s.bg(primary ? t.accent : t.hover))
    .child(label);
}

export function iconButton(t, id, icon, primary, action, label, { disabled = false } = {}) {
  const el = h_flex().flex_none().w(ICON_BUTTON).h(ICON_BUTTON).justify_center().items_center()
    .bg(primary ? t.foreground : t.raised).accessibility_label(label).child(icon);
  return disabled ? framed(el, id).opacity(OFF_OPACITY) : clickable(el, id, action).hover((s) => s.opacity(0.85));
}

// ==== lib/enter.js ====

// herdr's Enter leaves the active cursor after its own line break.

export function takeBackEnter(input, before) {
  const text = input.value();
  const at = input.selected_range().start - 1;
  const end = before.length - (text.length - at - 1);
  const single = end >= at && text === `${before.slice(0, at)}\n${before.slice(end)}`;
  input.set_value(before);
  input.set_selected_range(single ? { start: at, end } : { start: before.length, end: before.length });
  return single;
}

export const REBOUND = "Tasten neu gebunden – bitte Enter noch einmal";

// A plain Enter, or Ctrl+Enter (secondary), gets to an input's submit only
// where the mod's own binding of it is missing (dropped by a load of
// keys.json, or never bound), after herdr put a line break in place of each
// selection and told "change". set_value tells no "change": reset() follows
// it.
export function enterFallback(input, { rebind, enter, enterNow = null, rebound, changed = () => {} }) {
  let before = input.value();
  let now = before;
  input.on("change", (e, cx) => {
    before = now;
    now = input.value();
    changed(cx);
  });
  return {
    reset(text) {
      before = now = text;
    },
    submit(e, cx) {
      if (e?.shift || (e?.secondary && !enterNow)) return;
      now = before;
      rebind(cx);
      if (!takeBackEnter(input, before)) return rebound(cx);
      if (e?.secondary) enterNow(cx);
      else enter(cx);
    },
  };
}

// ==== src/campfire/field.js ====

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

// ==== src/campfire/approval.js ====

export const APPROVAL_TEXT = {
  label: "Anfrage",
  question: "Möchtest du fortfahren?",
  [APPROVAL_CHOICES.once]: () => "Ja",
  [APPROVAL_CHOICES.always]: (rule) => `Ja, und ${rule}`,
  [APPROVAL_CHOICES.reject]: () => "Nein",
  from: (agent) => `vom Agenten ${agent}`,
  place: (at, of) => `${at} von ${of}`,
  notReplied: (reason) => `Nicht beantwortet: ${reason}`,
};
// A key meant for the field, or for the request before, must not answer the one that just came.
export const APPROVAL_ARM_MS = 500;
export const APPROVAL_INPUT_HEIGHT = 240;
export const CARD_RADIUS = 10;
const MOVES = { up: -1, down: 1, k: -1, j: 1 };
const CONTROL_MOVES = { p: -1, n: 1, k: -1, j: 1 };

export class Approvals {
  constructor(chat, cx) {
    this.chat = chat;
    this.focus = cx.focus_handle();
    this.served = [];
    this.replied = new Set();
    this.capabilities = NO_CAPABILITIES;
    this.offered = false;
    this.shownId = null;
    this.shownAt = 0;
    this.selected = 0;
    this.problem = "";
    this.problemId = null;
  }

  update(live, capabilities = this.capabilities) {
    this.capabilities = capabilities;
    this.offered = capabilities.verbs.includes(VERBS.reply);
    this.served = live.approvals;
    const ids = new Set(this.served.map((a) => a.id));
    for (const id of this.replied) if (!ids.has(id)) this.replied.delete(id);
    if (this.problemId !== null && !ids.has(this.problemId)) {
      this.problem = "";
      this.problemId = null;
    }
    return this.shift();
  }

  shift() {
    const id = this.current()?.id ?? null;
    if (id === this.shownId) return false;
    this.shownId = id;
    this.shownAt = Date.now();
    this.selected = 0;
    return true;
  }

  open() {
    return this.offered ? this.served.filter((a) => !this.replied.has(a.id)) : [];
  }

  current() {
    return this.open()[0] ?? null;
  }

  choose(choice, cx) {
    const approval = this.current();
    if (!approval?.choices.includes(choice)) return;
    this.replied.add(approval.id);
    this.problem = "";
    this.problemId = null;
    this.shift();
    this.chat.keyboardTo();
    cx.notify();
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(VERBS.reply, { id: approval.id, choice });
      if (!told.ok) {
        this.replied.delete(approval.id);
        this.problem = APPROVAL_TEXT.notReplied(told.reason);
        this.problemId = approval.id;
        if (this.shift()) this.chat.keyboardTo();
      }
      this.chat.told(cx);
    });
  }

  key(e, cx) {
    const approval = this.current();
    const { control, alt, platform, shift } = e.modifiers ?? {};
    const bare = !control && !alt && !platform && !shift;
    const controlAlone = control && !alt && !platform && !shift;
    if (!approval || (!bare && !controlAlone)) return;
    const { choices } = approval;
    const chosen = bare ? this.chosenBy(e.key, choices) : undefined;
    const moved = (bare ? MOVES : CONTROL_MOVES)[e.key];
    if (!chosen && moved === undefined) return;
    cx.stop_propagation();
    if (e.is_held || Date.now() - this.shownAt < APPROVAL_ARM_MS) return;
    if (chosen) return this.choose(chosen, cx);
    this.selected = Math.max(0, Math.min(choices.length - 1, this.selected + moved));
    cx.notify();
  }

  chosenBy(key, choices) {
    if (key === "enter") return choices[this.selected];
    if (key === "escape") return APPROVAL_CHOICES.reject;
    return /^[1-9]$/.test(key) ? choices[Number(key) - 1] : undefined;
  }

  answer({ t, mono }, ground, approval, choice, i) {
    const picked = i === this.selected;
    return h_flex().id(`campfire-approval-${choice}`).w_full().gap(10).items_start().px(8).py(5).rounded(6).border(1).cursor_pointer()
      .border_color(picked ? pickedLine(t) : ground).when(picked, (el) => el.bg(t.selected))
      .on_click((_e, cx) => this.choose(choice, cx))
      .child(h_flex().flex_none().min_w(18).h(18).mt(1).px(4).items_center().justify_center().rounded(4).border(1)
        .border_color(picked ? t.accent : t.border).bg(t.surface).font_family(mono).text_size(11).text_color(picked ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().flex_1().min_w(0).text_size(13).line_height("20px").text_color(t.foreground).child(APPROVAL_TEXT[choice](approval.rule)));
  }

  draw(look) {
    const { t, mono } = look;
    const problem = this.problem ? [statusLine(look, { id: "campfire-approval-problem", text: this.problem })] : [];
    const approval = this.current();
    if (!approval) return problem;
    const count = this.open().length;
    const ground = cardGround(t);
    const asker = [approval.tool, approval.agent && APPROVAL_TEXT.from(approval.agent)].filter(Boolean).join(" · ");
    const inputId = `campfire-approval-input-${approval.id}`;
    const verbatim = (text) => div().flex_none().w_full().px(12).pt(9).pb(10).rounded(8).bg(t.canvas)
      .font_family(mono).text_size(12.5).line_height("20px").text_color(t.foreground).child(text);
    // Not overflow_y_scrollbar: herdr wraps that area in a frame that takes max_h, and the area inside grows with its text.
    const input = v_flex().id(inputId).w_full().gap(9).max_h(APPROVAL_INPUT_HEIGHT).overflow_y_scroll()
      .child(verbatim(approval.command).id("campfire-approval-command"))
      .when(Boolean(approval.description), (el) => el.child(div().id("campfire-approval-description").flex_none().text_size(13).line_height("19px").text_color(t.muted).child(approval.description)))
      .children((approval.fields ?? []).map(({ name, text }, i) => v_flex().id(`campfire-approval-field-${i}`).flex_none().gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child(name))
        .child(verbatim(text))));
    const head = h_flex().id("campfire-approval-head").w_full().gap(10).items_center()
      .child(div().flex_none().text_size(11).font_semibold().text_color(blockedText(t)).child(APPROVAL_TEXT.label))
      .child(div().flex_1().min_w(0).font_family(mono).text_size(11.5).text_color(t.muted).child(asker))
      .when(count > 1, (el) => el.child(div().flex_none().font_family(mono).text_size(11.5).text_color(t.dim).child(APPROVAL_TEXT.place(1, count))));
    const box = v_flex().id("campfire-approval").relative().overflow_hidden().w_full().gap(9).pl(14 + STRIPE + 1).pr(14).pt(13).pb(12).rounded(CARD_RADIUS).border(1).border_color(t.border).bg(ground)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .children(cutStripe(t.blocked, CARD_RADIUS - 1))
      .child(head)
      .child(div().relative().w_full().child(input).child(Scrollbar.vertical(inputId).absolute().inset_0()))
      .child(div().id("campfire-approval-question").text_size(14).font_medium().line_height("21px").text_color(t.foreground).child(APPROVAL_TEXT.question))
      .child(v_flex().w_full().gap(2).children(approval.choices.map((choice, i) => this.answer(look, ground, approval, choice, i))));
    return [...problem, box];
  }
}

// ==== src/campfire/pair.js ====

export const MOD = "campfire";
export const CHAT_LABEL = "campfire.chat";
export const PAIRED_LABEL = "campfire.paired";

function walk(node, visit, parent = null) {
  visit(node, parent);
  for (const child of node.children ?? []) walk(child, visit, node);
}

const tabsOf = (doc) => (doc?.spaces ?? []).flatMap((space) => space.tabs ?? []);

export function placeOf(doc, test) {
  for (const tab of tabsOf(doc)) {
    let found = null;
    if (tab.root) walk(tab.root, (node, parent) => {
      if (!found && test(node)) found = { node, parent, tab };
    });
    if (found) return found;
  }
  return null;
}

export const isTerminal = (terminal) => (node) => node.content?.terminal === terminal;
const isChat = (node) => node.content?.mod === MOD;
export const isChatOf = (terminal) => (node) => isChat(node) && node.content.props?.terminal === terminal;

export function terminalOfPane(doc, pane) {
  const node = placeOf(doc, (n) => n.id === pane)?.node;
  if (node && isChat(node)) return node.content.props?.terminal ?? null;
  return node?.content?.terminal ?? null;
}

export function pairOf(doc, terminal) {
  const term = placeOf(doc, isTerminal(terminal));
  const chat = placeOf(doc, isChatOf(terminal));
  if (!term || !chat || !term.parent || term.parent !== chat.parent || term.parent.type !== "row") return null;
  return { row: term.parent, terminal: term.node, chat: chat.node };
}

export const apartIn = (doc, terminal) =>
  !pairOf(doc, terminal) && Boolean(placeOf(doc, isTerminal(terminal))) && Boolean(placeOf(doc, isChatOf(terminal)));

const settled = (pair) => Boolean(pair.terminal.hidden) !== Boolean(pair.chat.hidden);
const shownOf = (pair) => (pair.terminal.hidden ? pair.chat : pair.terminal);
const hiddenOf = (pair) => (pair.terminal.hidden ? pair.terminal : pair.chat);

function show(pair, view) {
  const [shown, hidden] = view === "terminal" ? [pair.terminal, pair.chat] : [pair.chat, pair.terminal];
  delete shown.hidden;
  hidden.hidden = true;
  return { shown: shown.id, hidden: hidden.id };
}

const weightOf = (node) => (node.size === undefined ? 1 : node.size.weight);

// herdr's split puts the new pane into its target's row, a pair's row too.
function boxIn(pair, id, size) {
  const row = pair.row.children;
  row.splice(row.indexOf(pair.chat), 1);
  const box = { id, type: "row", children: [pair.terminal, pair.chat] };
  if (size) box.size = size;
  delete pair.terminal.size;
  delete pair.chat.size;
  row.splice(row.indexOf(pair.terminal), 1, box);
}

function bothShare(pair) {
  const weights = [weightOf(pair.terminal), weightOf(pair.chat)];
  return weights.every((w) => w !== undefined) ? { weight: weights[0] + weights[1] } : pair.terminal.size;
}

export function pairIn(doc, terminal, view, id) {
  const pair = pairOf(doc, terminal);
  if (!pair) return null;
  const crowded = pair.row.children.length > 2;
  if (settled(pair)) {
    if (!crowded) return null;
    boxIn(pair, id, shownOf(pair).size);
    return { shown: shownOf(pair).id, hidden: hiddenOf(pair).id };
  }
  if (crowded) boxIn(pair, id, bothShare(pair));
  return show(pair, view);
}

export function swapIn(doc, terminal) {
  const pair = pairOf(doc, terminal);
  if (!pair || !settled(pair)) return null;
  return show(pair, pair.chat.hidden ? "chat" : "terminal");
}

export function showTerminalIn(doc, terminal) {
  const pair = pairOf(doc, terminal);
  if (!pair || !settled(pair) || !pair.terminal.hidden) return null;
  return show(pair, "terminal");
}

// herdr keeps `hidden` on what is left of a pair whose other half went while no chat copy could see it.
// Another tool may hide a terminal too: only one `marked` as paired by campfire counts.
export function tidyIn(doc, marked) {
  const shown = [];
  const orphans = [];
  for (const tab of tabsOf(doc)) {
    if (tab.root) walk(tab.root, (node) => {
      if (!node.hidden || node.children) return;
      const chat = isChat(node);
      const terminal = chat ? node.content.props?.terminal : node.content?.terminal;
      if (typeof terminal !== "string" || (!chat && !marked(terminal))) return;
      const pair = pairOf(doc, terminal);
      if (pair && settled(pair) && (pair.terminal === node || pair.chat === node)) return;
      delete node.hidden;
      shown.push(node.id);
      if (chat && !placeOf(doc, isTerminal(terminal))) orphans.push(node.id);
    });
  }
  return shown.length ? { shown, orphans } : null;
}

// Whether the document holds the tabs and panes herdr shows: until it does,
// herdr has a change it has not written yet, and a write of ours would undo
// it. Ids of another machine live in that machine's document.
export function inStep(doc, panes, tabs) {
  const docTabs = new Set();
  const docPanes = new Set();
  for (const tab of tabsOf(doc)) {
    docTabs.add(tab.id);
    if (tab.root) walk(tab.root, (node) => {
      if (!node.children) docPanes.add(node.id);
    });
  }
  const same = (ids, set) => ids.length === set.size && ids.every((id) => set.has(id));
  return same(tabs.filter(onThisMachine), docTabs) && same(panes.filter(onThisMachine), docPanes);
}

// ==== lib/text.js ====

const lastJoined = (texts, word) => (texts.length > 1 ? `${texts.slice(0, -1).join(", ")} ${word} ${texts.at(-1)}` : texts.join(""));

export const firstLine = (text) => String(text ?? "").trim().split("\n")[0];
export const andJoined = (texts) => lastJoined(texts, "und");
export const orJoined = (texts) => lastJoined(texts, "oder");

// ==== src/campfire/layout.js ====

export const LAYOUT_DOC = "herdr-app";
export const EDIT_TRIES = 20;
const HELLO = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } });
// hc connect takes its requests on stdin, which exec does not give a program.
const PIPED = String.raw`printf "%s\n%s\n" "$1" "$2" | hc connect`;

function parsed(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

async function rpc(method, params) {
  const request = JSON.stringify({ jsonrpc: "2.0", id: 2, method, params });
  const ran = await exec("sh", ["-c", PIPED, "sh", HELLO, request]);
  const answer = ran.stdout.split("\n").map(parsed).find((message) => message?.id === 2);
  if (!answer) throw new Error(firstLine(ran.stderr || ran.stdout) || `hc connect endete mit ${ran.code}`);
  if (answer.error) throw Object.assign(new Error(answer.error.message ?? `${method} schlug fehl`), { kind: answer.error.data?.kind ?? null });
  return answer.result;
}

const herdrTabs = () => spaces().flatMap((space) => space.tabs.map((tab) => tab.id));

export async function editLayout(edit, wait, giveUp = () => false, tried = 1) {
  const { value, version } = await rpc("doc.get", { name: LAYOUT_DOC });
  if (inStep(value, panes().map((pane) => pane.pane), herdrTabs())) {
    const result = edit(value);
    if (result === null) return { result };
    try {
      await rpc("doc.set", { name: LAYOUT_DOC, value, version });
      return { result };
    } catch (e) {
      if (e.kind !== "conflict") throw e;
    }
  }
  if (tried >= EDIT_TRIES || giveUp()) return { waiting: true };
  await wait();
  return editLayout(edit, wait, giveUp, tried + 1);
}

export async function editTidied(edit, { wait, giveUp, ownTerminal = null }) {
  const marked = (terminal) => terminal === ownTerminal || Boolean(labelsOf(terminals(), terminal)[PAIRED_LABEL]);
  let tidied = null;
  const done = await editLayout((doc) => {
    const result = edit(doc);
    tidied = tidyIn(doc, marked);
    return result || tidied ? { result } : null;
  }, wait, giveUp);
  if (done.waiting) return done;
  if (done.result) tidied?.orphans.forEach((pane) => run("pane.close", { pane }));
  return { result: done.result?.result ?? null };
}

// ==== src/campfire/swap.js ====

export const SWAP_NOTICES = {
  title: "Chat",
  noTerminal: "Kein Terminal: der Tausch gilt dem Terminal oder dem Chat, der die Tastatur hat.",
  unpaired: "Chat und Terminal dieses Terminals sind kein Paar: sie liegen nicht nebeneinander in einer Zeile, oder keiner der beiden ist versteckt.",
  noPane: "Das Terminal steht in keinem Bereich von herdr; neben ihm öffnet sich kein Chat.",
  noHelper: "Dieses Terminal hat keinen Helper-Prozess von campfire-claude, also keinen Chat.",
  waiting: "herdr hat seine letzte Änderung am Layout noch nicht gespeichert; versuch es gleich noch einmal.",
  failed: (reason) => `Chat und Terminal ließen sich nicht tauschen: ${reason}`,
};

const told = (body, level = "info") => notify({ title: SWAP_NOTICES.title, body, level });

export async function swapPair(asked, focus, wait) {
  let terminal = asked;
  let chat = false;
  const done = await editTidied((doc) => {
    terminal = asked ?? focus?.terminal ?? (focus?.pane ? terminalOfPane(doc, focus.pane) : null);
    chat = Boolean(terminal && placeOf(doc, isChatOf(terminal)));
    return terminal ? swapIn(doc, terminal) : null;
  }, { wait });
  if (done.waiting) return told(SWAP_NOTICES.waiting);
  if (done.result) return run("pane.focus", { pane: done.result.shown });
  if (!terminal) return told(SWAP_NOTICES.noTerminal);
  if (chat) return told(SWAP_NOTICES.unpaired);
  if (!helperAddress(terminals(), terminal)) return told(SWAP_NOTICES.noHelper);
  const pane = panes().find((p) => p.terminal === terminal)?.pane;
  if (!pane) return told(SWAP_NOTICES.noPane);
  return run("pane.split", { direction: "right", pane, mod: MOD, props: { terminal, start: "chat" } });
}

// ==== src/campfire/keeper.js ====

export const PAIR_WAIT_MS = 100;
export const CLOSE_WAIT_MS = 10;
// herdr cancels close() 250 ms after it starts it: the rest is for the read under way and the notification.
export const CLOSE_GIVE_UP_MS = 150;
export const PAIR_BACKOFF_WATCHES = 30;
export const WAITING_ROUNDS = 3;
// Long enough for the helper process of a restart inside the process, /clear or /resume to name itself again.
export const NO_HELPER_WATCHES = 10;

export const PAIR_NOTICES = {
  unpaired: (reason) => `Chat und Terminal ließen sich nicht verbinden: ${reason}`,
  apart: "Chat und Terminal liegen nicht nebeneinander in einer Zeile: sie sind kein Paar, und der Tausch geht hier nicht.",
  waiting: "herdr hat seine letzte Änderung am Layout noch nicht gespeichert; Chat und Terminal warten darauf, ein Paar zu werden.",
  unlabeled: (reason) => `Die Labels ${CHAT_LABEL} und ${PAIRED_LABEL} des Terminals ließen sich nicht schreiben: ${reason}`,
  unfreed: (reason) => `Das Label ${CHAT_LABEL} des Terminals ließ sich nicht löschen: ${reason}`,
  closed: (reason) => `Der Chat ist zu, sein Terminal blieb versteckt: ${reason}`,
};

async function labelFailure(terminal, labels) {
  const ran = await hc(["label", terminal, ...Object.entries(labels).map(([key, value]) => `${key}=${value}`)]).catch((e) => ({ code: -1, stdout: "", stderr: e.message }));
  return ran.code === 0 ? "" : firstLine(ran.stderr || ran.stdout) || `hc label endete mit ${ran.code}`;
}

export class PairKeeper {
  constructor(terminal, startOf) {
    this.terminal = terminal;
    this.startOf = startOf;
    this.pane = null;
    this.setProblem("");
    this.pairing = false;
    this.panesSeen = null;
    this.rounds = 0;
    this.skip = 0;
    this.helperless = 0;
    this.terminalDue = false;
    this.terminalShown = false;
    this.closing = false;
  }

  watch(address, cx) {
    this.helperless = address ? 0 : this.helperless + 1;
    if (this.helperless === NO_HELPER_WATCHES) this.terminalDue = true;
    this.keep(cx);
    this.followTerminal();
  }

  keep(cx) {
    if (this.pairing || !onThisMachine(this.terminal) || checking()) return;
    const seen = panes().map((p) => p.pane).sort().join(" ");
    if (seen === this.panesSeen && !this.terminalDue) return;
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    this.pairing = true;
    cx.spawn(async (cx) => {
      const view = await this.startOf();
      const showTerminal = this.terminalDue;
      let pane = null;
      let apart = false;
      try {
        const done = await editTidied((doc) => {
          const made = pairIn(doc, this.terminal, view, freshId("s"));
          pane = placeOf(doc, isChatOf(this.terminal))?.node.id ?? null;
          apart = apartIn(doc, this.terminal);
          return (showTerminal ? showTerminalIn(doc, this.terminal) : null) ?? made;
        }, { wait: () => cx.sleep(PAIR_WAIT_MS), ownTerminal: this.terminal });
        if (done.waiting) this.retry(PAIR_NOTICES.waiting, WAITING_ROUNDS, "idle");
        else {
          this.panesSeen = seen;
          if (showTerminal) this.terminalDue = false;
          this.rounds = 0;
          this.setProblem(apart ? PAIR_NOTICES.apart : "");
          this.keyboardTo(done.result);
        }
      } catch (e) {
        this.retry(PAIR_NOTICES.unpaired(firstLine(e.message)), 1);
      }
      if (pane) await this.own(pane);
      this.pairing = false;
      cx.notify();
    });
  }

  retry(problem, shownAfter, state = "failed") {
    this.rounds++;
    this.skip = Math.min(2 ** (this.rounds - 1), PAIR_BACKOFF_WATCHES);
    if (this.rounds >= shownAfter) this.setProblem(problem, state);
  }

  setProblem(text, state = "failed") {
    this.problem = { text, state };
  }

  // herdr gives the keyboard to the pane a split opens, which may be the one hidden.
  keyboardTo(paired) {
    if (paired && focused()?.pane === paired.hidden) run("pane.focus", { pane: paired.shown });
  }

  async own(pane) {
    this.pane = pane;
    const labels = labelsOf(terminals(), this.terminal);
    if (labels[CHAT_LABEL] === pane && labels[PAIRED_LABEL]) return;
    const failure = await labelFailure(this.terminal, { [CHAT_LABEL]: pane, [PAIRED_LABEL]: "1" });
    if (failure) this.setProblem(PAIR_NOTICES.unlabeled(failure));
  }

  // Else the chat, maybe hidden, would hold the pair's place alone.
  followTerminal() {
    if (!this.pane || this.closing) return;
    if (panes().some((p) => p.terminal === this.terminal)) this.terminalShown = true;
    else if (this.terminalShown) {
      this.closing = true;
      run("pane.close", { pane: this.pane });
    }
  }

  // herdr has removed a closed chat's pane first; on quit it is still there.
  async close(cx) {
    if (!this.pane || panes().some((p) => p.pane === this.pane)) return;
    const until = Date.now() + CLOSE_GIVE_UP_MS;
    const told = (body) => notify({ title: SWAP_NOTICES.title, body, level: "error" });
    if (labelsOf(terminals(), this.terminal)[CHAT_LABEL] === this.pane) {
      const failure = await labelFailure(this.terminal, { [CHAT_LABEL]: "" });
      if (failure) told(PAIR_NOTICES.unfreed(failure));
    }
    try {
      const done = await editTidied(() => null, { wait: () => cx.sleep(CLOSE_WAIT_MS), giveUp: () => Date.now() >= until, ownTerminal: this.terminal });
      if (done.waiting) told(PAIR_NOTICES.closed(SWAP_NOTICES.waiting));
    } catch (e) {
      told(PAIR_NOTICES.closed(firstLine(e.message)));
    }
  }
}

// ==== lib/description.js ====

// Text others wrote as a mod hands it to herdr's TextView
// (shownDescription): Markdown or HTML that can load nothing.
//
// Why: TextView loads every http(s) image of its text with the mod's network
// grant, which herdr gives every mod in full (herdr's src/mods.rs,
// capabilities; gpui-kit's crates/shell/src/materialize/text_view.rs), and
// such text is written by others (an item's description, a model's answer). What
// TextView draws as an image (gpui-kit's crates/base/src/text/format): an
// HTML <img> with a src (html.rs), which HTML's parser also reads <image>
// as, in HTML and as raw HTML in Markdown (markdown.rs, Node::Html); and
// Markdown's inline image `![alt](url)` (markdown.rs, Node::Image).
// Markdown's images by reference (`![alt][ref]`, `![alt][]`, `![ref]`,
// Node::ImageReference) it draws as nothing today. Before parsing HTML it
// writes the text through html5minify (html.rs, cleanup_html), which
// writes the text of <pre> and <textarea> and the content of <script> and
// <style> decoded, as it stands (html5minify/mod.rs, preserve_whitespace
// and contains_code): an entity-spelt `&lt;img …&gt;` in them comes out as
// a tag, which the second parse builds into an image. So a list of what may
// stay, not of what must go; HTML comments go, as they do on GitHub and
// Azure:
//
// - HTML keeps only the plain formatting tags of KEPT, each written anew
//   without attributes but an `a`'s http(s) href; none of them is one whose
//   text html5minify writes as it stands, nor one HTML's parser reads as raw
//   text. A <pre> becomes <p><code> (its text then wraps as any other). An
//   <img> or <image> becomes a link "Bild: <alt>" to its http(s) src, or
//   that text alone. Any other tag is dropped and its text kept, as text
//   of the element around it (the content of a <script>, <style> or
//   <textarea> too, which so never stands in one); any other `<` (none of a
//   tag, or a tag left open or longer than MAX_TAG) is written `&lt;`.
// - Markdown keeps no HTML. A comment outside code (codeRanges) goes as
//   CommonMark reads it at the top level: one that starts a line (at most 3
//   spaces in) is an HTML block to its `-->`, across blank lines; one
//   anywhere else goes only where it crosses no blank line (one after a
//   list marker that crosses a blank line stays as text); one not closed
//   stays. Every other
//   `<` but that of an http(s) URL in `<…>` gets a zero-width space after
//   it, which no HTML tag starts with, so Markdown reads it as text, and in
//   code it looks unchanged. An http(s) URL in `<…>` stays, as an autolink
//   or a link's or definition's destination (`<https://…>`,
//   `[x](<https://…>)`, `[r]: <https://…>`): HTML has no tag of that name,
//   so it can only be a link, or text. It is written as the WHATWG parser
//   reads it (webUrl), and its `\`, `!`, `[`, `]`, `(`, `)` and backtick
//   are encoded outside its host (user part, path, query, fragment:
//   keptUrl), so no link, image or code span can start in the encoded
//   parts however the span is read; its host stays as it is (an IPv6 one
//   keeps its brackets), and where the URL so written would name another
//   host, it is no URL but text. An inline image becomes a Markdown link
//   "Bild: <alt>" to its http(s) URL (its text alone for another URL), and
//   an <img> or <image> tag the same; a `![` that starts no inline image
//   the scanner reads (an image by reference, or one longer than
//   MAX_IMAGE) becomes `[Bild: ` (`![]` `[Bild`), so that
//   `![alt][ref]` is a link where `ref` is defined, and `![alt][]` and
//   `![ref]` text. A label's `[`, `]`, `\` and `!` are escaped. Last, every
//   `![` left (a `!` before one of those links, or two pieces of the text
//   that meet) becomes `!`, a zero-width space and `[`: none is left. Text
//   in code changes the same way as any other.
//
// Each step looks at the text once. A tag looks at most MAX_TAG characters
// ahead, an image MAX_IMAGE, a URL in `<…>` up to the next `<`; a
// comment's end is one search, and whether a blank line lies within it one
// binary search (blankWithin); so a long hostile text costs little.

const KEPT = new Set([
  "p", "br", "b", "strong", "i", "em", "u", "s", "del", "strike", "mark", "code", "a", "ul", "ol", "li",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "thead", "tbody", "tr", "th", "td", "hr", "div", "span", "sub", "sup",
]);
const IMAGES = new Set(["img", "image"]);
export const MAX_TAG = 2048;
export const MAX_IMAGE = 1024;
// How deep the brackets of an image's alt and the parentheses of its
// destination may nest (the latter markdown-rs's limit,
// RESOURCE_DESTINATION_BALANCE_MAX in its util/constant.rs).
const MAX_PARENS = 32;
const ZWSP = "\u200b";
const ATTRIBUTE = /(?:^|[\s/])([a-z][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
const TAG_START = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)/y;
const WEB_LINK = /<(https?:\/\/[^<>\n\r]*)>/iy;
const NAMED = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

// A text with its entities read (&amp; &lt; &gt; &quot; &apos;, &#n;,
// &#xn;); any other stays as written.
function decoded(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()];
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

// A text as HTML writes it, as text or in a quoted attribute.
const htmlText = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// An http(s) URL as the WHATWG URL parser writes it (which percent-encodes
// spaces, `<` and `>`, and `"` in its path and query; one may stay in a
// host, which htmlText escapes), or null for anything else.
export function webUrl(text) {
  try {
    const url = new URL(String(text).trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// The tag starting at `at` (its `<`): { close, name (in lower case), body
// (what stands between the name and the `>`), end (after the `>`) }, or
// null where none starts there or it does not end within MAX_TAG. `nextGt`
// gives the next `>` from a position (tagReader).
function readTag(text, at, nextGt) {
  TAG_START.lastIndex = at;
  const m = TAG_START.exec(text);
  if (!m) return null;
  const from = at + m[0].length;
  if (from < text.length && !/[\s/>]/.test(text[from])) return null;
  const end = nextGt(from);
  if (end < 0 || end - at > MAX_TAG) return null;
  return { close: m[1] === "/", name: m[2].toLowerCase(), body: text.slice(from, end), end: end + 1 };
}

// The next `what` at or after a position, for positions that only grow:
// each search starts where the last one ended, so all of them read the text
// once; -1 for none.
function finder(text, what) {
  let found = -2;
  return (p) => {
    if (found === -1) return -1;
    if (found < p) found = text.indexOf(what, p);
    return found;
  };
}

// The tag at a position (readTag), and the end of the comment starting
// there (after its `-->`, which may follow its `<!` at once: `<!-->`), or
// -1 where none starts there or it is not closed.
function tagReader(text) {
  const nextGt = finder(text, ">");
  return (at) => readTag(text, at, nextGt);
}
function commentReader(text) {
  const nextEnd = finder(text, "-->");
  return (at) => {
    if (!text.startsWith("<!--", at)) return -1;
    const end = nextEnd(at + 2);
    return end < 0 ? -1 : end + 3;
  };
}

// A tag's attributes by name, in lower case, each its first value, read.
function attributesOf(body) {
  const attrs = {};
  for (const m of body.matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = decoded(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

// An image's label: "Bild: <alt>", "Bild" without one.
const imageLabel = (alt) => {
  const text = String(alt ?? "").replace(/\s+/g, " ").trim();
  return text ? `Bild: ${text}` : "Bild";
};

// The tag `tag` as the HTML keeps it (see the header).
function htmlTag(tag) {
  if (tag.name === "pre") return tag.close ? "</code></p>" : "<p><code>";
  if (IMAGES.has(tag.name)) {
    if (tag.close) return "";
    const attrs = attributesOf(tag.body);
    const url = webUrl(attrs.src ?? "");
    const label = htmlText(imageLabel(attrs.alt));
    return url ? `<a href="${htmlText(url)}">${label}</a>` : label;
  }
  if (tag.close) return `</${tag.name}>`;
  if (tag.name !== "a") return `<${tag.name}>`;
  const url = webUrl(attributesOf(tag.body).href ?? "");
  return url ? `<a href="${htmlText(url)}">` : "<a>";
}

// HTML as TextView gets it (see the header).
function keptHtml(text) {
  const tagAt = tagReader(text);
  const commentEnd = commentReader(text);
  const out = [];
  let from = 0;
  for (let at = text.indexOf("<"); at >= 0; at = text.indexOf("<", from)) {
    out.push(text.slice(from, at));
    const end = commentEnd(at);
    const tag = end < 0 ? tagAt(at) : null;
    if (end >= 0) from = end;
    else if (tag) {
      if (KEPT.has(tag.name) || IMAGES.has(tag.name) || tag.name === "pre") out.push(htmlTag(tag));
      from = tag.end;
    } else {
      out.push("&lt;");
      from = at + 1;
    }
  }
  out.push(text.slice(from));
  return out.join("");
}

// A text as Markdown shows it in a link's label: its `\`, `[`, `]` and `!`
// escaped, each `<` followed by a zero-width space.
const markdownLabel = (text) => text.replace(/[\\[\]!]/g, "\\$&").replace(/</g, `<${ZWSP}`);

// An http(s) URL as the Markdown keeps it in `<…>` (see the header), built
// from the parsed pieces; null for no http(s) URL, and for one whose host
// would change.
const URL_ESCAPES = { "\\": "%5C", "!": "%21", "[": "%5B", "]": "%5D", "(": "%28", ")": "%29", "`": "%60" };
const urlText = (text) => text.replace(/[\\![\]()`]/g, (c) => URL_ESCAPES[c]);
export function keptUrl(text) {
  const href = webUrl(text);
  if (!href) return null;
  const url = new URL(href);
  const user = url.username || url.password ? `${url.username}${url.password ? `:${url.password}` : ""}@` : "";
  const kept = `${url.protocol}//${urlText(user)}${url.host}${urlText(`${url.pathname}${url.search}${url.hash}`)}`;
  const again = webUrl(kept);
  return again && new URL(again).host === url.host ? kept : null;
}

// An image as a Markdown link (see the header).
function markdownImage(alt, src) {
  const url = keptUrl(src);
  const label = markdownLabel(imageLabel(alt));
  return url ? `[${label}](<${url}>)` : label;
}

// The inline image `![alt](destination "title")` starting at `at`, read as
// CommonMark does, within MAX_IMAGE characters, without a blank line and
// nested at most MAX_PARENS deep: { alt, src, end } or null.
function inlineImage(text, at) {
  const limit = Math.min(text.length, at + MAX_IMAGE);
  let i = at + 2;
  let depth = 0;
  for (; i < limit; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "[" && ++depth > MAX_PARENS) return null;
    else if (c === "]" && depth-- === 0) break;
    else if (c === "\n" && text[i + 1] === "\n") return null;
  }
  if (i >= limit || text[i + 1] !== "(") return null;
  const alt = text.slice(at + 2, i);
  i += 2;
  const skip = () => {
    while (i < limit && (text[i] === " " || text[i] === "\t" || text[i] === "\n")) i++;
  };
  skip();
  let src = "";
  if (text[i] === "<") {
    const start = ++i;
    while (i < limit && text[i] !== ">" && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
    if (text[i] !== ">") return null;
    src = text.slice(start, i++);
  } else {
    // Up to a space or control character, its parentheses balanced.
    const start = i;
    let parens = 0;
    for (; i < limit && text.charCodeAt(i) > 32; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "(" && ++parens > MAX_PARENS) return null;
      else if (text[i] === ")" && parens-- === 0) break;
    }
    src = text.slice(start, i);
  }
  skip();
  const close = { "\"": "\"", "'": "'", "(": ")" }[text[i]];
  if (close) {
    for (i++; i < limit && text[i] !== close; i++) if (text[i] === "\\") i++;
    if (i >= limit) return null;
    i++;
    skip();
  }
  if (i >= limit || text[i] !== ")") return null;
  return { alt: decoded(alt.replace(/\\(.)/g, "$1")), src: decoded(src.replace(/\\(.)/g, "$1")), end: i + 1 };
}

// The http(s) URL in `<…>` at `at`, written as the Markdown keeps it (see
// the header): { text, end } or null, also where the parser takes it for no
// URL. The search stops at the next `<`, so no two of them read the same
// text.
function webLink(text, at) {
  WEB_LINK.lastIndex = at;
  const m = WEB_LINK.exec(text);
  const url = m ? keptUrl(m[1]) : null;
  return url ? { text: `<${url}>`, end: at + m[0].length } : null;
}

// The blank lines of a text: for each, where its line break before stands
// and where the one after it ends, in order (both grow together).
function blankLines(text) {
  const starts = [];
  const ends = [];
  for (let p = text.indexOf("\n"); p >= 0;) {
    const next = text.indexOf("\n", p + 1);
    if (next < 0) break;
    if (/^[ \t]*\r?$/.test(text.slice(p + 1, next))) {
      starts.push(p);
      ends.push(next + 1);
    }
    p = next;
  }
  return { starts, ends };
}

// Whether a blank line lies wholly within [from, to): the first one that
// starts at or after `from` ends first, so it alone needs a look.
function blankWithin(blanks, from, to) {
  let lo = 0;
  let hi = blanks.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (blanks.starts[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < blanks.starts.length && blanks.ends[lo] <= to;
}

// Where Markdown has code, as [start, end) spans in order: fenced blocks
// (``` or ~~~ at most 3 spaces in, to their closing fence or the end),
// indented blocks (lines 4 spaces or a tab in, where no paragraph goes on)
// and code spans (a run of backticks to the next run
// of the same length within its paragraph, not after a backslash). It
// reads code as CommonMark does in the plain cases; where it misses some,
// a comment in it goes as one outside code would, and where it takes too
// much, a comment stays as text: neither loads anything.
export function codeRanges(text) {
  const ranges = [];
  let pos = 0;
  let fence = null;
  let para = null;
  const endPara = (end) => {
    if (para !== null) codeSpans(text, para, end, ranges);
    para = null;
  };
  for (const line of text.split("\n")) {
    const start = pos;
    const end = pos + line.length;
    pos = end + 1;
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line);
      if (close && close[1][0] === fence.mark && close[1].length >= fence.size) {
        ranges.push([fence.start, end]);
        fence = null;
      }
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      endPara(start);
      fence = { mark: open[1][0], size: open[1].length, start };
    } else if (/^[ \t]*\r?$/.test(line)) endPara(start);
    else if (para === null && /^( {4}|\t)/.test(line)) ranges.push([start, end]);
    else if (para === null) para = start;
  }
  if (fence) ranges.push([fence.start, text.length]);
  endPara(text.length);
  return ranges;
}

// The code spans of the paragraph text [from, to), into `ranges`: each run
// of backticks not after a backslash, to the next run of its length; the
// runs between are inside it. Each length's runs are walked once.
function codeSpans(text, from, to, ranges) {
  const runs = [];
  for (let i = from; i < to;) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (j < to && text[j] === "`") j++;
    runs.push({ at: i, size: j - i, opens: text[i - 1] !== "\\" });
    i = j;
  }
  const bySize = new Map();
  runs.forEach((r, k) => (bySize.get(r.size) ?? bySize.set(r.size, []).get(r.size)).push(k));
  const next = new Map();
  for (let k = 0; k < runs.length; k++) {
    const r = runs[k];
    if (!r.opens) continue;
    const same = bySize.get(r.size);
    let p = next.get(r.size) ?? 0;
    while (p < same.length && same[p] <= k) p++;
    next.set(r.size, p);
    if (p < same.length) {
      ranges.push([r.at, runs[same[p]].at + r.size]);
      k = same[p];
    }
  }
}

// Markdown as TextView gets it (see the header).
function keptMarkdown(text) {
  const tagAt = tagReader(text);
  const commentEnd = commentReader(text);
  const code = codeRanges(text);
  const blanks = blankLines(text);
  let c = 0;
  // Whether a position, growing from call to call, is in code.
  const inCode = (at) => {
    while (c < code.length && code[c][1] <= at) c++;
    return c < code.length && code[c][0] <= at;
  };
  let line = 0;
  let lineEnd = text.indexOf("\n");
  // Whether a position, growing from call to call, starts its line after
  // at most 3 spaces, where a comment starts an HTML block.
  const startsLine = (at) => {
    while (lineEnd >= 0 && lineEnd < at) {
      line = lineEnd + 1;
      lineEnd = text.indexOf("\n", line);
    }
    return at - line <= 3 && /^ *$/.test(text.slice(line, at));
  };
  const marks = /<|!\[/g;
  const out = [];
  let from = 0;
  for (let m = marks.exec(text); m; m = marks.exec(text)) {
    const at = m.index;
    out.push(text.slice(from, at));
    from = at + m[0].length;
    if (m[0] === "<") {
      let end = commentEnd(at);
      if (end >= 0 && (inCode(at) || (!startsLine(at) && blankWithin(blanks, at, end)))) end = -1;
      const link = end < 0 ? webLink(text, at) : null;
      const tag = end < 0 && !link ? tagAt(at) : null;
      if (end >= 0) from = end;
      else if (link) {
        out.push(link.text);
        from = link.end;
      } else if (tag && !tag.close && IMAGES.has(tag.name)) {
        const attrs = attributesOf(tag.body);
        out.push(markdownImage(attrs.alt, attrs.src ?? ""));
        from = tag.end;
      } else out.push(`<${ZWSP}`);
    } else {
      const image = inlineImage(text, at);
      if (image) {
        out.push(markdownImage(image.alt, image.src));
        from = image.end;
      } else if (text[from] === "]") out.push("[Bild");
      else out.push("[Bild: ");
    }
    marks.lastIndex = from;
  }
  out.push(text.slice(from));
  return out.join("").replace(/!\[/g, `!${ZWSP}[`);
}

// A text as TextView gets it (format: "markdown" or
// "html"), see the header; null where it has no text.
export function shownDescription(text, format) {
  const raw = String(text ?? "");
  if (!raw.trim()) return null;
  return format === "html" ? keptHtml(raw) : keptMarkdown(raw);
}

// ==== src/campfire/rows.js ====

export const BUBBLE_WIDTH = 560;
export const STRIPED_RADIUS = 8;
export const FILLED_RADIUS = 12;
export const FILLED_SIDE_RADIUS = 4;
export const BUBBLE_SIZE = 14;
export const BUBBLE_LINE = 21;
export const COMMAND_SIZE = 12.5;
export const ANSWER_SIZE = 14.5;
export const ANSWER_LINE = 23;
export const THINKING_SIZE = 13;
export const THINKING_LINE = 20;
export const THINKING_WIDTH = 620;
export const FIRE = "mods/campfire/fire.gif";
export const FIRE_WIDTH = 28;
export const WORKING_HEIGHT = 24;
export const WORKING = "Arbeitet";
export const THINKING_NOW = "Denkt …";
export const THOUGHT = "Gedacht";
export const seconds = (ms) => `${Math.max(1, Math.round(ms / 1000))} s`;

export const shownText = (row) => shownDescription(row.text, "markdown") ?? "";
export const hasText = (row) => row.text.trim() !== "";

function thinkingMark(row, t, folded) {
  if (row.ms === undefined) return dot(t, "working");
  return hasText(row) ? chevron(t, !folded) : dot(t, "done");
}

function drawThinking(row, prefix, folded, look) {
  const { t } = look;
  const running = row.ms === undefined;
  return v_flex().w_full()
    .child(drawLine(look, { mark: thinkingMark(row, t, folded), name: running ? THINKING_NOW : THOUGHT, measure: running ? null : seconds(row.ms), lit: running }))
    .when(hasText(row) && (running || !folded), (el) =>
      el.child(div().w_full().max_w(THINKING_WIDTH).pl(MARK_WIDTH + LINE_GAP).pt(1).pb(6).text_size(THINKING_SIZE).line_height(`${THINKING_LINE}px`).text_color(t.muted)
        .child(TextView.markdown(`${prefix}-${row.id}`, shownText(row)).selectable(true))));
}

export function drawWorking({ t, mono }) {
  return h_flex().w_full().h(WORKING_HEIGHT).gap(LINE_GAP).items_center().font_family(mono).text_size(LINE_SIZE).text_color(workingText(t))
    .child(image(FIRE).w(FIRE_WIDTH).h(WORKING_HEIGHT).flex_none())
    .child(WORKING);
}

const filledBubble = (el, { t, bubbleTone: tone }, right) =>
  el.px(14).rounded(FILLED_RADIUS).bg(bubbleFill(t, tone)).map((b) => (right ? b.rounded_br(FILLED_SIDE_RADIUS) : b.rounded_bl(FILLED_SIDE_RADIUS)));

const stripedBubble = (el, { t, bubbleTone: tone, bubbleSide }, right) =>
  el.rounded(STRIPED_RADIUS).bg(t.raised).pl(right ? 14 : 14 + STRIPE).pr(right ? 14 + STRIPE : 14)
    .children(insetStripe(bubbleTone(t, tone), STRIPED_RADIUS, bubbleSide));

function drawBubble(row, look) {
  const { t } = look;
  const right = look.bubbleSide === "right";
  const fill = look.bubbleLook === "fill";
  const text = div().text_size(row.command ? COMMAND_SIZE : BUBBLE_SIZE).line_height(`${BUBBLE_LINE}px`).text_color(t.foreground)
    .when(Boolean(row.command), (el) => el.font_family(look.mono))
    .child(row.text);
  const bubble = div().relative().max_w(BUBBLE_WIDTH).py(9).overflow_hidden()
    .map((el) => (fill ? filledBubble(el, look, right) : stripedBubble(el, look, right)))
    .child(text);
  return h_flex().w_full().map((el) => (right ? el.justify_end() : el.justify_start())).child(bubble);
}

export function drawRow(row, prefix, folded, look) {
  if (row.kind === "user") return drawBubble(row, look);
  if (row.kind === "thinking") return drawThinking(row, prefix, folded, look);
  return div().w_full().text_size(ANSWER_SIZE).line_height(`${ANSWER_LINE}px`).text_color(look.t.foreground)
    .child(TextView.markdown(`${prefix}-${row.id}`, shownText(row)).selectable(true));
}

// ==== src/campfire/folds.js ====

const endedThinking = (row) => row?.kind === "thinking" && row.ms !== undefined;
const endedIds = (rows) => rows.filter(endedThinking).map((row) => row.id);

export class ThinkingFolds {
  constructor(chat) {
    this.chat = chat;
    this.reset([]);
  }

  reset(rows) {
    this.flipped = new Set();
    this.ended = new Set(endedIds(rows));
    this.lingering = new Set();
  }

  lingerEnded(rows, cx) {
    const fresh = endedIds(rows).filter((id) => !this.ended.has(id));
    for (const id of fresh) this.ended.add(id);
    const ms = this.chat.chosen.thinkingFoldSeconds * 1000;
    if (!fresh.length || this.chat.chosen.thinking !== "folds" || ms <= 0) return;
    const lingering = this.lingering;
    for (const id of fresh) lingering.add(id);
    cx.timer.after(ms, (cx) => {
      if (fresh.filter((id) => lingering.delete(id)).length) cx.notify();
    });
  }

  foldable(row) {
    return endedThinking(row) && hasText(row);
  }

  folded(row) {
    if (!this.foldable(row)) return false;
    const folds = this.chat.chosen.thinking === "folds" && !this.lingering.has(row.id);
    return folds !== this.flipped.has(row.id);
  }

  toggle(row, cx) {
    if (!this.foldable(row)) return;
    if (this.chat.chosen.thinking === "folds" && this.lingering.delete(row.id)) return cx.notify();
    if (this.flipped.has(row.id)) this.flipped.delete(row.id);
    else this.flipped.add(row.id);
    cx.notify();
  }
}

// ==== lib/settings.js ====

// No import of herdr: scripts/check-private.mjs loads lasso's config.js, and
// with it this module, in plain node.

export const settingsFileOf = (appHome, folder) => `${appHome}/${folder}/settings.json`;

export function shownPath(path, own) {
  return own && path.startsWith(`${own}/`) ? `~${path.slice(own.length)}` : path;
}

export const unreadableFile = (name, error) => `${name} ließ sich nicht lesen: ${error}`;

export const readSettingsFile = (readTextFile, path) => readTextFile(path).then((text) => ({ text }), (e) => ({ error: firstLine(e?.message ?? e) }));

export function readSettings(text, name) {
  if (text === null || text === undefined) return { settings: {}, errors: [] };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { settings: null, errors: [`${name} ist kein gültiges JSON: ${e.message}`] };
  }
  const object = raw !== null && typeof raw === "object" && !Array.isArray(raw);
  return object ? { settings: raw, errors: [] } : { settings: null, errors: [`${name}: Oben muss ein Objekt stehen`] };
}

// ==== src/campfire/settings.js ====

export const SETTINGS_FOLDER = "campfire";
export const THINKING = ["shown", "folds", "hidden"];
export const STARTS = ["chat", "terminal"];
export const BUBBLE_SIDES = ["left", "right"];
export const BUBBLE_LOOKS = ["stripe", "fill"];
export const BUBBLE_TONES = ["blue", "violet", "teal", "green", "yellow"];
export const FOLD_SECONDS_MOST = 60;
export const CHAT_DEFAULTS = { thinking: "folds", thinkingFoldSeconds: 3, start: "chat", bubbleSide: "left", bubbleLook: "stripe", bubbleTone: "blue" };
const CHOICES = { thinking: THINKING, start: STARTS, bubbleSide: BUBBLE_SIDES, bubbleLook: BUBBLE_LOOKS, bubbleTone: BUBBLE_TONES };

export function chatSettings(read, name) {
  if ("error" in read) return { chosen: CHAT_DEFAULTS, problem: unreadableFile(name, read.error) };
  const { settings, errors } = readSettings(read.text, name);
  if (!settings) return { chosen: CHAT_DEFAULTS, problem: errors[0] };
  const chosen = { ...CHAT_DEFAULTS };
  const problems = [];
  for (const [key, allowed] of Object.entries(CHOICES)) {
    const value = settings[key] ?? CHAT_DEFAULTS[key];
    if (allowed.includes(value)) chosen[key] = value;
    else problems.push(`„${key}“ in ${name} ist ${JSON.stringify(value)}, nicht ${orJoined(allowed.map((v) => JSON.stringify(v)))}; es gilt "${CHAT_DEFAULTS[key]}"`);
  }
  const seconds = settings.thinkingFoldSeconds ?? CHAT_DEFAULTS.thinkingFoldSeconds;
  const number = typeof seconds === "number";
  if (number && seconds >= 0 && seconds <= FOLD_SECONDS_MOST) chosen.thinkingFoldSeconds = seconds;
  else problems.push(`„thinkingFoldSeconds“ in ${name} ist ${number ? String(seconds) : JSON.stringify(seconds)}, keine Zahl von 0 bis ${FOLD_SECONDS_MOST}; es gilt ${CHAT_DEFAULTS.thinkingFoldSeconds}`);
  return { chosen, problem: problems.join("; ") };
}

// ==== lib/zoom.js ====

// A length herdr measured, or a wheel's move, in the script's pixels: herdr
// reports them in the window's pixels and scales a script's lengths by its
// zoom (gpui-kit's crates/shell/src/value.rs, scaled_px).

export const unzoomed = (px) => px / (Number(settings()?.zoom) || 1);

// ==== lib/fonts.js ====

// herdr's terminal font, where its settings name one.
export const monoFont = () => settings()?.font_family ?? "JetBrains Mono";

// ==== lib/spans.js ====

export function spanStarts(lengths, gap, pad = 0) {
  const starts = [];
  let at = pad;
  for (const length of lengths) {
    starts.push(at);
    at += length + gap;
  }
  return { starts, content: lengths.length ? at - gap : pad };
}

// herdr runs a scroll_to_item at its next frame: until the handle has moved from
// where it stood (`from`), the list stands where that scroll goes (`to`).
export function reveal(s, from, to) {
  s.revealed = from === to ? null : { from, to };
}

export function scrolledOffset(s, offset) {
  if (s.revealed?.from === offset) return s.revealed.to;
  s.revealed = null;
  return offset;
}

// ==== src/campfire/main.js ====

export const COLUMN = 680;
export const LIST_PADDING = 24;
export const ROW_GAP = 12;
export const TURN_GAP = 36;
export const MEASURE_BATCH = 12;
export const MEASURE_REPORTS = 8;
export const NEAR_END = 12;
export const ESTIMATED_HEIGHT = 44;
export const WATCH_MS = 1000;
export const FETCH_TIMEOUT_MS = 15000;
export const LIVE_MS = 50;
// herdr draws only a copy on screen: one drawn this recently says so with its reads.
export const ON_SCREEN_MS = 1500;
export const WORKING_ID = "campfire-working";
// herdr's scroll_to_bottom brings the last item's top on screen: a last row taller than the list would show its start.
export const END_ID = "campfire-end";
const MEASURE_OFFSET = -20000;
// gpui-kit text/state.rs MAX_SYNC_FULL_REPLACE_BYTES (v0.1.20): a longer Markdown text parses in the background.
const SYNC_MARKDOWN_BYTES = 4096;

export const NOTICES = {
  noTerminal: "Kein Terminal: dieser Chat gehört zu keinem Terminal. Starte „claude“ in einem herdr-Terminal, dann öffnet campfire-claude den Chat an seiner Stelle.",
  noHelper: "Dieses Terminal hat keinen Helper-Prozess von campfire-claude.",
  loading: "Lädt das Gespräch …",
  empty: "Noch keine Nachrichten.",
  failed: (reason) => `Das Gespräch ist nicht erreichbar: ${reason}`,
  dropped: (n) => (n === 1 ? "1 Zeile des Gesprächs war nicht lesbar und fehlt." : `${n} Zeilen des Gesprächs waren nicht lesbar und fehlen.`),
  noLive: "Live-Updates fehlen: campfire-claude meldet sich nicht. Das Gespräch zeigt den gespeicherten Stand.",
  ...PAIR_NOTICES,
};

const NO_LIVE = { connected: false, state: "idle", answering: false, rows: [], dropped: 0, messages: [], unstopped: "", approvals: [] };
const LIST_KEYS = new Set(["up", "down", "pageup", "pagedown", "home", "end"]);

function utf8Length(code) {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

function utf8Bytes(text) {
  let bytes = 0;
  for (const ch of text) bytes += utf8Length(ch.codePointAt(0));
  return bytes;
}
const parsesLate = (row) => row.kind !== "user" && utf8Bytes(shownText(row)) > SYNC_MARKDOWN_BYTES;


export default class Campfire extends View {
  init(_props, cx) {
    const given = props() ?? {};
    if (given.overlay) return this.swapOnce(given, cx);
    this.terminal = given.terminal ?? null;
    this.settingsRead = new Promise((resolve) => (this.settingsReadNow = resolve));
    this.pair = new PairKeeper(this.terminal, async () => {
      await this.settingsRead;
      return props()?.start ?? this.chosen.start;
    });
    this.address = null;
    this.status = this.terminal ? "noHelper" : "noTerminal";
    this.reason = "";
    this.unreachable = "";
    this.rows = [];
    this.turns = new Set();
    this.saved = [];
    this.savedDropped = 0;
    this.version = null;
    this.live = NO_LIVE;
    this.polling = 0;
    this.folds = new ThinkingFolds(this);
    this.chosen = CHAT_DEFAULTS;
    this.settingsProblem = "";
    this.readingSettings = false;
    this.late = new Set();
    this.heights = {};
    this.lastHeight = {};
    this.drawn = {};
    this.reports = {};
    this.reported = 0;
    this.listWidth = 0;
    this.shown = false;
    this.measuredColumn = 0;
    this.follow = true;
    this.lastOffset = 0;
    this.scroll = VirtualListScrollHandle.new();
    this.sizes = [];
    this.revealed = null;
    this.listFocus = cx.focus_handle();
    this.approvals = new Approvals(this, cx);
    this.drawnAt = null;
    this.field = new Field(this, cx);
    this.cx = cx;
    this.here = false;
    this.keyboardDue = false;
    this.followCommands(cx);
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    this.watch(cx);
  }

  // herdr hands "focus" on a pane.go onto the chat's pane and when a popup over it closes.
  followCommands(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        let command;
        try {
          command = await nextCommand();
        } catch {
          return;
        }
        if (command === "focus" && this.status === "ready") this.keyboardTo();
        cx.notify();
      }
    });
  }

  // herdr tells a mod pane nothing when pane.focus or a click on its tab focuses it (window.rs, v0.1.20); focused() is live.
  followKeyboard() {
    const here = Boolean(this.pair.pane) && focused()?.pane === this.pair.pane;
    if (here !== this.here) this.keyboardDue = here;
    this.here = here;
    if (!this.keyboardDue || this.status !== "ready") return;
    this.keyboardDue = false;
    this.cx.timer.after(0, () => this.keyboardTo());
  }

  keyboardTo() {
    if (this.approvals.current()) this.approvals.focus.focus();
    else this.field.input.focus();
  }

  locked() {
    return this.approvals.current() !== null;
  }

  // Said only where an approval could be drawn and answered.
  onScreen() {
    const drawn = this.drawnAt !== null && Date.now() - this.drawnAt < ON_SCREEN_MS;
    return drawn && this.status === "ready" && !this.unreachable && this.approvals.offered;
  }

  takeLive(live, cx, capabilities) {
    this.field.update(live, cx, capabilities);
    if (this.approvals.update(live, capabilities) && this.here) this.keyboardTo();
  }

  // herdr draws no hidden pair member and no pane of a tab not shown, so leaving the screen shows only here.
  noticeAway() {
    if (this.here && focused()?.pane !== this.pair.pane) this.here = false;
  }

  swapOnce(given, cx) {
    this.overlay = given.overlay;
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        await swapPair(given.terminal ?? null, focused(), () => cx.sleep(PAIR_WAIT_MS));
      } catch (e) {
        notify({ title: SWAP_NOTICES.title, body: SWAP_NOTICES.failed(firstLine(e.message)), level: "error" });
      }
      closeOverlay(this.overlay);
    });
  }

  watch(cx) {
    this.noticeAway();
    this.trackFollow();
    this.readSettings(cx);
    if (!this.terminal) return;
    const address = helperAddress(terminals(), this.terminal);
    this.pair.watch(address, cx);
    // While a request is open the copy on screen draws every watch, so its reads keep saying so.
    if (this.approvals.open().length) cx.notify();
    if (address === this.address) return this.poll(address, cx);
    this.address = address;
    if (address) this.load(address, cx);
    else this.show({ status: "noHelper" }, cx);
  }

  readSettings(cx) {
    if (this.readingSettings) return;
    this.readingSettings = true;
    const path = settingsFileOf(appHome(), SETTINGS_FOLDER);
    cx.spawn(async (cx) => {
      const read = await readSettingsFile(readTextFile, path);
      this.readingSettings = false;
      const { chosen, problem } = chatSettings(read, shownPath(path, home()));
      this.settingsReadNow();
      if (JSON.stringify(chosen) === JSON.stringify(this.chosen) && problem === this.settingsProblem) return;
      this.chosen = chosen;
      this.settingsProblem = problem;
      this.takeRows();
      cx.notify();
    });
  }

  close(cx) {
    return this.pair?.close(cx);
  }

  poll(address, cx) {
    if (!address || address !== this.address || this.status !== "ready") return;
    const started = Date.now();
    if (this.polling && started - this.polling < FETCH_TIMEOUT_MS) return;
    this.polling = started;
    const acked = this.field.acked();
    cx.spawn(async (cx) => {
      const next = await askHelper(address, this.version, this.onScreen());
      if (this.polling !== started) return;
      this.polling = 0;
      if (this.address !== address) return;
      if (next.status === "ready") {
        this.field.settled(acked);
        this.update(next, cx, acked.size > 0);
      }
      else this.lost(next.reason, cx);
      this.pollSoon(address, cx);
    });
  }

  pollSoon(address, cx) {
    if (this.live.state === "busy") cx.timer.after(LIVE_MS, (cx) => this.poll(address, cx));
  }

  load(address, cx) {
    this.status = "loading";
    cx.notify();
    cx.spawn(async (cx) => {
      const late = cx.sleep(FETCH_TIMEOUT_MS).then(() => ({ status: "failed", reason: `keine Antwort nach ${FETCH_TIMEOUT_MS / 1000} s` }));
      const next = await Promise.race([askHelper(address, null, this.onScreen()), late]);
      if (this.address !== address) return;
      this.show(next, cx);
      this.pollSoon(address, cx);
    });
  }

  show({ status, rows = [], dropped = 0, reason = "", version = null, capabilities = NO_CAPABILITIES, live = NO_LIVE }, cx) {
    this.status = status;
    this.reason = reason;
    this.unreachable = "";
    this.saved = rows;
    this.savedDropped = dropped;
    this.version = version;
    this.field.reclaim();
    this.live = live;
    this.takeLive(live, cx, capabilities);
    this.polling = 0;
    this.folds.reset([...rows, ...live.rows]);
    this.heights = {};
    this.lastHeight = {};
    this.drawn = {};
    this.reports = {};
    this.takeRows();
    this.shown = false;
    this.follow = true;
    this.scroll.scroll_to_bottom();
    cx.notify();
  }

  update({ rows, dropped, version, capabilities, live }, cx, settled = false) {
    this.takeLive(live, cx, capabilities);
    if (!settled && !rows && !this.unreachable && version === this.version && JSON.stringify(live) === JSON.stringify(this.live)) return;
    this.unreachable = "";
    if (rows) {
      this.saved = rows;
      this.savedDropped = dropped;
    }
    this.version = version;
    this.live = live;
    this.takeRows();
    this.folds.lingerEnded([...this.saved, ...this.live.rows], cx);
    this.keepAtEnd();
    cx.notify();
  }

  lost(reason, cx) {
    this.unreachable = reason;
    this.live = { ...NO_LIVE, connected: this.live.connected };
    this.takeLive(this.live, cx);
    this.takeRows();
    cx.notify();
  }

  get dropped() {
    return this.savedDropped + this.live.dropped;
  }

  // A row that takes the place of one gone with its kind and text (a live
  // answer once saved) keeps that one's height.
  takeRows() {
    const before = this.rows;
    const turnsBefore = this.turns;
    const served = [...this.saved, ...this.live.rows];
    const all = [...served, ...this.field.rowsBeside(new Set([...served, ...this.live.messages].map((r) => r.id)))];
    this.rows = this.chosen.thinking === "hidden" ? all.filter((row) => row.kind !== "thinking") : all;
    this.turns = new Set(this.rows.filter((row, i) => row.kind === "user" && i > 0 && this.rows[i - 1].kind !== "user").map((row) => row.id));
    this.late = new Set(this.rows.filter(parsesLate).map((row) => row.id));
    const ids = new Set(this.rows.map((row) => row.id));
    const gone = before.filter((row) => !ids.has(row.id));
    if (!gone.length) return;
    for (const row of this.rows) {
      if (row.id in this.lastHeight) continue;
      const was = gone.find((g) => g.kind === row.kind && g.text === row.text);
      if (!was || !(was.id in this.lastHeight)) continue;
      this.lastHeight[row.id] = this.lastHeight[was.id];
      const drawn = this.drawn[was.id];
      if (drawn) this.drawn[row.id] = { ...drawn, row: { ...drawn.row, id: row.id } };
      const key = this.measureKey(was, turnsBefore);
      if (key in this.heights) this.heights[this.measureKey(row)] = this.heights[key];
    }
  }

  measureKey(row, turns = this.turns) {
    const key = `${row.id}:${row.text.length}${turns.has(row.id) ? ":turn" : ""}`;
    if (row.kind === "user") return `${key}:${this.chosen.bubbleLook}`;
    if (row.kind !== "thinking") return key;
    if (row.ms === undefined) return `${key}:now`;
    return `${key}:${this.folds.folded(row) ? "folded" : "open"}`;
  }

  working() {
    return this.status === "ready" && this.live.connected && this.live.state === "busy";
  }

  canSend() {
    return this.status === "ready" && this.live.connected;
  }

  tell(verb, body) {
    return this.address ? tellHelper(this.address, verb, body) : Promise.resolve({ ok: false, reason: NOTICES.noHelper });
  }

  sent(cx) {
    this.takeRows();
    this.follow = true;
    this.revealed = null;
    this.scroll.scroll_to_bottom();
    cx.notify();
  }

  told(cx) {
    this.takeRows();
    this.poll(this.address, cx);
    cx.notify();
  }

  leaveField(cx) {
    this.listFocus.focus();
    cx.notify();
  }

  itemAt(starts, y) {
    const found = starts.findIndex((top, i) => top + this.sizes[i] > y);
    const index = found < 0 ? Math.max(0, starts.length - 1) : found;
    return { index, top: starts[index] ?? 0 };
  }

  // herdr's list scrolls to an item, not by pixels: each key but End brings an item's top to the top.
  listKey(e, cx) {
    const mod = e.modifiers ?? {};
    if (!LIST_KEYS.has(e.key) || mod.control || mod.alt || mod.platform || mod.shift || !this.sizes.length) return;
    cx.stop_propagation();
    const at = this.scroll.offset().y;
    if (e.key === "end") {
      this.follow = true;
      this.revealed = null;
      this.scroll.scroll_to_bottom();
      return cx.notify();
    }
    const { starts } = spanStarts(this.sizes, 0);
    const here = this.itemAt(starts, at);
    const page = this.scroll.viewport_size().height;
    let index;
    if (e.key === "home") index = 0;
    else if (e.key === "up") index = here.top < at ? here.index : here.index - 1;
    else if (e.key === "down") index = here.index + 1;
    else if (e.key === "pageup") index = this.itemAt(starts, Math.max(0, at - page)).index;
    else index = this.itemAt(starts, at + page).index;
    index = Math.max(0, Math.min(index, this.sizes.length - 1));
    if (starts[index] < at) {
      this.follow = false;
      reveal(this, at, starts[index]);
    }
    this.scroll.scroll_to_item(index, "top");
    cx.notify();
  }

  trackFollow() {
    const at = scrolledOffset(this, this.scroll.offset().y);
    if (at + this.scroll.viewport_size().height >= this.scroll.content_size().height - 2) this.follow = true;
    else if (at < this.lastOffset - 4) this.follow = false;
    this.lastOffset = at;
  }

  keepAtEnd() {
    this.trackFollow();
    if (!this.follow) return;
    this.scroll.scroll_to_bottom();
    // The request runs before the next frame: an offset above this end after it is the reader's own scrolling.
    this.lastOffset = Math.max(this.lastOffset, this.scroll.content_size().height - this.scroll.viewport_size().height);
  }

  resize(size, cx) {
    const width = unzoomed(size.width);
    if (Math.abs(width - this.listWidth) <= 1) return;
    this.listWidth = width;
    cx.notify();
  }

  // herdr reports window pixels: scaling by the given width over the reported
  // one undoes the zoom.
  measured(row, key, folded, column, width, size, cx) {
    if (column !== this.measuredColumn) return;
    const height = (size.width > 0 ? (size.height * width) / size.width : size.height) - ROW_GAP;
    const last = this.reports[key];
    const count = (last?.count ?? 0) + 1;
    this.reports[key] = { height, round: ++this.reported, count };
    const agreed = last && Math.abs(last.height - height) <= 0.5;
    if (key in this.heights || agreed || count >= MEASURE_REPORTS) {
      this.heights[key] = height;
      this.lastHeight[row.id] = height;
      this.drawn[row.id] = { row, folded };
      this.keepAtEnd();
    }
    cx.notify();
  }

  width() {
    return this.listWidth || COLUMN + 2 * LIST_PADDING;
  }

  wrap(row, prefix = "row", folded = this.folds.folded(row)) {
    return h_flex().w_full().justify_center().px(LIST_PADDING).py(ROW_GAP / 2)
      .when(this.turns.has(row.id), (el) => el.pt(TURN_GAP - ROW_GAP / 2))
      .child(div().w_full().max_w(COLUMN).child(row.id === WORKING_ID ? drawWorking(this.look) : drawRow(row, prefix, folded, this.look)));
  }

  item({ row, folded }) {
    return row.id === END_ID ? div() : this.wrap(row, "row", folded);
  }

  // herdr-shell materialize.rs SizeObserver (v0.1.20) reports a size only when it changes under the id: a new id asks again.
  measure(row, column, width) {
    const key = this.measureKey(row);
    const folded = this.folds.folded(row);
    const observer = key in this.heights ? "watched" : (this.reports[key]?.round ?? 0);
    return div().id(`measure-${key}`).relative().w(width).flex_none()
      .child(this.wrap(row, "measure", folded))
      .child(div().id(`measure-${key}:${observer}`).absolute().inset_0()
        .on_size_change((size, cx) => this.measured(row, key, folded, column, width, size, cx)));
  }

  // Until its new height is known a changed row draws as last measured, so text and height change in one frame.
  placed(row, key) {
    if (key in this.heights) return { row, folded: this.folds.folded(row), size: this.heights[key] + ROW_GAP };
    const drawn = this.drawn[row.id] ?? { row, folded: this.folds.folded(row) };
    return { ...drawn, size: (this.lastHeight[row.id] ?? ESTIMATED_HEIGHT) + ROW_GAP };
  }

  list() {
    const rows = this.rows;
    const width = this.width();
    const column = Math.min(COLUMN, width - 2 * LIST_PADDING);
    if (column !== this.measuredColumn) {
      this.heights = {};
      this.reports = {};
      this.measuredColumn = column;
    }
    const keys = new Map(rows.map((row) => [row, this.measureKey(row)]));
    const pending = new Set(rows.filter((row) => !(keys.get(row) in this.heights)).slice(-MEASURE_BATCH));
    const measured = rows.filter((row) => pending.has(row) || (this.late.has(row.id) && keys.get(row) in this.heights));
    const ready = this.shown || rows.slice(-NEAR_END).every((row) => keys.get(row) in this.heights);
    this.shown = ready;
    const items = rows.map((row) => this.placed(row, keys.get(row)));
    if (this.working()) items.push({ row: { id: WORKING_ID }, size: WORKING_HEIGHT + ROW_GAP });
    items.push({ row: { id: END_ID }, size: 0 });
    this.sizes = items.map((item) => item.size);
    let body = v_flex().id("campfire-list").relative().flex_1().min_h(0).w_full()
      .track_focus(this.listFocus).on_key_down((e, cx) => this.listKey(e, cx))
      .when(!ready, (el) => el.invisible())
      .child(v_virtual_list("campfire-rows", items.length, items.map((item) => item.size), (i) => items[i].row.id, (range) => items.slice(range.start, range.end).map((item) => this.item(item)))
        .track_scroll(this.scroll).on_item_click((id, cx) => this.folds.toggle(this.rows.find((r) => r.id === id), cx)).size_full())
      .child(Scrollbar.vertical("campfire-rows").absolute().inset_0());
    if (measured.length) {
      body = body.child(v_flex().id("campfire-measure").absolute().top(0).left(MEASURE_OFFSET).w(width)
        .children(measured.map((row) => this.measure(row, column, width))));
    }
    return body;
  }

  noticeText() {
    if (this.status === "failed") return NOTICES.failed(this.reason);
    if (this.status !== "ready") return NOTICES[this.status];
    return this.dropped ? NOTICES.dropped(this.dropped) : NOTICES.empty;
  }

  noticeState() {
    return this.status === "failed" || (this.status === "ready" && this.dropped) ? "failed" : "idle";
  }

  notice() {
    return v_flex().id("campfire-notice").flex_1().items_center().justify_center().px(LIST_PADDING)
      .child(h_flex().max_w(COLUMN).child(statusLine(this.look, { text: this.noticeText(), state: this.noticeState(), fill: false })));
  }

  line(id, text, state = "failed") {
    return h_flex().id(id).w_full().justify_center().px(LIST_PADDING).py(2).flex_none()
      .child(div().w_full().max_w(COLUMN).child(statusLine(this.look, { text, state })));
  }

  render() {
    if (this.overlay) return div();
    this.drawnAt = Date.now();
    this.followKeyboard();
    const t = theme();
    this.look = { ...this.chosen, t, mono: monoFont() };
    const ready = this.status === "ready";
    const shown = ready && (this.rows.length > 0 || this.working());
    return v_flex().id("campfire").size_full().bg(t.surface)
      .on_size_change((size, cx) => this.resize(size, cx))
      .child(shown ? this.list() : this.notice())
      .when(shown && this.dropped > 0, (el) => el.child(this.line("campfire-dropped", NOTICES.dropped(this.dropped))))
      .when(ready && Boolean(this.unreachable), (el) => el.child(this.line("campfire-unreachable", NOTICES.failed(this.unreachable))))
      .when(Boolean(this.settingsProblem), (el) => el.child(this.line("campfire-settings", this.settingsProblem)))
      .when(Boolean(this.pair.problem.text), (el) => el.child(this.line("campfire-pair", this.pair.problem.text, this.pair.problem.state)))
      .when(ready && !this.live.connected, (el) => el.child(this.line("campfire-no-live", NOTICES.noLive, "idle")))
      .when(ready, (el) => el.child(this.field.draw(this.look, COLUMN, LIST_PADDING, this.approvals.draw(this.look))));
  }
}
