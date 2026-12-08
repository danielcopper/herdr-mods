import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

export const COMPACT_HEIGHT = 26;

const framed = (el, id, action) => el.id(id).rounded(6).text_size(12).cursor_pointer().on_click((_e, cx) => action(cx));

// A button; `primary` is the solid one. A disabled one ignores clicks.
export function button(t, id, label, primary, action, { disabled = false } = {}) {
  return framed(div(), id, (cx) => {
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

// A low button with an optional `mark` before its label; `primary` is the one in the foreground's color.
export function compactButton(t, id, label, primary, action, mark = null) {
  return framed(h_flex(), id, action).flex_none().h(COMPACT_HEIGHT).px(10).gap(7).items_center().font_medium()
    .bg(primary ? t.foreground : t.raised)
    .text_color(primary ? t.surface : t.foreground)
    .hover((s) => s.opacity(0.85))
    .when(Boolean(mark), (el) => el.child(mark))
    .child(label);
}
