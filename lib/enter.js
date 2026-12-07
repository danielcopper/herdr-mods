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
