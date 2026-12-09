import { View, div } from "gpui-kit";
import { Scrollbar, VirtualListScrollHandle, h_flex, v_flex, v_virtual_list } from "gpui-base";
import { appHome, checking, closeOverlay, focused, home, nextCommand, notify, props, readTextFile, terminals, theme } from "herdr";
import { NO_CAPABILITIES, askHelper, helperAddress, tellHelper } from "./conversation.js";
import { Field } from "./field.js";
import { Approvals } from "./approval.js";
import { PAIR_NOTICES, PAIR_WAIT_MS, PairKeeper } from "./keeper.js";
import { SWAP_NOTICES, swapPair } from "./swap.js";
import { WORKING_HEIGHT, drawRow, drawWorking, hasText, shownText } from "./rows.js";
import { statusLine } from "./look.js";
import { CHAT_DEFAULTS, SETTINGS_FOLDER, chatSettings } from "./settings.js";
import { unzoomed } from "../../lib/zoom.js";
import { monoFont } from "../../lib/fonts.js";
import { readSettingsFile, settingsFileOf, shownPath } from "../../lib/settings.js";
import { firstLine } from "../../lib/text.js";
import { reveal, scrolledOffset, spanStarts } from "../../lib/spans.js";
export * from "./keeper.js";
export * from "./swap.js";
export * from "./field.js";
export * from "./stopper.js";
export * from "./approval.js";
export * from "./look.js";
export * from "./settings.js";
export * from "./rows.js";

export const COLUMN = 680;
export const LIST_PADDING = 24;
export const ROW_GAP = 12;
export const TURN_GAP = 36;
export const MEASURE_BATCH = 12;
export const MEASURE_REPORTS = 8;
export const NEAR_END = 12;
export const ESTIMATED_HEIGHT = 44;
export const WATCH_MS = 1000;
export const FETCH_TIMEOUT_MS = 15000;
export const LIVE_MS = 50;
// herdr draws only a copy on screen: one drawn this recently says so with its reads.
export const ON_SCREEN_MS = 1500;
export const WORKING_ID = "campfire-working";
// herdr's scroll_to_bottom brings the last item's top on screen: a last row taller than the list would show its start.
export const END_ID = "campfire-end";
const MEASURE_OFFSET = -20000;
// gpui-kit text/state.rs MAX_SYNC_FULL_REPLACE_BYTES (v0.1.20): a longer Markdown text parses in the background.
const SYNC_MARKDOWN_BYTES = 4096;

export const NOTICES = {
  noTerminal: "Kein Terminal: dieser Chat gehört zu keinem Terminal. Starte „claude“ in einem herdr-Terminal, dann öffnet campfire-claude den Chat an seiner Stelle.",
  noHelper: "Dieses Terminal hat keinen Helper-Prozess von campfire-claude.",
  loading: "Lädt das Gespräch …",
  empty: "Noch keine Nachrichten.",
  failed: (reason) => `Das Gespräch ist nicht erreichbar: ${reason}`,
  dropped: (n) => (n === 1 ? "1 Zeile des Gesprächs war nicht lesbar und fehlt." : `${n} Zeilen des Gesprächs waren nicht lesbar und fehlen.`),
  noLive: "Live-Updates fehlen: campfire-claude meldet sich nicht. Das Gespräch zeigt den gespeicherten Stand.",
  ...PAIR_NOTICES,
};

const NO_LIVE = { connected: false, state: "idle", answering: false, rows: [], dropped: 0, messages: [], unstopped: "", approvals: [] };
const LIST_KEYS = new Set(["up", "down", "pageup", "pagedown", "home", "end"]);

