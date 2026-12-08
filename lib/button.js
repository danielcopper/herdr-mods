import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

export const COMPACT_HEIGHT = 26;

// A button; `primary` is the solid one. A disabled one ignores clicks.
export function button(t, id, label, primary, action, { disabled = false, compact = false, mark = null } = {}) {
  const click = (_e, cx) => {
    if (!disabled) action(cx);
  };
  if (compact) {
    return h_flex().id(id).flex_none().h(COMPACT_HEIGHT).px(10).gap(7).items_center().rounded(6).text_size(12).font_medium().cursor_pointer()
      .when(disabled, (el) => el.opacity(0.5))
      .bg(primary ? t.foreground : t.raised)
      .text_color(primary ? t.surface : t.foreground)
      .hover((s) => s.opacity(0.85))
      .on_click(click)
      .when(Boolean(mark), (el) => el.child(mark))
      .child(label);
  }
  return div()
    .id(id)
    .px(12)
    .py(7)
    .rounded(6)
    .text_size(12)
    .cursor_pointer()
    .opacity(disabled ? 0.5 : 1)
    .bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .when(primary, (el) => el.font_semibold())
    .hover((s) => s.bg(primary ? t.accent : t.hover))
    .on_click(click)
    .child(label);
}
