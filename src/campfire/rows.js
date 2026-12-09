import { div, image } from "gpui-kit";
import { TextView, h_flex, v_flex } from "gpui-base";
import { shownDescription } from "../../lib/description.js";
import { LINE_GAP, LINE_SIZE, MARK_WIDTH, STRIPE, bubbleFill, bubbleTone, chevron, dot, drawLine, insetStripe, workingText } from "./look.js";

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
