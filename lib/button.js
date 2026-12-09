import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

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
