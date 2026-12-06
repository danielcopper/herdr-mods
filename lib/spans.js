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
// where it stood (`s.revealed.from`), the list stands where that scroll goes
// (`s.revealed.to`).
export function scrolledOffset(s, offset) {
  if (s.revealed?.from === offset) return s.revealed.to;
  s.revealed = null;
  return offset;
}
