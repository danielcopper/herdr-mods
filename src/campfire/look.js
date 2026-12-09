import { PathBuilder, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { COPPER_HUES, copperKey, copperOr, layered, tint } from "../../lib/colors.js";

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
export function edgeStripe(color, radius, side = "left") {
  const inset = radius - Math.sqrt(radius ** 2 - (radius - STRIPE) ** 2);
  const right = side === "right";
  const x = (n) => (right ? STRIPE - n : n);
  const placed = (el) => (right ? el.right(0) : el.left(0)).absolute().w(STRIPE);
  const end = (path) => placed(window.paint_path(path.close().build(), color)).h(radius);
  return [
    placed(div()).top(radius).bottom(radius).bg(color),
    end(PathBuilder.fill().move_to(x(0), radius).line_to(x(STRIPE), radius).line_to(x(STRIPE), inset).arc_to(radius, radius, 0, false, right, x(0), radius)).top(0),
    end(PathBuilder.fill().move_to(x(0), 0).line_to(x(STRIPE), 0).line_to(x(STRIPE), radius - inset).arc_to(radius, radius, 0, false, !right, x(0), 0)).bottom(0),
  ];
}

// The shape of CSS's `box-shadow: inset` on a rounded box: each end lies between the corner's curve and that curve moved in by the stripe's width.
export function insetStripe(color, radius, side = "left") {
  const [r, s] = [radius, STRIPE];
  const right = side === "right";
  const x = (n) => (right ? r + s - n : n);
  const placed = (el) => (right ? el.right(0) : el.left(0)).absolute();
  const end = (path) => placed(window.paint_path(path.close().build(), color)).w(r + s).h(r);
  return [
    placed(div()).w(s).top(r).bottom(r).bg(color),
    end(PathBuilder.fill().move_to(x(r), 0).arc_to(r, r, 0, false, right, x(0), r).line_to(x(s), r).arc_to(r, r, 0, false, !right, x(r + s), 0)).top(0),
    end(PathBuilder.fill().move_to(x(0), 0).arc_to(r, r, 0, false, right, x(r), r).line_to(x(r + s), r).arc_to(r, r, 0, false, !right, x(s), 0)).bottom(0),
  ];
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
