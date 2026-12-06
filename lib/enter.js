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