function utf8Length(code) {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

function utf8Bytes(text) {
  let bytes = 0;
  for (const ch of text) bytes += utf8Length(ch.codePointAt(0));
  return bytes;
}
const parsesLate = (row) => row.kind !== "user" && utf8Bytes(shownText(row)) > SYNC_MARKDOWN_BYTES;
const endedThinking = (rows) => rows.filter((row) => row.kind === "thinking" && row.ms !== undefined).map((row) => row.id);


export default class Campfire extends View {
  init(_props, cx) {
    const given = props() ?? {};
    if (given.overlay) return this.swapOnce(given, cx);
    this.terminal = given.terminal ?? null;
    this.settingsRead = new Promise((resolve) => (this.settingsReadNow = resolve));
    this.pair = new PairKeeper(this.terminal, async () => {
      await this.settingsRead;
      return props()?.start ?? this.chosen.start;
    });
    this.address = null;
    this.status = this.terminal ? "noHelper" : "noTerminal";
    this.reason = "";
    this.unreachable = "";
    this.rows = [];
    this.turns = new Set();
    this.saved = [];
    this.savedDropped = 0;
    this.version = null;
    this.live = NO_LIVE;
    this.polling = 0;
    this.flipped = new Set();
    this.ended = new Set();
    this.lingering = new Set();
    this.chosen = CHAT_DEFAULTS;
    this.settingsProblem = "";
    this.readingSettings = false;
    this.late = new Set();
    this.heights = {};
    this.lastHeight = {};
    this.drawn = {};
    this.reports = {};
    this.reported = 0;
    this.listWidth = 0;
    this.shown = false;
    this.measuredColumn = 0;
    this.follow = true;
    this.lastOffset = 0;
    this.scroll = VirtualListScrollHandle.new();
    this.sizes = [];
    this.revealed = null;
    this.listFocus = cx.focus_handle();
    this.approvals = new Approvals(this, cx);
    this.drawnAt = null;
    this.field = new Field(this, cx);
    this.cx = cx;
    this.here = false;
    this.keyboardDue = false;
    this.followCommands(cx);
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    this.watch(cx);
  }

  // herdr hands "focus" on a pane.go onto the chat's pane and when a popup over it closes.
  followCommands(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        let command;
        try {
          command = await nextCommand();
        } catch {
          return;
        }
        if (command === "focus" && this.status === "ready") this.keyboardTo();
        cx.notify();
      }
    });
  }

  // herdr tells a mod pane nothing when pane.focus or a click on its tab focuses it (window.rs, v0.1.20); focused() is live.
  followKeyboard() {
    const here = Boolean(this.pair.pane) && focused()?.pane === this.pair.pane;
    if (here !== this.here) this.keyboardDue = here;
    this.here = here;
    if (!this.keyboardDue || this.status !== "ready") return;
    this.keyboardDue = false;
    this.cx.timer.after(0, () => this.keyboardTo());
  }

  keyboardTo() {
    if (this.approvals.current()) this.approvals.focus.focus();
    else this.field.input.focus();
  }

  locked() {
    return this.approvals.current() !== null;
  }

  // Said only where an approval could be drawn and answered.
  onScreen() {
    const drawn = this.drawnAt !== null && Date.now() - this.drawnAt < ON_SCREEN_MS;
    return drawn && this.status === "ready" && !this.unreachable && this.approvals.offered;
  }

  takeLive(live, cx, capabilities) {
    this.field.update(live, cx, capabilities);
    if (this.approvals.update(live, capabilities) && this.here) this.keyboardTo();
  }

  // herdr draws no hidden pair member and no pane of a tab not shown, so leaving the screen shows only here.
  noticeAway() {
    if (this.here && focused()?.pane !== this.pair.pane) this.here = false;
  }

  swapOnce(given, cx) {
    this.overlay = given.overlay;
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        await swapPair(given.terminal ?? null, focused(), () => cx.sleep(PAIR_WAIT_MS));
      } catch (e) {
        notify({ title: SWAP_NOTICES.title, body: SWAP_NOTICES.failed(firstLine(e.message)), level: "error" });
      }
      closeOverlay(this.overlay);
    });
  }

  watch(cx) {
    this.noticeAway();
    this.trackFollow();
    this.readSettings(cx);
    if (!this.terminal) return;
    const address = helperAddress(terminals(), this.terminal);
    this.pair.watch(address, cx);
    // While a request is open the copy on screen draws every watch, so its reads keep saying so.
    if (this.approvals.open().length) cx.notify();
    if (address === this.address) return this.poll(address, cx);
    this.address = address;
    if (address) this.load(address, cx);
    else this.show({ status: "noHelper" }, cx);
  }

  readSettings(cx) {
    if (this.readingSettings) return;
    this.readingSettings = true;
    const path = settingsFileOf(appHome(), SETTINGS_FOLDER);
    cx.spawn(async (cx) => {
      const read = await readSettingsFile(readTextFile, path);
      this.readingSettings = false;
      const { chosen, problem } = chatSettings(read, shownPath(path, home()));
      this.settingsReadNow();
      if (JSON.stringify(chosen) === JSON.stringify(this.chosen) && problem === this.settingsProblem) return;
      this.chosen = chosen;
      this.settingsProblem = problem;
      this.takeRows();
      cx.notify();
    });
  }

  close(cx) {
    return this.pair?.close(cx);
  }

  poll(address, cx) {
    if (!address || address !== this.address || this.status !== "ready") return;
    const started = Date.now();
    if (this.polling && started - this.polling < FETCH_TIMEOUT_MS) return;
    this.polling = started;
    const acked = this.field.acked();
    cx.spawn(async (cx) => {
      const next = await askHelper(address, this.version, this.onScreen());
      if (this.polling !== started) return;
      this.polling = 0;
      if (this.address !== address) return;
      if (next.status === "ready") {
        this.field.settled(acked);
        this.update(next, cx, acked.size > 0);
      }
      else this.lost(next.reason, cx);
      this.pollSoon(address, cx);
    });
  }

  pollSoon(address, cx) {
    if (this.live.state === "busy") cx.timer.after(LIVE_MS, (cx) => this.poll(address, cx));
  }

  load(address, cx) {
    this.status = "loading";
    cx.notify();
    cx.spawn(async (cx) => {
      const late = cx.sleep(FETCH_TIMEOUT_MS).then(() => ({ status: "failed", reason: `keine Antwort nach ${FETCH_TIMEOUT_MS / 1000} s` }));
      const next = await Promise.race([askHelper(address, null, this.onScreen()), late]);
      if (this.address !== address) return;
      this.show(next, cx);
      this.pollSoon(address, cx);
    });
  }

  show({ status, rows = [], dropped = 0, reason = "", version = null, capabilities = NO_CAPABILITIES, live = NO_LIVE }, cx) {
    this.status = status;
    this.reason = reason;
    this.unreachable = "";
    this.saved = rows;
    this.savedDropped = dropped;
    this.version = version;
    this.field.reclaim();
    this.live = live;
    this.takeLive(live, cx, capabilities);
    this.polling = 0;
    this.flipped = new Set();
    this.ended = new Set(endedThinking([...rows, ...live.rows]));
    this.lingering = new Set();
    this.heights = {};
    this.lastHeight = {};
    this.drawn = {};
    this.reports = {};
    this.takeRows();
    this.shown = false;
    this.follow = true;
    this.scroll.scroll_to_bottom();
    cx.notify();
  }

  update({ rows, dropped, version, capabilities, live }, cx, settled = false) {
    this.takeLive(live, cx, capabilities);
    if (!settled && !rows && !this.unreachable && version === this.version && JSON.stringify(live) === JSON.stringify(this.live)) return;
    this.unreachable = "";
    if (rows) {
      this.saved = rows;
      this.savedDropped = dropped;
    }
    this.version = version;
    this.live = live;
    this.takeRows();
    this.lingerEnded(cx);
    this.keepAtEnd();
    cx.notify();
  }

  lingerEnded(cx) {
    const fresh = endedThinking([...this.saved, ...this.live.rows]).filter((id) => !this.ended.has(id));
    for (const id of fresh) this.ended.add(id);
    const ms = this.chosen.thinkingFoldSeconds * 1000;
    if (!fresh.length || this.chosen.thinking !== "folds" || ms <= 0) return;
    const lingering = this.lingering;
    for (const id of fresh) lingering.add(id);
    cx.timer.after(ms, (cx) => {
      if (fresh.filter((id) => lingering.delete(id)).length) cx.notify();
    });
  }

  lost(reason, cx) {
    this.unreachable = reason;
    this.live = { ...NO_LIVE, connected: this.live.connected };
    this.takeLive(this.live, cx);
    this.takeRows();
    cx.notify();
  }

  get dropped() {
    return this.savedDropped + this.live.dropped;
  }

  // A row that takes the place of one gone with its kind and text (a live
  // answer once saved) keeps that one's height.
  takeRows() {
    const before = this.rows;
    const turnsBefore = this.turns;
    const served = [...this.saved, ...this.live.rows];
    const all = [...served, ...this.field.rowsBeside(new Set([...served, ...this.live.messages].map((r) => r.id)))];
    this.rows = this.chosen.thinking === "hidden" ? all.filter((row) => row.kind !== "thinking") : all;
    this.turns = new Set(this.rows.filter((row, i) => row.kind === "user" && i > 0 && this.rows[i - 1].kind !== "user").map((row) => row.id));
    this.late = new Set(this.rows.filter(parsesLate).map((row) => row.id));
    const ids = new Set(this.rows.map((row) => row.id));
    const gone = before.filter((row) => !ids.has(row.id));
    if (!gone.length) return;
    for (const row of this.rows) {
      if (row.id in this.lastHeight) continue;
      const was = gone.find((g) => g.kind === row.kind && g.text === row.text);
      if (!was || !(was.id in this.lastHeight)) continue;
      this.lastHeight[row.id] = this.lastHeight[was.id];
      const drawn = this.drawn[was.id];
      if (drawn) this.drawn[row.id] = { ...drawn, row: { ...drawn.row, id: row.id } };
      const key = this.measureKey(was, turnsBefore);
      if (key in this.heights) this.heights[this.measureKey(row)] = this.heights[key];
    }
  }

  foldable(row) {
    return row?.kind === "thinking" && row.ms !== undefined && hasText(row);
  }

  folded(row) {
    if (!this.foldable(row)) return false;
    const folds = this.chosen.thinking === "folds" && !this.lingering.has(row.id);
    return folds !== this.flipped.has(row.id);
  }

  toggle(id, cx) {
    const row = this.rows.find((r) => r.id === id);
    if (!this.foldable(row)) return;
    if (this.chosen.thinking === "folds" && this.lingering.delete(id)) return cx.notify();
    if (this.flipped.has(id)) this.flipped.delete(id);
    else this.flipped.add(id);
    cx.notify();
  }

  measureKey(row, turns = this.turns) {
    const key = `${row.id}:${row.text.length}${turns.has(row.id) ? ":turn" : ""}`;
    if (row.kind === "user") return `${key}:${this.chosen.bubbleLook}`;
    if (row.kind !== "thinking") return key;
    if (row.ms === undefined) return `${key}:now`;
    return `${key}:${this.folded(row) ? "folded" : "open"}`;
  }

  working() {
    return this.status === "ready" && this.live.connected && this.live.state === "busy";
  }

  canSend() {
    return this.status === "ready" && this.live.connected;
  }

  tell(verb, body) {
    return this.address ? tellHelper(this.address, verb, body) : Promise.resolve({ ok: false, reason: NOTICES.noHelper });
  }

  sent(cx) {
    this.takeRows();
    this.follow = true;
    this.revealed = null;
    this.scroll.scroll_to_bottom();
    cx.notify();
  }

  told(cx) {
    this.takeRows();
    this.poll(this.address, cx);
    cx.notify();
  }

  leaveField(cx) {
    this.listFocus.focus();
    cx.notify();
  }

  itemAt(starts, y) {
    const found = starts.findIndex((top, i) => top + this.sizes[i] > y);
    const index = found < 0 ? Math.max(0, starts.length - 1) : found;
    return { index, top: starts[index] ?? 0 };
  }

  // herdr's list scrolls to an item, not by pixels: each key but End brings an item's top to the top.
  listKey(e, cx) {
    const mod = e.modifiers ?? {};
    if (!LIST_KEYS.has(e.key) || mod.control || mod.alt || mod.platform || mod.shift || !this.sizes.length) return;
    cx.stop_propagation();
    const at = this.scroll.offset().y;
    if (e.key === "end") {
      this.follow = true;
      this.revealed = null;
      this.scroll.scroll_to_bottom();
      return cx.notify();
    }
    const { starts } = spanStarts(this.sizes, 0);
    const here = this.itemAt(starts, at);
    const page = this.scroll.viewport_size().height;
    let index;
    if (e.key === "home") index = 0;
    else if (e.key === "up") index = here.top < at ? here.index : here.index - 1;
    else if (e.key === "down") index = here.index + 1;
    else if (e.key === "pageup") index = this.itemAt(starts, Math.max(0, at - page)).index;
    else index = this.itemAt(starts, at + page).index;
    index = Math.max(0, Math.min(index, this.sizes.length - 1));
    if (starts[index] < at) {
      this.follow = false;
      reveal(this, at, starts[index]);
    }
    this.scroll.scroll_to_item(index, "top");
    cx.notify();
  }

  trackFollow() {
    const at = scrolledOffset(this, this.scroll.offset().y);
    if (at + this.scroll.viewport_size().height >= this.scroll.content_size().height - 2) this.follow = true;
    else if (at < this.lastOffset - 4) this.follow = false;
    this.lastOffset = at;
  }

  keepAtEnd() {
    this.trackFollow();
    if (!this.follow) return;
    this.scroll.scroll_to_bottom();
    // The request runs before the next frame: an offset above this end after it is the reader's own scrolling.
    this.lastOffset = Math.max(this.lastOffset, this.scroll.content_size().height - this.scroll.viewport_size().height);
  }

  resize(size, cx) {
    const width = unzoomed(size.width);
    if (Math.abs(width - this.listWidth) <= 1) return;
    this.listWidth = width;
    cx.notify();
  }

  // herdr reports window pixels: scaling by the given width over the reported
  // one undoes the zoom.
  measured(row, key, folded, column, width, size, cx) {
    if (column !== this.measuredColumn) return;
    const height = (size.width > 0 ? (size.height * width) / size.width : size.height) - ROW_GAP;
    const last = this.reports[key];
    const count = (last?.count ?? 0) + 1;
    this.reports[key] = { height, round: ++this.reported, count };
    const agreed = last && Math.abs(last.height - height) <= 0.5;
    if (key in this.heights || agreed || count >= MEASURE_REPORTS) {
      this.heights[key] = height;
      this.lastHeight[row.id] = height;
      this.drawn[row.id] = { row, folded };
      this.keepAtEnd();
    }
    cx.notify();
  }

  width() {
    return this.listWidth || COLUMN + 2 * LIST_PADDING;
  }

  wrap(row, prefix = "row", folded = this.folded(row)) {
    return h_flex().w_full().justify_center().px(LIST_PADDING).py(ROW_GAP / 2)
      .when(this.turns.has(row.id), (el) => el.pt(TURN_GAP - ROW_GAP / 2))
      .child(div().w_full().max_w(COLUMN).child(row.id === WORKING_ID ? drawWorking(this.look) : drawRow(row, prefix, folded, this.look)));
  }

  item({ row, folded }) {
    return row.id === END_ID ? div() : this.wrap(row, "row", folded);
  }

  // herdr-shell materialize.rs SizeObserver (v0.1.20) reports a size only when it changes under the id: a new id asks again.
  measure(row, column, width) {
    const key = this.measureKey(row);
    const folded = this.folded(row);
    const observer = key in this.heights ? "watched" : (this.reports[key]?.round ?? 0);
    return div().id(`measure-${key}`).relative().w(width).flex_none()
      .child(this.wrap(row, "measure", folded))
      .child(div().id(`measure-${key}:${observer}`).absolute().inset_0()
        .on_size_change((size, cx) => this.measured(row, key, folded, column, width, size, cx)));
  }

  // Until its new height is known a changed row draws as last measured, so text and height change in one frame.
  placed(row, key) {
    if (key in this.heights) return { row, folded: this.folded(row), size: this.heights[key] + ROW_GAP };
    const drawn = this.drawn[row.id] ?? { row, folded: this.folded(row) };
    return { ...drawn, size: (this.lastHeight[row.id] ?? ESTIMATED_HEIGHT) + ROW_GAP };
  }

  list() {
    const rows = this.rows;
    const width = this.width();
    const column = Math.min(COLUMN, width - 2 * LIST_PADDING);
    if (column !== this.measuredColumn) {
      this.heights = {};
      this.reports = {};
      this.measuredColumn = column;
    }
    const keys = new Map(rows.map((row) => [row, this.measureKey(row)]));
    const pending = new Set(rows.filter((row) => !(keys.get(row) in this.heights)).slice(-MEASURE_BATCH));
    const measured = rows.filter((row) => pending.has(row) || (this.late.has(row.id) && keys.get(row) in this.heights));
    const ready = this.shown || rows.slice(-NEAR_END).every((row) => keys.get(row) in this.heights);
    this.shown = ready;
    const items = rows.map((row) => this.placed(row, keys.get(row)));
    if (this.working()) items.push({ row: { id: WORKING_ID }, size: WORKING_HEIGHT + ROW_GAP });
    items.push({ row: { id: END_ID }, size: 0 });
    this.sizes = items.map((item) => item.size);
    let body = v_flex().id("campfire-list").relative().flex_1().min_h(0).w_full()
      .track_focus(this.listFocus).on_key_down((e, cx) => this.listKey(e, cx))
      .when(!ready, (el) => el.invisible())
      .child(v_virtual_list("campfire-rows", items.length, items.map((item) => item.size), (i) => items[i].row.id, (range) => items.slice(range.start, range.end).map((item) => this.item(item)))
        .track_scroll(this.scroll).on_item_click((id, cx) => this.toggle(id, cx)).size_full())
      .child(Scrollbar.vertical("campfire-rows").absolute().inset_0());
    if (measured.length) {
      body = body.child(v_flex().id("campfire-measure").absolute().top(0).left(MEASURE_OFFSET).w(width)
        .children(measured.map((row) => this.measure(row, column, width))));
    }
    return body;
  }

  noticeText() {
    if (this.status === "failed") return NOTICES.failed(this.reason);
    if (this.status !== "ready") return NOTICES[this.status];
    return this.dropped ? NOTICES.dropped(this.dropped) : NOTICES.empty;
  }

  noticeState() {
    return this.status === "failed" || (this.status === "ready" && this.dropped) ? "failed" : "idle";
  }

  notice() {
    return v_flex().id("campfire-notice").flex_1().items_center().justify_center().px(LIST_PADDING)
      .child(h_flex().max_w(COLUMN).child(statusLine(this.look, { text: this.noticeText(), state: this.noticeState(), fill: false })));
  }

  line(id, text, state = "failed") {
    return h_flex().id(id).w_full().justify_center().px(LIST_PADDING).py(2).flex_none()
      .child(div().w_full().max_w(COLUMN).child(statusLine(this.look, { text, state })));
  }

  render() {
    if (this.overlay) return div();
    this.drawnAt = Date.now();
    this.followKeyboard();
    const t = theme();
    this.look = { ...this.chosen, t, mono: monoFont() };
    const ready = this.status === "ready";
    const shown = ready && (this.rows.length > 0 || this.working());
    return v_flex().id("campfire").size_full().bg(t.surface)
      .on_size_change((size, cx) => this.resize(size, cx))
      .child(shown ? this.list() : this.notice())
      .when(shown && this.dropped > 0, (el) => el.child(this.line("campfire-dropped", NOTICES.dropped(this.dropped))))
      .when(ready && Boolean(this.unreachable), (el) => el.child(this.line("campfire-unreachable", NOTICES.failed(this.unreachable))))
      .when(Boolean(this.settingsProblem), (el) => el.child(this.line("campfire-settings", this.settingsProblem)))
      .when(Boolean(this.pair.problem.text), (el) => el.child(this.line("campfire-pair", this.pair.problem.text, this.pair.problem.state)))
      .when(ready && !this.live.connected, (el) => el.child(this.line("campfire-no-live", NOTICES.noLive, "idle")))
      .when(ready, (el) => el.child(this.field.draw(this.look, COLUMN, LIST_PADDING, this.approvals.draw(this.look))));
  }
}
