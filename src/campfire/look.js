import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { COPPER_HUES, copperColors, copperKey, layered, tint } from "../../lib/colors.js";

// On a theme without copper's colors, a filled bubble is its tone at this
// alpha laid over the surface, and the selected answer's border the accent
// at PICKED_ALPHA.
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

const px = (n) => `${n}px`;

export function bubbleTone(t, tone) {
  const own = copperColors(t) ? t[`copper-${tone}`] : undefined;
  return own ?? t[COPPER_HUES[tone]] ?? t.accent;
}

export function bubbleFill(t, tone) {
  if (copperColors(t)) return t[copperKey(tone, 4)];
  return layered(t[COPPER_HUES[tone]], FILL_ALPHA, t.surface, t.raised);
}

export const workingText = (t) => (copperColors(t) ? t[copperKey("orange", "text")] : t.working);
export const blockedText = (t) => (copperColors(t) ? t[copperKey("red", "text")] : t.blocked);
export const cardGround = (t) => (copperColors(t) ? t[copperKey("neutral", 4)] : t.raised);
export const pickedLine = (t) => tint(t.accent, PICKED_ALPHA);

// herdr's side bar marks: a ring waits, grey is done, working runs, blocked failed.
export function dot(t, state) {
  const el = div().flex_none().w(DOT).h(DOT).rounded(DOT / 2);
  if (state === "idle") return el.border(1.5).border_color(t.dim);
  if (state === "working") return el.bg(t.working).loop("opacity", PULSE);
  return el.bg(state === "failed" ? t.blocked : t.dim);
}

export const chevron = (t, open) => div().text_size(10).text_color(t.dim).child(open ? "▾" : "▸");

// A status text's name wraps (`wraps`): it says why, and a cut would lose it.
export function drawLine(t, mono, { id, mark, name, detail = "", measure = null, lit = false, uiName = false, uiDetail = false, wraps = false, fill = true }) {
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

export function chatButton(t, id, label, solid, action, mark = null) {
  return h_flex().id(id).flex_none().h(26).px(10).gap(7).items_center().rounded(6).text_size(12).font_medium().cursor_pointer()
    .bg(solid ? t.foreground : t.raised).text_color(solid ? t.surface : t.foreground)
    .hover((s) => s.opacity(0.85))
    .on_click((_e, cx) => action(cx))
    .when(Boolean(mark), (el) => el.child(mark))
    .child(label);
}
