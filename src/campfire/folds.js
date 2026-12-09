import { hasText } from "./rows.js";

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
