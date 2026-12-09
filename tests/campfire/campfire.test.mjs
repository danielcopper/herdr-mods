// The chat mod campfire against a fake herdr (tests/herdr-host.mjs), whose
// host a test puts in globalThis.__chatHost. MOD_MAIN points the tests at
// another copy of main.js (src/campfire/main.js, or a broken one to see a test
// fail). The helper process's answers are a recorded sequence (GLOSSARY.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APPROVALS, LIVE_ANSWER, SAVED_CONVERSATION, SENT_MESSAGES, TEXTLESS_THINKING } from "../../plugins/campfire-claude/tests/sequences/conversation.ts";
import { HERDR_GLOBALS, catppuccinTheme, copperTheme, deferred, element, fakeCx, fakeHerdr, rowHandlerRefused, settle, virtualList } from "../herdr-host.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const mainPath = process.env.MOD_MAIN ? resolve(process.env.MOD_MAIN) : join(repo, "mods/campfire/main.js");

fakeHerdr("__chatHost");

const chat = await import(pathToFileURL(mainPath).href);

const TERM = SAVED_CONVERSATION.terminal;
const termBlock = (id, terminal = TERM, more = {}) => ({ id, type: "block", content: { terminal }, ...more });
const chatBlock = (id, props = SAVED_CONVERSATION.chatProps, more = {}) => ({ id, type: "block", content: { mod: SAVED_CONVERSATION.chatMod, props }, ...more });
const layoutOf = (root) => ({ spaces: [{ id: "w1", name: "Example Project", tabs: [{ id: "c1", name: "1", root }] }] });
// herdr's layout document: a tab whose root row holds the pair (the
// terminal hidden, its chat shown) and another terminal, t9.
function pairedLayout({ chatHidden = false } = {}) {
  return layoutOf({
    id: "s-root", type: "row", children: [
      termBlock("p-other", "t9", { size: { weight: 1 } }),
      { id: "s-pair", type: "row", size: { weight: 1 }, children: [termBlock("p-term", TERM, chatHidden ? {} : { hidden: true }), chatBlock("p-chat", undefined, chatHidden ? { hidden: true } : {})] },
    ],
  });
}
function leavesOf(node, tab, out = []) {
  if (!node.children) out.push({ node, tab });
  for (const child of node.children ?? []) leavesOf(child, tab, out);
  return out;
}
const panesOf = (doc) => doc.spaces.flatMap((space) => space.tabs.flatMap((tab) => leavesOf(tab.root, tab.id)))
  .map(({ node, tab }) => ({ pane: node.id, tab, terminal: node.content.terminal ?? null, ...(node.content.mod ? { mod: node.content.mod } : {}) }));
function docAnswer(host, request) {
  if (request.method === "doc.get") return { result: { value: JSON.parse(JSON.stringify(host.layout.value)), version: host.layout.version } };
  if (request.params.version !== host.layout.version) return { error: { message: "the document changed", data: { kind: "conflict" } } };
  host.layout = { value: JSON.parse(JSON.stringify(request.params.value)), version: host.layout.version + 1 };
  return { result: { version: host.layout.version } };
}

const APP_HOME = "/home/sample-user/.config/herdr-app";
const CHAT_SETTINGS = `${APP_HOME}/campfire/settings.json`;
// herdr's multi-line input, as lasso's tests fake it: set_value tells no
// "change" and puts the cursor at the start; type() is the person typing
// (the cursor after the text, "change" told); enter() is herdr's own Enter,
// where no binding of the mod's took it: a line break in place of the
// selection, the cursor after it, "change" and then "submit" told, with
// `shift` and `secondary` (Ctrl+Enter). replace() puts text in place of the
// selection as typing does; focus() gives it the keyboard (host.keyboard
// "field") and tells "focus", loseFocus() tells "blur"; set_auto_grow is recorded in `autoGrow`.
function textarea(host, opts) {
  let value = "";
  let range = { start: 0, end: 0 };
  const on = {};
  const area = {
    placeholder: opts?.placeholder ?? "",
    autoGrow: null,
    on: (event, fn) => ((on[event] = fn), true),
    value: () => value,
    set_value: (v) => {
      value = v;
      range = { start: 0, end: 0 };
    },
    selected_range: () => ({ ...range }),
    // A second selection after the active one, as a person's second cursor makes; set_selected_range removes it.
    otherSelection: null,
    set_selected_range: (r) => {
      if (!(Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.start <= r.end && r.end <= value.length)) throw new Error("token range is outside the document or empty");
      range = { ...r };
      area.otherSelection = null;
    },
    replace: (text) => {
      const other = area.otherSelection;
      if (other) value = `${value.slice(0, other.start)}${text}${value.slice(other.end)}`;
      value = `${value.slice(0, range.start)}${text}${value.slice(range.end)}`;
      range = { start: range.start + text.length, end: range.start + text.length };
      on.change?.({}, { notify: () => {} });
    },
    set_auto_grow: (min, max) => (area.autoGrow = [min, max]),
    focus: () => {
      host.keyboard = "field";
      on.focus?.({}, { notify: () => {} });
    },
    loseFocus: (cx) => cx.call((own) => on.blur?.({}, own)),
    type: (text, cx) => {
      value = text;
      range = { start: text.length, end: text.length };
      cx.call((own) => on.change?.({}, own));
    },
    enter: (cx, { shift = false, secondary = false } = {}) => {
      value = `${value.slice(0, range.start)}\n${value.slice(range.end)}`;
      range = { start: range.start + 1, end: range.start + 1 };
      cx.call((own) => on.change?.({}, own));
      cx.call((own) => on.submit?.({ shift, secondary }, own));
    },
  };
  return area;
}

// herdr's PathBuilder: each command recorded in order, build() the path with them.
function pathBuilder(fill, width) {
  const commands = [];
  const builder = new Proxy({}, { get: (_t, name) => (name === "build" ? () => ({ fill, width, commands }) : (...args) => (commands.push([name, ...args]), builder)) });
  return builder;
}

// The fake herdr: fetch calls wait until a test answers them; terminals() is
// `terminalList`, agents() `agentList` (none by default), focused() `focus`, props() `copyProps`, theme()
// `colors`, settings() `{ zoom }`, readTextFile() of the chat's settings
// file `settingsText` (an Error: it rejects with it); each a test may change.
// exec answers `hc connect` as herdr-core does from the layout document in
// `layout` (doc.get, and doc.set of the version read, each in `docCalls`);
// panes() and spaces() give its panes and tabs, or `paneList`; run(),
// hc(), notify() and closeOverlay() are recorded in `ran`, `hcCalls`,
// `notified` and `closed`; `docAnswer` and `hcAnswer`, where a test sets
// them, answer first.
function fakeHost({ props = SAVED_CONVERSATION.chatProps, terminal = SAVED_CONVERSATION.terminal, focus = { terminal: "t9" }, labels = {}, zoom = 1, colors = copperTheme("dark"), settingsText = null, layout = pairedLayout() } = {}) {
  const calls = [];
  const host = {
    calls,
    layout: { value: layout, version: 1 },
    docCalls: [],
    paneList: null,
    ran: [],
    hcCalls: [],
    notified: [],
    closed: [],
    checking: () => false,
    exec: async (command, args) => {
      assert.equal(command, "sh");
      assert.match(args[1], /\| hc connect$/);
      const request = JSON.parse(args[4]);
      host.docCalls.push(request);
      const answer = host.docAnswer?.(request) ?? docAnswer(host, request);
      return { code: 0, stdout: `{"jsonrpc":"2.0","id":1,"result":{}}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, ...answer })}\n`, stderr: "" };
    },
    panes: () => host.paneList ?? panesOf(host.layout.value),
    spaces: () => host.layout.value.spaces.map((space) => ({ id: space.id, tabs: space.tabs.map((tab) => ({ id: tab.id })) })),
    run: (name, args) => (host.ran.push([name, args]), null),
    hc: async (args) => (host.hcCalls.push(args), host.hcAnswer?.(args) ?? { code: 0, stdout: "", stderr: "" }),
    notify: (n) => (host.notified.push(n), "n1"),
    closeOverlay: (id) => (host.closed.push(id), null),
    settingsText,
    appHome: () => APP_HOME,
    home: () => "/home/sample-user",
    readTextFile: async (path) => {
      assert.equal(path, CHAT_SETTINGS);
      if (host.settingsText instanceof Error) throw host.settingsText;
      return host.settingsText;
    },
    image: (path) => Object.assign(element("image"), { path }),
    "PathBuilder.fill": () => pathBuilder(true, 0),
    "PathBuilder.stroke": (width) => pathBuilder(false, width),
    "window.paint_path": (path, paint) => Object.assign(element("path"), { path, paint }),
    copyProps: props,
    focus,
    zoom,
    colors,
    terminalList: [
      { address: terminal, labels: { ...labels } },
      { address: "t9", labels: {} },
    ],
    scrolledToBottom: 0,
    fetch: (url, options) => {
      const d = deferred();
      calls.push({ url, options, ...d });
      return d.promise;
    },
    agentList: [],
    agents: () => host.agentList,
    terminals: () => host.terminalList,
    focused: () => host.focus,
    props: () => host.copyProps,
    settings: () => ({ zoom: host.zoom }),
    theme: () => host.colors,
    div: () => element("div"),
    h_flex: () => element("h_flex"),
    v_flex: () => element("v_flex"),
    "TextView.markdown": (id, text) => Object.assign(element("textview"), { viewId: id, source: text }),
    "Scrollbar.vertical": (id) => Object.assign(element("scrollbar"), { listId: id }),
    "TextareaState.new": (opts) => (host.field = textarea(host, opts)),
    "Textarea.new": (state) => Object.assign(element("textarea"), { state }),
    keyboard: null,
    nextCommand: () => {
      host.commandWait = deferred();
      return host.commandWait.promise;
    },
    command: async (name) => {
      host.commandWait.resolve(name);
      await settle();
    },
    scrolledTo: [],
    v_virtual_list: (...args) => host.laidOut(virtualList(...args)),
    scroll: { y: 0, viewport: 0, content: 0 },
    "VirtualListScrollHandle.new": () => ({
      offset: () => ({ x: 0, y: host.scroll.y }),
      viewport_size: () => ({ width: 0, height: host.scroll.viewport }),
      content_size: () => ({ width: 0, height: host.scroll.content }),
      scroll_to_item: (index, how) => host.scrolledTo.push([index, how]),
      scroll_to_bottom: () => {
        host.scrolledToBottom++;
        if (host.scroll.drawn) host.scroll.toBottom = true;
        else host.scroll.y = Math.max(0, host.scroll.content - host.scroll.viewport);
      },
    }),
  };
  // With scroll.drawn, as herdr lays a list out (gpui-base virtual_list.rs, herdr 0.1.20): its content is its items'
  // sizes, and a scroll_to_bottom waits for the next list drawn, then brings its last item on screen with the least
  // scroll, its top to the viewport's top where it starts above it, else its bottom to the viewport's bottom.
  host.laidOut = (list) => {
    const scroll = host.scroll;
    if (!scroll.drawn) return list;
    const sizes = Array.isArray(list.sizes) ? list.sizes : Array(list.count).fill(list.sizes);
    scroll.content = sizes.reduce((sum, size) => sum + size, 0);
    if (scroll.toBottom && sizes.length) {
      const top = scroll.content - sizes.at(-1);
      if (top < scroll.y) scroll.y = top;
      else if (scroll.content > scroll.y + scroll.viewport) scroll.y = scroll.content - scroll.viewport;
    }
    scroll.toBottom = false;
    scroll.y = Math.max(0, Math.min(scroll.y, scroll.content - scroll.viewport));
    return list;
  };
  host.answer = async (result) => {
    const call = calls.find((c) => !c.done);
    assert.ok(call, "no open fetch call");
    call.done = true;
    if (result instanceof Error) call.reject(result);
    else call.resolve({ status: result.status, ok: result.status >= 200 && result.status < 300, url: call.url, text: async () => result.body });
    await settle();
  };
  return host;
}

const ok = (body) => ({ status: 200, body });
const { label: LABEL, address: ADDRESS, path: PATH, tokenHeader: TOKEN_HEADER, chatMod: CHAT_MOD, chatLabel: CHAT_LABEL } = SAVED_CONVERSATION;
const OTHER = "http://127.0.0.1:43124#fedcba9876543210fedcba9876543210";
const PAIRED = "campfire.paired";
// A fetch call as `<url> <token>`, and what a call to the helper at `address` reads as.
const asked = (call) => `${call.url} ${call.options.headers[TOKEN_HEADER]}`;
const askOf = (address) => address.replace("#", `${PATH} `);

// The chat's focus handles in the order it makes them: the conversation's, then the approval's.
const chatCx = (options = {}) => {
  const names = ["list", "approval"];
  let made = 0;
  return fakeCx({
    focusHandle: () => {
      const name = names[made++];
      return { focus: () => (globalThis.__chatHost.keyboard = name) };
    },
    ...options,
  });
};

async function openChat(options = {}) {
  const host = fakeHost({ labels: { [LABEL]: ADDRESS }, ...options });
  globalThis.__chatHost = host;
  const view = new chat.default();
  const cx = chatCx(options.cx);
  view.init(host.copyProps, cx);
  await settle();
  return { view, cx, host };
}
async function loadedChat(options = {}) {
  const opened = await openChat(options);
  await opened.host.answer(ok(JSON.stringify(SAVED_CONVERSATION.conversation)));
  return opened;
}

// The elements under `el` (itself included) that `test` takes.
const findAll = (el, test) => (el && typeof el === "object" ? [...(test(el) ? [el] : []), ...el.kids.flatMap((k) => findAll(k, test))] : []);
const find = (el, test) => findAll(el, test)[0] ?? null;
const byId = (el, id) => find(el, (e) => e.with.id?.[0] === id);
const textOf = (el) => (typeof el === "string" ? el : el.kids.map(textOf).join(""));
// The list's rows, without the zero-high item that ends the list.
function listOf(tree) {
  const list = find(tree, (e) => e.kind === "vlist");
  if (list?.getKey(list.count - 1) !== chat.END_ID) return list;
  assert.equal(list.sizes.at(-1), 0);
  return { ...list, count: list.count - 1, sizes: list.sizes.slice(0, -1) };
}
const drawnRows = (list) => list.render({ start: 0, end: list.count });
const measuring = (tree) => findAll(byId(tree, "campfire-measure"), (e) => e.with.on_size_change && e.with.id?.[0]?.startsWith("measure-"));
const measureWidth = (tree) => byId(tree, "campfire-measure").with.w[0];
const rowIdOf = (el) => el.with.id[0].slice("measure-".length).split(":")[0];
// herdr calling an element's on_size_change with `size`, and a cx for that call.
const resized = (el, size, cx) => cx.call((own) => el.with.on_size_change[0](size, own));
// One frame of herdr's SizeObserver (herdr-shell materialize.rs, 0.1.20):
// each element being measured reports its size when it differs from the
// last one reported under its id, and an id not drawn in a frame loses that
// state. A row whose heightOf(el) is a number has that height in script
// pixels, its wrapper's row gap added, at `zoom`. Gives how many reported.
const observed = new WeakMap();
function frame(view, cx, heightOf, zoom = 1) {
  const tree = view.render();
  const width = measuring(tree).length ? measureWidth(tree) : 0;
  const last = observed.get(view) ?? new Map();
  const next = new Map();
  let reported = 0;
  for (const el of measuring(tree)) {
    const id = el.with.id[0];
    const height = heightOf(el);
    if (typeof height !== "number") {
      if (last.has(id)) next.set(id, last.get(id));
      continue;
    }
    const size = { width: width * zoom, height: (height + chat.ROW_GAP) * zoom };
    next.set(id, size);
    if (last.get(id)?.width === size.width && last.get(id)?.height === size.height) continue;
    resized(el, size, cx);
    reported++;
  }
  observed.set(view, next);
  return reported;
}
function measureAll(view, cx, heightOf, zoom = 1) {
  for (let i = 0; i < 100; i++) {
    if (!measuring(view.render()).length) return;
    if (!frame(view, cx, heightOf, zoom)) assert.fail("rows still being measured, and none reports again");
  }
  assert.fail("rows still being measured");
}

test("a handler registered from a row of a virtual list throws herdr's words, as herdr refuses it there; outside the rows it is taken", () => {
  const host = fakeHost();
  for (const method of ["on_size_change", "on_click", "on_hover", "on_mouse_down", "on_action"]) {
    const list = host.v_virtual_list("rows", 1, [10], () => "r", () => [element("div")[method](() => {})]);
    assert.throws(() => list.render({ start: 0, end: 1 }), { name: "TypeError", message: rowHandlerRefused(method) }, method);
  }
  assert.doesNotThrow(() => element("div").on_size_change(() => {}));
});

test("the mod and the tests run with only the global names herdr gives a mod", () => {
  assert.deepEqual(Object.getOwnPropertyNames(globalThis).filter((n) => !HERDR_GLOBALS.has(n) && n !== "__chatHost"), []);
});

test("the chat asks the helper process its terminal's label names for the conversation with fetch, its token in a header and not in the address", async () => {
  const { host } = await openChat();
  assert.match(ADDRESS, SAVED_CONVERSATION.addressShape);
  assert.deepEqual(host.calls.map((c) => [c.url, c.options]), [[`http://127.0.0.1:43123${PATH}`, { headers: { [TOKEN_HEADER]: "0123456789abcdef0123456789abcdef" } }]]);
});

test("the recorded sequence's conversation draws as bubbles for the person's messages and commands, and Markdown for the answers and the commands' output, lists, tables and a shell command's output as a code block included", async () => {
  const { view } = await loadedChat();
  const rows = drawnRows(listOf(view.render()));
  const { rows: expected } = SAVED_CONVERSATION.conversation;
  assert.equal(rows.length, expected.length);
  rows.forEach((row, i) => {
    const want = expected[i];
    if (want.kind === "user") {
      const bubble = find(row, (e) => e.with.bg && e.with.rounded);
      assert.ok(find(row, (e) => e.calls.some(([p]) => p === "justify_start")), "a bubble stands at the left, as by default");
      assert.equal(textOf(bubble), want.text);
      assert.equal(find(row, (e) => e.kind === "textview"), null);
    } else {
      const text = find(row, (e) => e.kind === "textview");
      assert.equal(text.source, want.text);
      assert.equal(find(row, (e) => e.with.bg), null);
    }
  });
  assert.match(expected[1].text, /\n- `src\/time\.js` rechnet falsch um/);
  assert.match(expected[2].text, /\n\|---\|---\|---\|/);
  assert.deepEqual(expected.filter((r) => r.kind === "output").map((r) => r.id), ["k3", "k5", "b2"]);
  assert.match(expected.find((r) => r.id === "b1").text, /^! npm test/);
  assert.match(expected.find((r) => r.id === "b2").text, /^```\n[\s\S]+\n```$/);
});

test("text in an answer and in a command's output can be selected", async () => {
  const { view } = await loadedChat();
  const answers = drawnRows(listOf(view.render())).flatMap((row) => findAll(row, (e) => e.kind === "textview"));
  assert.equal(answers.length, SAVED_CONVERSATION.conversation.rows.filter((r) => r.kind !== "user").length);
  for (const text of answers) assert.deepEqual(text.with.selectable, [true]);
});

test("an answer's images, inline Markdown or raw <img>, are drawn as links and never loaded", async () => {
  const { view, host } = await openChat();
  const text = 'Sieh ![Diagramm](https://example.com/plan.png) und <img src="https://example.com/foto.png" alt="Foto">.';
  await host.answer(ok(JSON.stringify({ rows: [{ id: "a1", kind: "answer", text }] })));
  const tree = view.render();
  const drawn = [...drawnRows(listOf(tree)), byId(tree, "campfire-measure")].flatMap((el) => findAll(el, (e) => e.kind === "textview"));
  assert.equal(drawn.length, 2);
  for (const t of drawn) assert.equal(t.source, "Sieh [Bild: Diagramm](<https://example.com/plan.png>) und [Bild: Foto](<https://example.com/foto.png>).");
});

test("the list opens at its newest row, and stays hidden until the rows near its end are measured", async () => {
  const { view, cx, host } = await loadedChat();
  const before = host.scrolledToBottom;
  const list = byId(view.render(), "campfire-list");
  assert.ok(list.with.invisible, "hidden while measuring");
  assert.deepEqual(measuring(view.render()).map((e) => e.with.id[0].split(":")[0]), SAVED_CONVERSATION.conversation.rows.map((r) => `measure-${r.id}`));
  measureAll(view, cx, () => 60);
  const shown = view.render();
  assert.equal(byId(shown, "campfire-list").with.invisible, undefined, "shown once measured");
  assert.ok(host.scrolledToBottom > before, "kept at its newest row while measured");
  assert.equal(listOf(shown).with.track_scroll[0], view.scroll);
});

test("of a long conversation the rows near its end are measured first, and the list shows once they are", async () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, kind: i % 2 ? "answer" : "user", text: `Zeile ${i}` }));
  const { view, cx, host } = await openChat();
  await host.answer(ok(JSON.stringify({ rows })));
  const first = measuring(view.render());
  assert.deepEqual(first.map((e) => e.with.id[0].split(":")[0]), rows.slice(-12).map((r) => `measure-${r.id}`));
  const oldest = rowIdOf(first[0]);
  const newest = (el) => (rowIdOf(el) === oldest ? null : 30);
  frame(view, cx, newest);
  frame(view, cx, newest);
  assert.ok(byId(view.render(), "campfire-list").with.invisible, "hidden while one of the newest rows is not measured");
  frame(view, cx, () => 30);
  assert.equal(frame(view, cx, (el) => (rowIdOf(el) === oldest ? 30 : null)), 1);
  const next = view.render();
  assert.equal(byId(next, "campfire-list").with.invisible, undefined);
  assert.deepEqual(measuring(next).map((e) => e.with.id[0].split(":")[0]), rows.slice(-24, -12).map((r) => `measure-${r.id}`));
});

const HEIGHTS = { u1: 38, a2: 96, a4: 140, c1: 38, u2: 38, a5: 44, k1: 38, k3: 180, k4: 38, k5: 22, b1: 38, b2: 110 };
const heightOf = (el) => HEIGHTS[rowIdOf(el)];
const placedAsMeasured = () => SAVED_CONVERSATION.conversation.rows.map((r) => HEIGHTS[r.id] + 12);

test("a row's measured height follows the zoom, so the list places its rows the same at every zoom: no overlap, no gap", async () => {
  const placed = [];
  for (const zoom of [1, 1.5, 2]) {
    const { view, cx, host } = await loadedChat();
    host.zoom = zoom;
    resized(view.render(), { width: 500 * zoom, height: 800 * zoom }, cx);
    assert.equal(measureWidth(view.render()), 500, `measured at the list's width at zoom ${zoom}`);
    measureAll(view, cx, heightOf, zoom);
    placed.push(listOf(view.render()).sizes);
  }
  for (const sizes of placed) assert.deepEqual(sizes, placedAsMeasured());
});

test("a zoom change on an open chat measures its rows anew, and places them as before", async () => {
  const { view, cx, host } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, heightOf);
  assert.deepEqual(listOf(view.render()).sizes, placedAsMeasured());
  host.zoom = 2;
  resized(view.render(), { width: 500, height: 800 }, cx);
  const again = view.render();
  assert.equal(measuring(again).length, SAVED_CONVERSATION.conversation.rows.length);
  assert.equal(measureWidth(again), 250);
  measureAll(view, cx, heightOf, 2);
  assert.deepEqual(listOf(view.render()).sizes, placedAsMeasured());
});

test("a width change after the list first showed keeps it shown, its rows at their last heights while they are measured anew", async () => {
  const { view, cx } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, heightOf);
  resized(view.render(), { width: 700, height: 800 }, cx);
  const tree = view.render();
  assert.equal(measuring(tree).length, SAVED_CONVERSATION.conversation.rows.length, "measured anew");
  assert.equal(byId(tree, "campfire-list").with.invisible, undefined);
  assert.deepEqual(listOf(tree).sizes, placedAsMeasured());
});

test("a row is measured in the shape it is drawn in: the drawn row's wrappers, at the list's width", async () => {
  const { view, cx } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  const tree = view.render();
  const shape = (el) => (typeof el === "string" ? el : { kind: el.kind, calls: el.calls.filter(([p]) => p !== "id"), kids: el.kids.map(shape) });
  const drawn = drawnRows(listOf(tree));
  const { rows } = SAVED_CONVERSATION.conversation;
  assert.equal(measuring(tree).length, rows.length);
  rows.forEach((row, i) => {
    const measured = find(byId(tree, "campfire-measure"), (e) => e.with.w && e.with.id?.[0]?.startsWith("measure-") && rowIdOf(e) === row.id);
    assert.deepEqual(measured.with.w, [500], row.id);
    assert.deepEqual(shape(measured.kids[0]), shape(drawn[i]), row.id);
  });
});

test("a row stays measured until two reports in a row agree, and is placed at the height they agree on", async () => {
  const { view, cx } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  const seen = new Set();
  const firstTaller = (el) => (seen.has(rowIdOf(el)) ? heightOf(el) : (seen.add(rowIdOf(el)), heightOf(el) + 50));
  frame(view, cx, firstTaller);
  const { rows } = SAVED_CONVERSATION.conversation;
  assert.deepEqual(measuring(view.render()).map(rowIdOf), rows.map((r) => r.id), "still measured after a first report");
  measureAll(view, cx, firstTaller);
  assert.deepEqual(listOf(view.render()).sizes, placedAsMeasured());
});

test("a report from a row measured at the column's former width does not count toward its height at the new one", async () => {
  const { view, cx } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  const [former] = measuring(view.render());
  resized(view.render(), { width: 700, height: 800 }, cx);
  const [current] = measuring(view.render());
  resized(former, { width: 500, height: 50 }, cx);
  resized(current, { width: 700, height: 50 }, cx);
  assert.equal(measuring(view.render())[0].with.id[0].split(":")[0], current.with.id[0].split(":")[0], "still measured");
  assert.equal(listOf(view.render()).sizes[0], chat.ESTIMATED_HEIGHT + chat.ROW_GAP);
});

test("a row of Markdown over 4 KiB, which herdr parses after its first layout, stays measured once placed, and a later report replaces its height", async () => {
  const { view, cx, host } = await openChat();
  const rows = [{ id: "kept", kind: "answer", text: "x".repeat(4096) }, { id: "late", kind: "answer", text: "ü".repeat(2049) }];
  await host.answer(ok(JSON.stringify({ rows })));
  const frames = {};
  const unparsedThenSettled = (el) => {
    const id = rowIdOf(el);
    frames[id] = (frames[id] ?? 0) + 1;
    return id === "late" && frames[id] > 3 ? 400 : 100;
  };
  for (let i = 0; i < 6; i++) frame(view, cx, unparsedThenSettled);
  const tree = view.render();
  assert.equal(byId(tree, "campfire-list").with.invisible, undefined);
  assert.deepEqual(listOf(tree).sizes, [100 + chat.ROW_GAP, 400 + chat.ROW_GAP]);
  assert.deepEqual(measuring(tree).map(rowIdOf), ["late"], "4096 bytes parse at once; 4098 do not");
});

test(`a row whose reports keep alternating is placed at its last one after ${chat.MEASURE_REPORTS} reports, so the list does not stay hidden`, async () => {
  const { view, cx } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  const reports = {};
  const alternating = (el) => {
    const id = rowIdOf(el);
    reports[id] = (reports[id] ?? 0) + 1;
    return id === "a2" ? [96, 120][reports[id] % 2] : heightOf(el);
  };
  measureAll(view, cx, alternating);
  const tree = view.render();
  assert.equal(byId(tree, "campfire-list").with.invisible, undefined);
  assert.equal(listOf(tree).sizes[1], [96, 120][chat.MEASURE_REPORTS % 2] + chat.ROW_GAP);
});

test("a new conversation in the terminal, its rows' ids and texts as before, is measured afresh", async () => {
  const { view, cx, host } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, heightOf);
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  await host.answer(ok(JSON.stringify(SAVED_CONVERSATION.conversation)));
  const tree = view.render();
  const { rows } = SAVED_CONVERSATION.conversation;
  assert.deepEqual(measuring(tree).map(rowIdOf), rows.map((r) => r.id));
  assert.deepEqual(listOf(tree).sizes, rows.map(() => chat.ESTIMATED_HEIGHT + chat.ROW_GAP), "no height kept from before");
  assert.ok(byId(tree, "campfire-list").with.invisible);
  measureAll(view, cx, (el) => heightOf(el) + 4);
  assert.deepEqual(listOf(view.render()).sizes, placedAsMeasured().map((h) => h + 4));
});

test("a later conversation, from a new helper process of the terminal, stays hidden until its newest rows are measured", async () => {
  const { view, cx, host } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, heightOf);
  assert.equal(byId(view.render(), "campfire-list").with.invisible, undefined);
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  await host.answer(ok(JSON.stringify({ rows: [{ id: "n1", kind: "answer", text: "Ein neues Gespräch." }] })));
  assert.ok(byId(view.render(), "campfire-list").with.invisible, "hidden while its newest row is not measured");
  measureAll(view, cx, () => 40);
  assert.equal(byId(view.render(), "campfire-list").with.invisible, undefined);
});

test("scrolled up, the list stays where it is as rows are measured; back at its end, it follows them again", async () => {
  const { view, cx, host } = await loadedChat();
  Object.assign(host.scroll, { y: 1500, viewport: 500, content: 2000 });
  await cx.tick();
  host.scroll.y = 1000;
  await cx.tick();
  const before = host.scrolledToBottom;
  measureAll(view, cx, heightOf);
  assert.equal(host.scrolledToBottom, before, "left where it was");
  host.scroll.y = 1500;
  await cx.tick();
  resized(view.render(), { width: 700, height: 800 }, cx);
  measureAll(view, cx, heightOf);
  assert.ok(host.scrolledToBottom > before, "follows again at its end");
});

test("without a terminal in its props the chat belongs to none, whatever terminal has the keyboard", async () => {
  const { view, cx, host } = await openChat({ props: {}, focus: { terminal: SAVED_CONVERSATION.terminal } });
  host.terminalList[1].labels[LABEL] = OTHER;
  await cx.tick();
  assert.equal(textOf(byId(view.render(), "campfire-notice")), chat.NOTICES.noTerminal);
  assert.deepEqual(host.calls, []);
  assert.deepEqual(host.docCalls, []);
});

test("the chat says when it has no terminal, when its terminal has no helper process, while it loads, when the helper cannot be reached or does not answer in time, and when the conversation is empty", async () => {
  const said = (view) => textOf(byId(view.render(), "campfire-notice"));
  const lone = await openChat({ props: {}, focus: { terminal: null } });
  assert.equal(said(lone.view), chat.NOTICES.noTerminal);
  assert.deepEqual(lone.host.calls, []);
  const { view, cx, host } = await openChat({ labels: {} });
  assert.equal(said(view), "Dieses Terminal hat keinen Helper-Prozess von campfire-claude.");
  assert.deepEqual(host.calls, []);
  host.terminalList[0].labels[LABEL] = ADDRESS;
  await cx.tick();
  assert.equal(said(view), chat.NOTICES.loading);
  await host.answer(new Error("error sending request for url (http://127.0.0.1:43123/conversation): Connection refused (os error 111)"));
  assert.equal(said(view), chat.NOTICES.failed("error sending request for url (http://127.0.0.1:43123/conversation): Connection refused (os error 111)"));
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  await host.answer({ status: 502, body: "" });
  assert.equal(said(view), chat.NOTICES.failed("der Helper-Prozess antwortete mit 502"));
  host.terminalList[0].labels[LABEL] = ADDRESS;
  await cx.tick();
  assert.deepEqual(cx.sleeping.map((s) => s.ms), [15000, 15000, 15000]);
  await cx.wake();
  assert.equal(said(view), chat.NOTICES.failed("keine Antwort nach 15 s"));
  await host.answer(ok(JSON.stringify(SAVED_CONVERSATION.conversation)));
  assert.equal(said(view), chat.NOTICES.failed("keine Antwort nach 15 s"), "an answer after the time is dropped");
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  await host.answer(ok('{"rows":[]}'));
  assert.equal(said(view), chat.NOTICES.empty);
  delete host.terminalList[0].labels[LABEL];
  await cx.tick();
  assert.equal(said(view), chat.NOTICES.noHelper);
});

test("the chat takes a label only as a helper process's address, on 127.0.0.1 with a token, and no terminal of another machine yet: else its terminal has no helper process", async () => {
  const token = ADDRESS.split("#")[1];
  const refused = [
    "file:///etc/passwd", `https://127.0.0.1:43123#${token}`, `http://localhost:43123#${token}`, `http://127.0.0.1.example.com:43123#${token}`,
    `http://127.0.0.1:43123/other#${token}`, `http://127.0.0.1:43123#${token.toUpperCase()}`, `http://127.0.0.1:43123#${token.slice(1)}`,
    `http://127.0.0.1:123456#${token}`, `http://127.0.0.1:43123/${token}`, "http://127.0.0.1:43123", `${ADDRESS}\n`, `${ADDRESS} other`,
  ];
  for (const label of refused) {
    const { view, host } = await openChat({ labels: { [LABEL]: label } });
    assert.equal(textOf(byId(view.render(), "campfire-notice")), chat.NOTICES.noHelper, label);
    assert.deepEqual(host.calls, [], label);
  }
  const remote = `laptop/${SAVED_CONVERSATION.terminal}`;
  const { view, host } = await openChat({ props: { terminal: remote }, terminal: remote });
  assert.equal(textOf(byId(view.render(), "campfire-notice")), chat.NOTICES.noHelper);
  assert.deepEqual(host.calls, []);
});

test("where the helper process answers with an error, the chat gives its words as the reason", async () => {
  const { view, host } = await openChat();
  await host.answer({ status: 500, body: '{"error":"EISDIR: illegal operation on a directory, read"}' });
  assert.equal(textOf(byId(view.render(), "campfire-notice")), chat.NOTICES.failed("EISDIR: illegal operation on a directory, read"));
});

test("a new helper process of the terminal is read anew; an answer for one that is gone is dropped", async () => {
  const { view, cx, host } = await openChat();
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  assert.deepEqual(host.calls.map(asked), [askOf(ADDRESS), askOf(OTHER)]);
  await host.answer(ok(JSON.stringify(SAVED_CONVERSATION.conversation)));
  assert.equal(textOf(byId(view.render(), "campfire-notice")), chat.NOTICES.loading);
  await host.answer(ok(JSON.stringify({ rows: [{ id: "x", kind: "answer", text: "Neu." }] })));
  assert.deepEqual(drawnRows(listOf(view.render())).map((row) => find(row, (e) => e.kind === "textview").source), ["Neu."]);
});

test("the chat says when it could not read some of the rows it received, below those it could, or in their place", async () => {
  const { view, cx, host } = await openChat();
  assert.equal(byId(view.render(), "campfire-dropped"), null);
  const rows = [{ id: "x", kind: "answer", text: "Neu." }, { id: 3, kind: "answer", text: "kaputt" }, { id: "y", kind: "tool", text: "?" }, null];
  await host.answer(ok(JSON.stringify({ rows })));
  const tree = view.render();
  assert.deepEqual(drawnRows(listOf(tree)).map((row) => find(row, (e) => e.kind === "textview").source), ["Neu."]);
  assert.equal(textOf(byId(tree, "campfire-dropped")), "3 Zeilen des Gesprächs waren nicht lesbar und fehlen.");
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  await host.answer(ok(JSON.stringify({ rows: [{ id: 4, kind: "user", text: "kaputt" }] })));
  const alone = view.render();
  assert.equal(textOf(byId(alone, "campfire-notice")), "1 Zeile des Gesprächs war nicht lesbar und fehlt.");
  assert.equal(byId(alone, "campfire-dropped"), null);
  host.terminalList[0].labels[LABEL] = ADDRESS;
  await cx.tick();
  await host.answer(ok(JSON.stringify(SAVED_CONVERSATION.conversation)));
  assert.equal(byId(view.render(), "campfire-dropped"), null);
});

const HUE_SLOTS = { blue: "ansi4", violet: "ansi5", teal: "ansi6", green: "ansi2", yellow: "ansi3" };
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const laidOver = (top, alpha, ground) => {
  const a = parseInt(alpha, 16) / 255;
  return `#${rgbOf(top).map((c, i) => Math.round(c * a + rgbOf(ground)[i] * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
};
// The colors the chat may draw in: herdr's names, the picked answer's accent, copper's colors or the theme's own hues and their tints.
const themeColors = (colors, copper) => new Set([
  ...["surface", "raised", "foreground", "muted", "dim", "border", "working", "blocked", "accent", "canvas", "input", "selected"].map((n) => colors[n]),
  `${colors.accent.slice(0, 7)}80`,
  ...(copper
    ? [...chat.BUBBLE_TONES.flatMap((tone) => [`copper-${tone}`, `copper-${tone}-4`]), "copper-orange-text", "copper-red-text", "copper-neutral-4"].map((n) => colors[n])
    : chat.BUBBLE_TONES.flatMap((tone) => [colors[HUE_SLOTS[tone]], laidOver(colors[HUE_SLOTS[tone]], "2e", colors.surface)])),
]);

test("each draw takes its colors from the theme it draws in: copper-dark, catppuccin-mocha, copper-light", async () => {
  const { view, cx, host } = await loadedChat();
  measureAll(view, cx, () => 40);
  for (const colors of [copperTheme("dark"), catppuccinTheme(), copperTheme("light")]) for (const n of ["dim", "border", "working", "blocked", "accent", "canvas", "input", "selected"]) assert.match(colors[n], /^#/, n);
  host.settingsText = '{"thinking":"shown","x":';
  await cx.tick();
  await host.answer(ok(JSON.stringify({ ...LIVE_ANSWER.served.writing, version: 1 })));
  assert.ok(drawnRows(listOf(view.render())).some((row) => find(row, (e) => e.kind === "image")), "the working line is drawn");
  for (const [name, colors] of [["copper-dark", copperTheme("dark")], ["catppuccin-mocha", catppuccinTheme()], ["copper-light", copperTheme("light")]]) {
    host.colors = colors;
    const tree = view.render();
    const drawn = [tree, ...drawnRows(listOf(tree))].flatMap((el) => findAll(el, () => true));
    const used = drawn.flatMap((e) => [...["bg", "text_color", "border_color"].filter((p) => e.with[p]).map((p) => e.with[p][0]), ...(e.kind === "path" ? [e.paint] : [])]);
    assert.ok(used.length > 0);
    const named = themeColors(colors, name.startsWith("copper"));
    assert.deepEqual(used.filter((c) => !named.has(c)), [], name);
    assert.ok(used.every((c) => /^#[0-9a-f]{6,8}$/.test(c)), name);
  }
});

// A chat of LIVE_ANSWER's session, loaded as the helper first serves it.
async function liveChat(options = {}, first = LIVE_ANSWER.served.thinking) {
  const opened = await openChat(options);
  await opened.host.answer(ok(JSON.stringify(first)));
  return opened;
}
// The chat asking again, as it does LIVE_MS after a busy answer (`soon`) or at the next watch, and the helper's answer.
async function polled({ cx, host }, body, soon = true) {
  if (soon) await cx.fire();
  else await cx.tick();
  await host.answer(ok(JSON.stringify(body)));
}
// What each item of the list shows: a bubble's text, a thinking's line and text, an answer's Markdown, the working line's image and words.
function shown(view) {
  return drawnRows(listOf(view.render())).map((row) => {
    const image = find(row, (e) => e.kind === "image");
    const views = findAll(row, (e) => e.kind === "textview").map((v) => v.source);
    return [image ? `[${image.path}]` : "", textOf(row), ...views].filter(Boolean).join(" | ");
  });
}
const LIVE_ROWS = LIVE_ANSWER.served.writing.live.rows;
const ANSWERED = LIVE_ROWS.at(-1).text;
const SAVED_SHOWN = LIVE_ANSWER.served.thinking.rows.map((r) => (r.kind === "user" ? r.text : r.text));
const writing = (text) => ({ version: 1, live: { ...LIVE_ANSWER.served.writing.live, rows: [...LIVE_ROWS.slice(0, -1), { ...LIVE_ROWS.at(-1), text }] } });

test("text that arrives in pieces appears piece by piece, and ends as the row the saved conversation holds, at the height it was measured at", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, () => 40);
  await polled(live, writing("Ja: "));
  assert.deepEqual(shown(view).slice(-2), ["Ja: ", "[mods/campfire/fire.gif] | Arbeitet"]);
  await polled(live, writing(ANSWERED.slice(0, 20)));
  assert.equal(shown(view).at(-2), ANSWERED.slice(0, 20));
  await polled(live, writing(ANSWERED));
  assert.equal(shown(view).at(-2), ANSWERED);
  measureAll(view, cx, (el) => (rowIdOf(el) === "answer-1" ? 66 : 40));
  assert.deepEqual(host.calls.slice(1).map((c) => c.url), Array(3).fill(`http://127.0.0.1:43123${PATH}?version=1`), "asked with its version, so the rows are left out");
  await polled(live, LIVE_ANSWER.served.written);
  const { rows } = LIVE_ANSWER.served.written;
  const tree = view.render();
  assert.deepEqual(drawnRows(listOf(tree)).length, rows.length, "the live row is gone, the working line too");
  assert.equal(shown(view).at(-1), ANSWERED);
  assert.equal(listOf(tree).getKey(rows.length - 1), "a9");
  assert.equal(listOf(tree).sizes.at(-1), 66 + chat.ROW_GAP);
  assert.deepEqual(measuring(tree).map(rowIdOf), [], "the saved row takes the live row's height");
});

test("the list stays at its end while text arrives, stops following once it is scrolled up, before the next piece too, and follows again back at its end", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  measureAll(view, cx, () => 40);
  Object.assign(host.scroll, { viewport: 500, content: 2000 });
  let before = host.scrolledToBottom;
  await polled(live, writing("Ja: "));
  assert.ok(host.scrolledToBottom > before, "kept at its end as a piece arrives");
  assert.equal(host.scroll.y, 1500);
  before = host.scrolledToBottom;
  await polled(live, writing("Ja: "));
  assert.equal(host.scrolledToBottom, before, "an answer that changes nothing leaves the list alone");
  host.scroll.y = 1000;
  await polled(live, writing(ANSWERED.slice(0, 20)));
  measureAll(view, cx, () => 60);
  await polled(live, writing(ANSWERED));
  assert.equal(host.scrolledToBottom, before, "left where it was scrolled to");
  assert.equal(host.scroll.y, 1000);
  host.scroll.y = 1500;
  await polled(live, LIVE_ANSWER.served.written);
  assert.ok(host.scrolledToBottom > before, "follows again at its end");
});

test("at its end, the list keeps following when what it holds gets shorter, as when the working line goes", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  measureAll(view, cx, () => 40);
  Object.assign(host.scroll, { viewport: 500, content: 2000 });
  await polled(live, writing("Ja: "));
  assert.equal(host.scroll.y, 1500);
  Object.assign(host.scroll, { y: 1464, content: 1964 });
  const before = host.scrolledToBottom;
  await polled(live, writing(ANSWERED));
  assert.ok(host.scrolledToBottom > before);
});

test("when an answer ends, the list stays at its end, also where the saved answer is taller than the list", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, () => 40);
  Object.assign(host.scroll, { drawn: true, viewport: 200 });
  await polled(live, writing(ANSWERED));
  measureAll(view, cx, (el) => (rowIdOf(el) === "answer-1" ? 600 : 40));
  const atEnd = () => {
    view.render();
    return host.scroll.y === host.scroll.content - host.scroll.viewport;
  };
  assert.ok(atEnd(), "at its end while the answer is written");
  await polled(live, LIVE_ANSWER.served.written);
  assert.ok(atEnd(), "at the end of the saved answer, not at its start");
  const list = find(view.render(), (e) => e.kind === "vlist");
  assert.equal(list.getKey(list.count - 1), chat.END_ID);
  const end = list.render({ start: list.count - 1, end: list.count });
  assert.deepEqual([end.length, end[0].kids], [1, []], "the end draws as nothing");
});

test("a growing answer shows its new text together with the height measured for it, and until then the text it had", async () => {
  const live = await liveChat();
  const { view, cx } = live;
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, () => 40);
  await polled(live, writing("Ja: "));
  await cx.fire();
  measureAll(view, cx, () => 40);
  const answer = () => [shown(view).at(-2), listOf(view.render()).sizes.at(-2)];
  assert.deepEqual(answer(), ["Ja: ", 40 + chat.ROW_GAP]);
  await polled(live, writing(ANSWERED));
  assert.deepEqual(answer(), ["Ja: ", 40 + chat.ROW_GAP], "the new text waits for its height");
  assert.equal(frame(view, cx, (el) => (rowIdOf(el) === "answer-1" ? 66 : 40)), 1, "measured meanwhile");
  assert.deepEqual(answer(), ["Ja: ", 40 + chat.ROW_GAP], "and goes on waiting while its first report is not yet its height");
  measureAll(view, cx, (el) => (rowIdOf(el) === "answer-1" ? 66 : 40));
  assert.deepEqual(answer(), [ANSWERED, 66 + chat.ROW_GAP]);
});

test("a saved answer that takes the place of a live one still being measured shows the live text last measured, at its height, until it is measured", async () => {
  const live = await liveChat();
  const { view, cx } = live;
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, () => 40);
  await polled(live, writing("Ja: "));
  measureAll(view, cx, () => 40);
  await polled(live, writing(ANSWERED));
  await polled(live, LIVE_ANSWER.served.written);
  const answer = () => [shown(view).at(-1), listOf(view.render()).sizes.at(-1)];
  assert.deepEqual(answer(), ["Ja: ", 40 + chat.ROW_GAP]);
  assert.equal(listOf(view.render()).getKey(LIVE_ANSWER.served.written.rows.length - 1), "a9");
  measureAll(view, cx, (el) => (rowIdOf(el) === "a9" ? 66 : 40));
  assert.deepEqual(answer(), [ANSWERED, 66 + chat.ROW_GAP]);
});

test('a thinking streams open, then after its delay folds to one line with its duration, by default and with "folds"; a click opens it, another folds it again', async () => {
  for (const settingsText of [null, '{"thinking":"folds"}']) {
    const live = await liveChat({ settingsText });
    const { view, cx } = live;
    assert.deepEqual(shown(view).at(-2), "Denkt … | Ich lese erst die Funktion.");
    await polled(live, LIVE_ANSWER.served.writing);
    await cx.fire();
    assert.deepEqual(shown(view).slice(-4, -1), ["▸Gedacht3 s", "▸Gedacht9 s", ANSWERED]);
    const list = listOf(view.render());
    cx.call((own) => list.with.on_item_click[0]("thinking-1", own));
    assert.deepEqual(shown(view).slice(-4, -2), ["▾Gedacht3 s | Ich lese erst die Funktion.", "▸Gedacht9 s"]);
    cx.call((own) => list.with.on_item_click[0]("thinking-1", own));
    cx.call((own) => list.with.on_item_click[0]("a1", own));
    assert.deepEqual(shown(view).slice(-4, -2), ["▸Gedacht3 s", "▸Gedacht9 s"]);
    await polled(live, LIVE_ANSWER.served.written);
    assert.deepEqual(shown(view).slice(-3), ["▸Gedacht3 s", "▸Gedacht9 s", ANSWERED], "kept before the saved answer");
  }
});

test('a thinking without text, as Claude Code sends it without showThinkingSummaries, or with blanks alone, shows as one line: "Denkt …" while it lasts, then its duration with no arrow, by default and with "shown"; a click opens nothing', async () => {
  const drawnOf = (view, id) => {
    const list = listOf(view.render());
    return drawnRows(list)[[...Array(list.count).keys()].find((i) => list.getKey(i) === id)];
  };
  const bodies = (view, id) => findAll(drawnOf(view, id), (e) => e.kind === "textview").length;
  const blanked = (text, rows) => rows.map((r) => (r.kind === "thinking" ? { ...r, text } : r));
  const served = (text, body) => ({ ...body, rows: blanked(text, body.rows), live: { ...body.live, rows: blanked(text, body.live.rows) } });
  for (const [settingsText, text] of [[null, ""], ['{"thinking":"shown"}', ""], [null, " \n"], ['{"thinking":"shown"}', " \n"]]) {
    const live = await liveChat({ settingsText }, served(text, TEXTLESS_THINKING.served.thinking));
    const { view, cx } = live;
    assert.deepEqual([textOf(drawnOf(view, "thinking-1")), bodies(view, "thinking-1")], ["Denkt …", 0]);
    await polled(live, served(text, TEXTLESS_THINKING.served.writing));
    assert.deepEqual(shown(view).slice(-4, -1), ["Gedacht3 s", "Gedacht9 s", ANSWERED]);
    assert.deepEqual([bodies(view, "thinking-1"), bodies(view, "thinking-2")], [0, 0]);
    measureAll(view, cx, () => 40);
    cx.call((own) => listOf(view.render()).with.on_item_click[0]("thinking-1", own));
    assert.deepEqual([textOf(drawnOf(view, "thinking-1")), bodies(view, "thinking-1")], ["Gedacht3 s", 0]);
    assert.deepEqual(measuring(view.render()).map(rowIdOf), [], "nothing measured anew");
    await polled(live, served(text, TEXTLESS_THINKING.served.written));
    assert.deepEqual(shown(view).slice(-3), ["Gedacht3 s", "Gedacht9 s", ANSWERED]);
  }
});

test('with "shown" a thinking stays open once it has ended; with "hidden" none shows, while it lasts or after', async () => {
  const open = await liveChat({ settingsText: '{"thinking":"shown"}' });
  await polled(open, LIVE_ANSWER.served.written);
  assert.deepEqual(shown(open.view).slice(-3), ["▾Gedacht3 s | Ich lese erst die Funktion.", "▾Gedacht9 s | Minuten fehlen noch.", ANSWERED]);
  const hidden = await liveChat({ settingsText: '{"thinking":"hidden"}' });
  assert.deepEqual(shown(hidden.view), [...SAVED_SHOWN, "[mods/campfire/fire.gif] | Arbeitet"]);
  await polled(hidden, LIVE_ANSWER.served.writing);
  assert.deepEqual(shown(hidden.view).slice(-2), [ANSWERED, "[mods/campfire/fire.gif] | Arbeitet"]);
  await polled(hidden, LIVE_ANSWER.served.written);
  assert.deepEqual(shown(hidden.view), [...SAVED_SHOWN, ANSWERED]);
});

test('with "folds" a thinking that ends stays open for three seconds by default or the seconds "thinkingFoldSeconds" gives, then folds; one already ended when the chat loads is folded', async () => {
  for (const [settingsText, ms] of [[null, 3000], ['{"thinkingFoldSeconds":5}', 5000], ['{"thinking":"folds","thinkingFoldSeconds":1.5}', 1500], ['{"thinkingFoldSeconds":60}', 60000]]) {
    const live = await liveChat({ settingsText });
    const { view, cx } = live;
    await polled(live, LIVE_ANSWER.served.writing);
    assert.deepEqual(shown(view).slice(-4, -1), ["▾Gedacht3 s | Ich lese erst die Funktion.", "▾Gedacht9 s | Minuten fehlen noch.", ANSWERED], String(settingsText));
    assert.deepEqual(cx.later.map((fn) => fn.ms).filter((n) => n > chat.LIVE_MS), [ms], String(settingsText));
    const redraws = cx.notified;
    await runTimer(cx, cx.later.find((fn) => fn.ms === ms));
    assert.ok(cx.notified > redraws, `the fold asks for a redraw, ${settingsText}`);
    assert.deepEqual(shown(view).slice(-4, -1), ["▸Gedacht3 s", "▸Gedacht9 s", ANSWERED], String(settingsText));
  }
  const loaded = await liveChat({}, LIVE_ANSWER.served.written);
  await polled(loaded, LIVE_ANSWER.served.written, false);
  assert.deepEqual(shown(loaded.view).slice(-3), ["▸Gedacht3 s", "▸Gedacht9 s", ANSWERED], "ended before the chat loaded");
  const atOnce = await liveChat({ settingsText: '{"thinkingFoldSeconds":0}' });
  await polled(atOnce, LIVE_ANSWER.served.writing);
  assert.deepEqual(shown(atOnce.view).slice(-4, -1), ["▸Gedacht3 s", "▸Gedacht9 s", ANSWERED], "0 folds it at once");
});

// Runs one of the timers waiting in `cx.later`, as herdr does when it comes due before the others.
async function runTimer(cx, fn) {
  cx.later = cx.later.filter((f) => f !== fn);
  fn(cx);
  await settle();
}

test("two thinkings that end in different polls each stay open for their own delay", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  const [first, second] = LIVE_ROWS;
  const firstEnded = { ...LIVE_ANSWER.served.thinking, live: { ...LIVE_ANSWER.served.thinking.live, rows: [first, { id: second.id, kind: "thinking", text: second.text }] } };
  await polled(live, firstEnded);
  const firstFold = cx.later.find((fn) => fn.ms === 3000);
  await runTimer(cx, cx.later.find((fn) => fn.ms === chat.LIVE_MS));
  await host.answer(ok(JSON.stringify(LIVE_ANSWER.served.writing)));
  assert.equal(cx.later.filter((fn) => fn.ms === 3000).length, 2);
  await runTimer(cx, firstFold);
  assert.deepEqual(shown(view).slice(-4, -1), ["▸Gedacht3 s", "▾Gedacht9 s | Minuten fehlen noch.", ANSWERED]);
  await runTimer(cx, cx.later.find((fn) => fn.ms === 3000));
  assert.deepEqual(shown(view).slice(-4, -1), ["▸Gedacht3 s", "▸Gedacht9 s", ANSWERED]);
});

test("a click on a thinking while it stays open folds it at once, and it stays as the click left it", async () => {
  const live = await liveChat();
  const { view, cx } = live;
  const click = (id) => cx.call((own) => listOf(view.render()).with.on_item_click[0](id, own));
  await polled(live, LIVE_ANSWER.served.writing);
  click("thinking-1");
  assert.deepEqual(shown(view).slice(-4, -1), ["▸Gedacht3 s", "▾Gedacht9 s | Minuten fehlen noch.", ANSWERED]);
  click("thinking-1");
  await cx.fire();
  assert.deepEqual(shown(view).slice(-4, -1), ["▾Gedacht3 s | Ich lese erst die Funktion.", "▸Gedacht9 s", ANSWERED]);
});

test('with "shown" or "hidden" a thinking that ends waits for no delay', async () => {
  for (const settingsText of ['{"thinking":"shown"}', '{"thinking":"hidden"}']) {
    const live = await liveChat({ settingsText });
    await polled(live, LIVE_ANSWER.served.writing);
    assert.deepEqual(live.cx.later.map((fn) => fn.ms).filter((n) => n > chat.LIVE_MS), [], settingsText);
  }
});

test("a change of the settings file shows at the next watch", async () => {
  const live = await liveChat();
  await polled(live, LIVE_ANSWER.served.written);
  live.host.settingsText = '{"thinking":"hidden"}';
  await live.cx.tick();
  assert.deepEqual(shown(live.view), [...SAVED_SHOWN, ANSWERED]);
});

test("the chat names a problem of its settings file in a line below the conversation, and thinking folds as by default", async () => {
  const name = "~/.config/herdr-app/campfire/settings.json";
  const cases = [
    ['{"thinking":"open"}', `„thinking“ in ${name} ist "open", nicht "shown", "folds" oder "hidden"; es gilt "folds"`],
    ['{"thinkingFoldSeconds":"3"}', `„thinkingFoldSeconds“ in ${name} ist "3", keine Zahl von 0 bis 60; es gilt 3`],
    ['{"thinkingFoldSeconds":-1}', `„thinkingFoldSeconds“ in ${name} ist -1, keine Zahl von 0 bis 60; es gilt 3`],
    ['{"thinkingFoldSeconds":60.5}', `„thinkingFoldSeconds“ in ${name} ist 60.5, keine Zahl von 0 bis 60; es gilt 3`],
    ['{"thinkingFoldSeconds":1e400}', `„thinkingFoldSeconds“ in ${name} ist Infinity, keine Zahl von 0 bis 60; es gilt 3`],
    ["{", /ist kein gültiges JSON: /],
    ["[]", `${name}: Oben muss ein Objekt stehen`],
    [new Error("permission denied\nmore"), `${name} ließ sich nicht lesen: permission denied`],
  ];
  for (const [settingsText, problem] of cases) {
    const live = await liveChat({ settingsText });
    await polled(live, LIVE_ANSWER.served.written);
    await live.cx.fire();
    const said = textOf(byId(live.view.render(), "campfire-settings"));
    if (problem instanceof RegExp) assert.match(said, problem);
    else assert.equal(said, problem);
    assert.deepEqual(shown(live.view).slice(-3, -1), ["▸Gedacht3 s", "▸Gedacht9 s"]);
  }
  for (const settingsText of [null, "{}", '{"thinking":"folds"}']) {
    const fine = await liveChat({ settingsText });
    assert.equal(byId(fine.view.render(), "campfire-settings"), null, String(settingsText));
  }
});

test("the working line with the fire stands below the newest row while the session is busy, and goes when it is idle", async () => {
  const live = await liveChat();
  const { view, host } = live;
  const list = listOf(view.render());
  assert.equal(list.getKey(list.count - 1), chat.WORKING_ID);
  assert.equal(shown(view).at(-1), "[mods/campfire/fire.gif] | Arbeitet");
  assert.equal(list.sizes.at(-1), 24 + 12);
  const gif = find(drawnRows(list).at(-1), (e) => e.kind === "image");
  assert.deepEqual([gif.with.w, gif.with.h], [[28], [24]]);
  assert.ok(statSync(join(repo, gif.path)).isFile(), "the GIF is in the mod folder");
  await polled(live, { ...LIVE_ANSWER.served.writing, live: { ...LIVE_ANSWER.served.writing.live, state: "waiting" } });
  assert.ok(!shown(view).some((s) => s.includes("fire.gif")), "not while it waits on the person");
  await polled(live, LIVE_ANSWER.served.written, false);
  assert.ok(!shown(view).some((s) => s.includes("fire.gif")));
});

test("while the session is busy the chat asks again after a short while; idle, at each watch", async () => {
  const live = await liveChat();
  const { cx, host } = live;
  const asks = () => cx.later.filter((fn) => fn.ms === chat.LIVE_MS).length;
  assert.deepEqual(asks(), 1, "asks again soon");
  await polled(live, LIVE_ANSWER.served.written);
  assert.deepEqual(asks(), 0, "idle: no sooner than the next watch");
  await cx.tick();
  assert.equal(host.calls.filter((c) => !c.done).length, 1);
});

test("when the helper process stops answering, the chat keeps the saved conversation, names why in a line below it, drops the live rows and the working line, and asks again only at the next watch; once it answers, the line goes", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  await polled(live, LIVE_ANSWER.served.writing);
  await cx.fire();
  await host.answer(new Error("connection refused"));
  const tree = view.render();
  assert.deepEqual(shown(view), SAVED_SHOWN);
  assert.equal(textOf(byId(tree, "campfire-unreachable")), chat.NOTICES.failed("connection refused"));
  assert.equal(byId(tree, "campfire-no-live"), null);
  assert.equal(cx.later.length, 0, "no sooner than the next watch");
  await cx.tick();
  await host.answer({ status: 500, body: JSON.stringify({ error: "boom" }) });
  assert.equal(textOf(byId(view.render(), "campfire-unreachable")), chat.NOTICES.failed("boom"));
  await polled(live, LIVE_ANSWER.served.writing, false);
  assert.equal(byId(view.render(), "campfire-unreachable"), null);
  assert.deepEqual(shown(view).slice(-2), [ANSWERED, "[mods/campfire/fire.gif] | Arbeitet"]);
});

test("an idle chat whose helper process answers again after it stopped, with nothing changed, drops the line that it stopped answering", async () => {
  const { view, cx, host } = await liveChat({}, LIVE_ANSWER.served.written);
  await cx.tick();
  await host.answer({ status: 500, body: JSON.stringify({ error: "boom" }) });
  assert.equal(textOf(byId(view.render(), "campfire-unreachable")), chat.NOTICES.failed("boom"));
  await cx.tick();
  await host.answer(ok(JSON.stringify({ version: LIVE_ANSWER.served.written.version, live: LIVE_ANSWER.served.written.live })));
  assert.equal(byId(view.render(), "campfire-unreachable"), null);
});

test("with no message from the Claude Code mod the chat shows the saved conversation, follows its changes, and says that live updates are missing", async () => {
  const { view, cx, host } = await loadedChat();
  const tree = view.render();
  assert.equal(drawnRows(listOf(tree)).length, SAVED_CONVERSATION.conversation.rows.length);
  assert.equal(textOf(byId(tree, "campfire-no-live")), chat.NOTICES.noLive);
  assert.equal(chat.NOTICES.noLive, "Live-Updates fehlen: campfire-claude meldet sich nicht. Das Gespräch zeigt den gespeicherten Stand.");
  const later = { ...SAVED_CONVERSATION.conversation, version: 2, rows: [...SAVED_CONVERSATION.conversation.rows, { id: "u9", kind: "user", text: "Noch da?" }], live: { connected: false, state: "busy", rows: [] } };
  await cx.tick();
  await host.answer(ok(JSON.stringify(later)));
  assert.equal(shown(view).at(-1), "Noch da?", "no working line without the mod");
  await cx.tick();
  await host.answer(ok(JSON.stringify({ version: 2, live: { connected: true, state: "idle", rows: [] } })));
  assert.equal(byId(view.render(), "campfire-no-live"), null);
  assert.equal(shown(view).at(-1), "Noch da?");
});

test("a click that opens or folds a thinking measures it again, and the list takes its new height", async () => {
  const live = await liveChat();
  const { view, cx } = live;
  await polled(live, LIVE_ANSWER.served.writing);
  await cx.fire();
  measureAll(view, cx, () => 40);
  const sizeOf = (id) => {
    const list = listOf(view.render());
    return list.sizes[[...Array(list.count).keys()].find((i) => list.getKey(i) === id)];
  };
  const click = (id) => cx.call((own) => listOf(view.render()).with.on_item_click[0](id, own));
  const shownOf = (id) => {
    const list = listOf(view.render());
    return shown(view)[[...Array(list.count).keys()].find((i) => list.getKey(i) === id)];
  };
  assert.equal(sizeOf("thinking-1"), 40 + chat.ROW_GAP);
  click("thinking-1");
  assert.ok(measuring(view.render()).map(rowIdOf).includes("thinking-1"), "measured open");
  assert.deepEqual([shownOf("thinking-1"), sizeOf("thinking-1")], ["▸Gedacht3 s", 40 + chat.ROW_GAP], "folded until its open height is known");
  measureAll(view, cx, (el) => (rowIdOf(el) === "thinking-1" ? 90 : 40));
  assert.deepEqual([shownOf("thinking-1"), sizeOf("thinking-1")], ["▾Gedacht3 s | Ich lese erst die Funktion.", 90 + chat.ROW_GAP]);
  click("thinking-1");
  assert.equal(sizeOf("thinking-1"), 40 + chat.ROW_GAP, "folded, at its folded height again");
});

test("a saved answer whose text differs from the live one it replaces is measured anew, not given the live row's height", async () => {
  const live = await liveChat();
  const { view, cx } = live;
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, () => 40);
  await polled(live, writing("Etwas anderes."));
  measureAll(view, cx, (el) => (rowIdOf(el) === "answer-1" ? 66 : 40));
  await polled(live, LIVE_ANSWER.served.written);
  const tree = view.render();
  assert.ok(measuring(tree).map(rowIdOf).includes("a9"));
  assert.notEqual(listOf(tree).sizes.at(-1), 66 + chat.ROW_GAP);
});

test("a busy session with no rows yet shows the working line, not the line of an empty conversation", async () => {
  const { view } = await liveChat({}, { version: 1, rows: [], live: { connected: true, state: "busy", rows: [] } });
  const tree = view.render();
  assert.equal(byId(tree, "campfire-notice"), null);
  const list = listOf(tree);
  assert.deepEqual([list.count, list.getKey(0)], [1, chat.WORKING_ID]);
});

test("the strip that live updates are missing stands only below a conversation: not without a terminal or a helper process, while it loads, or where the helper cannot be reached", async () => {
  const strip = (view) => byId(view.render(), "campfire-no-live");
  const lone = await openChat({ props: {}, focus: { terminal: null } });
  assert.equal(strip(lone.view), null, "no terminal");
  const { view, cx, host } = await openChat({ labels: {} });
  assert.equal(strip(view), null, "no helper process");
  host.terminalList[0].labels[LABEL] = ADDRESS;
  await cx.tick();
  assert.equal(strip(view), null, "loading");
  await host.answer(new Error("connection refused"));
  assert.equal(strip(view), null, "not reachable");
});

test("the chat counts the live rows it cannot read with the saved ones, a duration on a row that is no thinking among them", async () => {
  const rows = [...LIVE_ANSWER.served.thinking.rows, { id: "x1", kind: "answer", text: "Mit Dauer", ms: 5 }];
  const liveRows = [{ id: "answer-1", kind: "answer", text: "Ja", ms: 5 }, { id: "thinking-1", kind: "thinking", text: "Hm", ms: 5 }];
  const { view } = await liveChat({}, { version: 1, rows, live: { connected: true, state: "idle", rows: liveRows } });
  assert.equal(textOf(byId(view.render(), "campfire-dropped")), chat.NOTICES.dropped(2));
  assert.deepEqual(shown(view).slice(-2), [SAVED_SHOWN.at(-1), "▸Gedacht1 s"]);
});

test("a request that gets no answer holds the next ones back until it is overdue; then the chat asks anew, and the late answer is dropped", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  const open = () => host.calls.filter((c) => !c.done).length;
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    await cx.fire();
    assert.equal(open(), 1);
    await cx.tick();
    assert.equal(open(), 1, "one at a time");
    clock += chat.FETCH_TIMEOUT_MS;
    await cx.tick();
    assert.equal(open(), 2, "asked anew once overdue");
    await host.answer(ok(JSON.stringify(writing("Spät."))));
    assert.ok(!shown(view).includes("Spät."), "the late answer is dropped");
    await host.answer(ok(JSON.stringify(writing("Ja: "))));
    assert.ok(shown(view).includes("Ja: "));
  } finally {
    Date.now = realNow;
  }
});

// The pair. A chat copy, or with `overlay` in its props the overlay copy, on
// herdr's layout document `layout`.
async function pairChat({ layout, settingsText = null, props = SAVED_CONVERSATION.chatProps, focus = { terminal: "t9", pane: "p-other" }, labels = { [LABEL]: ADDRESS } } = {}) {
  const host = fakeHost({ layout, settingsText, props, focus, labels });
  globalThis.__chatHost = host;
  const view = new chat.default();
  const cx = chatCx();
  view.init(host.copyProps, cx);
  await settle();
  return { view, cx, host };
}
const written = (host) => host.docCalls.filter((c) => c.method === "doc.set").map((c) => c.params.value);
const rootOf = (doc) => doc.spaces[0].tabs[0].root;
// Right after herdr split the terminal beside another: its row of three, the chat with half the terminal's share.
const splitBeside = (chatProps = SAVED_CONVERSATION.chatProps) => layoutOf({
  id: "s-root", type: "row", children: [
    termBlock("p-other", "t9", { size: { weight: 1 } }),
    termBlock("p-term", TERM, { size: { weight: 0.5 } }),
    chatBlock("p-chat", chatProps, { size: { weight: 0.5 } }),
  ],
});
const OVERLAY = "mod-campfire";
// herdr's close(cx), herdr saving its own change while it waits.
async function closed(view, cx) {
  let done = false;
  const closing = view.close(cx).finally(() => (done = true));
  for (let i = 0; i < 50 && !done; i++) await cx.wake();
  assert.ok(done, "close() still waits");
  await closing;
}

test("a chat split beside its terminal makes the two a pair: one row with the terminal's share, the terminal hidden, every other node as it was", async () => {
  const { host } = await pairChat({ layout: splitBeside() });
  const [doc] = written(host);
  assert.equal(written(host).length, 1);
  const [other, pair] = rootOf(doc).children;
  assert.deepEqual(other, termBlock("p-other", "t9", { size: { weight: 1 } }));
  assert.match(pair.id, /^s[0-9a-f]{32}$/);
  assert.deepEqual(pair, { id: pair.id, type: "row", size: { weight: 1 }, children: [termBlock("p-term", TERM, { hidden: true }), chatBlock("p-chat")] });
  assert.equal(rootOf(doc).children.length, 2);
  assert.deepEqual(host.hcCalls, [["label", TERM, `${CHAT_LABEL}=p-chat`, `${PAIRED}=1`]]);
});

test("where herdr's split gave terminal and chat a row of their own, that row is the pair", async () => {
  const { host } = await pairChat({ layout: layoutOf({ id: "s-root", type: "row", children: [termBlock("p-term"), chatBlock("p-chat")] }) });
  assert.deepEqual(written(host), [layoutOf({ id: "s-root", type: "row", children: [termBlock("p-term", TERM, { hidden: true }), chatBlock("p-chat")] })]);
});

test('with "start": "terminal" in the settings file a new pair shows the terminal; a chat the swap opened shows the chat', async () => {
  const settingsText = '{"start":"terminal"}';
  const { host } = await pairChat({ layout: splitBeside(), settingsText });
  const pair = rootOf(written(host)[0]).children[1];
  assert.deepEqual(pair.children, [termBlock("p-term"), chatBlock("p-chat", undefined, { hidden: true })]);
  const opened = await pairChat({ layout: splitBeside({ terminal: TERM, start: "chat" }), settingsText, props: { terminal: TERM, start: "chat" } });
  const shown = rootOf(written(opened.host)[0]).children[1];
  assert.deepEqual(shown.children, [termBlock("p-term", TERM, { hidden: true }), chatBlock("p-chat", { terminal: TERM, start: "chat" })]);
});

test("after a restart of herdr the pair shows the view it was left in, whatever the settings file says", async () => {
  for (const [layout, settingsText] of [[pairedLayout({ chatHidden: true }), null], [pairedLayout(), '{"start":"terminal"}']]) {
    const { view, cx, host } = await pairChat({ layout, settingsText });
    await cx.tick();
    assert.deepEqual(written(host), []);
    assert.deepEqual(host.layout.value, layout);
    assert.equal(view.pair.pane, "p-chat");
  }
});

test("no write happens while herdr's panes or tabs and the document disagree; once they agree the pair is made", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  host.paneList = [...panesOf(host.layout.value), { pane: "p-new", tab: "c1", terminal: "t12" }];
  globalThis.__chatHost = host;
  const view = new chat.default();
  const cx = chatCx();
  view.init(host.copyProps, cx);
  await settle();
  assert.ok(host.docCalls.some((c) => c.method === "doc.get"));
  assert.deepEqual(written(host), []);
  assert.ok(cx.sleeping.some((s) => s.ms === chat.PAIR_WAIT_MS));
  const spacesOf = host.spaces;
  host.paneList = null;
  host.spaces = () => [...spacesOf(), { id: "w2", tabs: [{ id: "c9" }] }];
  await cx.wake();
  assert.deepEqual(written(host), [], "a tab herdr shows and the document lacks");
  host.spaces = spacesOf;
  await cx.wake();
  assert.equal(written(host).length, 1);
});

test("the swap, from the chat shown or from the terminal shown, flips which of the two is hidden, leaves every other node as it was, gives the shown pane the keyboard and closes", async () => {
  const { view, host } = await pairChat({ layout: pairedLayout(), props: { overlay: OVERLAY }, focus: { pane: "p-chat", terminal: null } });
  assert.deepEqual(written(host), [pairedLayout({ chatHidden: true })]);
  assert.deepEqual(host.ran, [["pane.focus", { pane: "p-term" }]]);
  assert.deepEqual(host.closed, [OVERLAY]);
  assert.equal(view.render().kids.length, 0);
  const back = await pairChat({ layout: pairedLayout({ chatHidden: true }), props: { overlay: OVERLAY }, focus: { pane: "p-term", terminal: TERM } });
  assert.deepEqual(written(back.host), [pairedLayout()]);
  assert.deepEqual(back.host.ran, [["pane.focus", { pane: "p-chat" }]]);
});

test("the swap takes the terminal its props name before the focused one", async () => {
  const { host } = await pairChat({ layout: pairedLayout(), props: { overlay: OVERLAY, terminal: TERM }, focus: { pane: "p-other", terminal: "t9" } });
  assert.deepEqual(written(host), [pairedLayout({ chatHidden: true })]);
});

test("the swap waits while herdr's panes and the document disagree", async () => {
  const host = fakeHost({ layout: pairedLayout(), props: { overlay: OVERLAY }, focus: { pane: "p-chat", terminal: null } });
  host.paneList = panesOf(host.layout.value).filter((p) => p.pane !== "p-other");
  globalThis.__chatHost = host;
  const cx = chatCx();
  new chat.default().init(host.copyProps, cx);
  await settle();
  assert.deepEqual(written(host), []);
  assert.deepEqual(host.closed, []);
  host.paneList = null;
  await cx.wake();
  assert.deepEqual(written(host), [pairedLayout({ chatHidden: true })]);
  assert.deepEqual(host.closed, [OVERLAY]);
});

test("for a terminal whose Claude Code session runs with its helper process and has no chat, the swap opens the chat beside it, which pairs itself showing the chat", async () => {
  const lone = layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), termBlock("p-term")] });
  const { host } = await pairChat({ layout: lone, props: { overlay: OVERLAY }, focus: { pane: "p-term", terminal: TERM } });
  assert.deepEqual(written(host), []);
  assert.deepEqual(host.ran, [["pane.split", { direction: "right", pane: "p-term", mod: CHAT_MOD, props: { ...SAVED_CONVERSATION.chatProps, start: "chat" } }]]);
  assert.deepEqual(host.closed, [OVERLAY]);
  const split = layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), termBlock("p-term", TERM, { size: { weight: 0.5 } }), chatBlock("p-chat", { terminal: TERM, start: "chat" }, { size: { weight: 0.5 } })] });
  const opened = await pairChat({ layout: split, settingsText: '{"start":"terminal"}', props: { terminal: TERM, start: "chat" } });
  const pair = rootOf(written(opened.host)[0]).children[1];
  assert.deepEqual(pair.children, [termBlock("p-term", TERM, { hidden: true }), chatBlock("p-chat", { terminal: TERM, start: "chat" })]);
});

test("a terminal without Claude Code gets no chat: the swap opens none and says why", async () => {
  const lone = layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), termBlock("p-term")] });
  const { host } = await pairChat({ layout: lone, props: { overlay: OVERLAY }, focus: { pane: "p-other", terminal: "t9" } });
  assert.deepEqual(host.ran, []);
  assert.deepEqual(written(host), []);
  assert.deepEqual(host.notified.map((n) => n.body), [chat.SWAP_NOTICES.noHelper]);
  assert.deepEqual(host.closed, [OVERLAY]);
});

// herdr's own removal of a pane: a row left with one child gives way to it, which takes its size.
const chatClosed = ({ termHidden = true } = {}) => layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9", { size: { weight: 1 } }), termBlock("p-term", TERM, { size: { weight: 1 }, ...(termHidden ? { hidden: true } : {}) })] });

test("closing the chat shows its terminal again in the pair's place once herdr has saved the close, and frees the terminal's label", async () => {
  const { view, cx, host } = await pairChat({ layout: pairedLayout(), labels: { [LABEL]: ADDRESS, [CHAT_LABEL]: "p-chat" } });
  host.hcCalls.length = 0;
  host.paneList = panesOf(host.layout.value).filter((p) => p.pane !== "p-chat");
  let gets = 0;
  host.docAnswer = (request) => {
    if (request.method !== "doc.get" || ++gets !== 2) return null;
    host.layout = { value: chatClosed(), version: 2 };
    return null;
  };
  await closed(view, cx);
  assert.equal(gets, 2, "read again while the document still held the chat");
  assert.ok(cx.sleeping.length === 0 && host.docCalls.length > 2);
  assert.deepEqual(written(host), [chatClosed({ termHidden: false })]);
  assert.deepEqual(host.hcCalls, [["label", TERM, `${CHAT_LABEL}=`]]);
  assert.deepEqual(host.notified, []);
});

test("ending the session closes the chat as campfire-claude asks: a chat that was hidden leaves its terminal as it was; one that was shown, its terminal shown again", async () => {
  const hidden = await pairChat({ layout: pairedLayout({ chatHidden: true }) });
  hidden.host.layout = { value: chatClosed({ termHidden: false }), version: 2 };
  hidden.host.paneList = null;
  await closed(hidden.view, hidden.cx);
  assert.deepEqual(written(hidden.host), []);
  const shown = await pairChat({ layout: pairedLayout() });
  shown.host.layout = { value: chatClosed(), version: 2 };
  await closed(shown.view, shown.cx);
  assert.deepEqual(written(shown.host), [chatClosed({ termHidden: false })]);
});

test("when herdr quits, the chat's pane is still there, and the pair stays as it is", async () => {
  const { view, cx, host } = await pairChat({ layout: pairedLayout() });
  const reads = host.docCalls.length;
  await closed(view, cx);
  assert.equal(host.docCalls.length, reads);
  assert.deepEqual(written(host), []);
});

test("a chat whose terminal's pane is gone, its program ended or killed, closes itself so no hidden pane stays behind", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout({ chatHidden: true }) });
  await cx.tick();
  assert.deepEqual(host.ran, []);
  host.paneList = panesOf(host.layout.value).filter((p) => p.pane !== "p-term");
  await cx.tick();
  assert.deepEqual(host.ran, [["pane.close", { pane: "p-chat" }]]);
  await cx.tick();
  assert.equal(host.ran.length, 1, "asked once");
});

test('the chat names a value of "start" it does not know in its line of settings problems, and pairs showing the chat', async () => {
  const { view, host } = await pairChat({ layout: splitBeside(), settingsText: '{"start":"term"}' });
  assert.equal(textOf(byId(view.render(), "campfire-settings")), '„start“ in ~/.config/herdr-app/campfire/settings.json ist "term", nicht "chat" oder "terminal"; es gilt "chat"');
  assert.deepEqual(rootOf(written(host)[0]).children[1].children[0], termBlock("p-term", TERM, { hidden: true }));
});

test("where herdr's layout document cannot be read, the chat says so in a line with the blocked dot below the conversation", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  host.docAnswer = () => ({ error: { message: "no document herdr-app\nmore" } });
  globalThis.__chatHost = host;
  const view = new chat.default();
  view.init(host.copyProps, chatCx());
  await settle();
  const line = byId(view.render(), "campfire-pair");
  assert.deepEqual([textOf(line), find(line, isDot).with.bg], [chat.NOTICES.unpaired("no document herdr-app"), [DARK.blocked]]);
});

test("mod.open opens campfire as a popup of one pixel without a frame: the copy that swaps the pair", () => {
  const { overlay } = JSON.parse(readFileSync(join(repo, "mods/campfire/mod.json"), "utf8"));
  assert.deepEqual(overlay, { kind: "popup", width: 1, height: 1, frame: "none" });
});

const withTab = (doc, root, id = "c2") => ({ spaces: [{ ...doc.spaces[0], tabs: [...doc.spaces[0].tabs, { id, name: "2", root }] }] });
const bodies = (host) => host.notified.map((n) => n.body);
async function overlayOn(host, cx = chatCx()) {
  globalThis.__chatHost = host;
  new chat.default().init(host.copyProps, cx);
  await settle();
  return cx;
}

test('with "start": "terminal" the keyboard goes from the hidden chat, which herdr\'s split gave it, to the terminal; with "start": "chat" it stays in the chat', async () => {
  const { host } = await pairChat({ layout: splitBeside(), settingsText: '{"start":"terminal"}', focus: { pane: "p-chat", terminal: null } });
  assert.deepEqual(host.ran, [["pane.focus", { pane: "p-term" }]]);
  const shown = await pairChat({ layout: splitBeside(), focus: { pane: "p-chat", terminal: null } });
  assert.deepEqual(shown.host.ran, []);
});

test("a split of a pair's shown pane, which herdr puts in the pair's row, moves the pair into a row of its own with the shown pane's share, so a swap leaves the new pane's width as it is", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout() });
  assert.deepEqual(written(host), []);
  host.layout = { value: layoutOf({ id: "s-root", type: "row", children: [
    termBlock("p-other", "t9", { size: { weight: 1 } }),
    { id: "s-pair", type: "row", size: { weight: 1 }, children: [termBlock("p-term", TERM, { hidden: true }), chatBlock("p-chat", undefined, { size: { weight: 0.5 } }), termBlock("p-new", "t12", { size: { weight: 0.5 } })] },
  ] }), version: 2 };
  await cx.tick();
  assert.equal(written(host).length, 1);
  const [other, row] = rootOf(written(host)[0]).children;
  assert.deepEqual(other, termBlock("p-other", "t9", { size: { weight: 1 } }));
  const [box, added] = row.children;
  assert.deepEqual(row, { id: "s-pair", type: "row", size: { weight: 1 }, children: [box, termBlock("p-new", "t12", { size: { weight: 0.5 } })] });
  assert.deepEqual(box, { id: box.id, type: "row", size: { weight: 0.5 }, children: [termBlock("p-term", TERM, { hidden: true }), chatBlock("p-chat")] });
  assert.ok(added);
});

test("a write herdr refuses, as it saved a change of its own since the read, is read and made again", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  let refused = false;
  host.docAnswer = (request) => {
    if (request.method !== "doc.set" || refused) return null;
    refused = true;
    host.layout = { ...host.layout, version: host.layout.version + 1 };
    return null;
  };
  const cx = chatCx();
  globalThis.__chatHost = host;
  const view = new chat.default();
  view.init(host.copyProps, cx);
  await settle();
  await cx.wake();
  assert.deepEqual(host.docCalls.map((c) => c.method), ["doc.get", "doc.set", "doc.get", "doc.set"]);
  assert.equal(host.layout.version, 3);
  assert.equal(rootOf(host.layout.value).children[1].children[0].hidden, true);
  assert.equal(byId(view.render(), "campfire-pair"), null);
});

test("where herdr's layout document cannot be read, the chat tries again a watch later, then less and less often, and the line goes once the pair is made", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  host.docAnswer = () => ({ error: { message: "no document herdr-app" } });
  const cx = chatCx();
  globalThis.__chatHost = host;
  const view = new chat.default();
  view.init(host.copyProps, cx);
  await settle();
  assert.equal(textOf(byId(view.render(), "campfire-pair")), chat.NOTICES.unpaired("no document herdr-app"));
  const reads = host.docCalls.length;
  await cx.tick();
  assert.equal(host.docCalls.length, reads, "skips one watch");
  await cx.tick();
  assert.equal(host.docCalls.length, reads + 1);
  await cx.tick();
  await cx.tick();
  assert.equal(host.docCalls.length, reads + 1, "skips two watches");
  host.docAnswer = null;
  await cx.tick();
  assert.equal(written(host).length, 1);
  assert.equal(byId(view.render(), "campfire-pair"), null);
});

test("while herdr's panes and the document disagree for good, the chat tries less and less often, and from the third round of 20 reads says why in a line with a ring, since it asks nothing of the person", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  host.paneList = [...panesOf(host.layout.value), { pane: "p-new", tab: "c1", terminal: "t12" }];
  const cx = chatCx();
  globalThis.__chatHost = host;
  const view = new chat.default();
  view.init(host.copyProps, cx);
  await settle();
  const round = async () => {
    for (let i = 0; i < 25; i++) await cx.wake();
  };
  const line = () => byId(view.render(), "campfire-pair");
  await round();
  assert.equal(host.docCalls.length, 20);
  for (const skipped of [1, 2]) {
    for (let i = 0; i < skipped; i++) await cx.tick();
    assert.equal(host.docCalls.length, 20 * skipped, `skips ${skipped} watch(es)`);
    assert.equal(line(), null);
    await cx.tick();
    await round();
    assert.equal(host.docCalls.length, 20 * (skipped + 1));
  }
  assert.equal(textOf(line()), chat.NOTICES.waiting);
  const mark = find(line(), isDot).with;
  assert.deepEqual([mark.border, mark.bg], [[1.5], undefined]);
  assert.deepEqual(written(host), []);
});

test("a swap that finds herdr's panes and the document still disagreeing after 20 reads writes nothing and says so", async () => {
  const host = fakeHost({ layout: pairedLayout(), props: { overlay: OVERLAY }, focus: { pane: "p-chat", terminal: null } });
  host.paneList = panesOf(host.layout.value).filter((p) => p.pane !== "p-other");
  const cx = await overlayOn(host);
  for (let i = 0; i < 25; i++) await cx.wake();
  assert.equal(host.docCalls.length, 20);
  assert.deepEqual(written(host), []);
  assert.deepEqual(bodies(host), [chat.SWAP_NOTICES.waiting]);
  assert.deepEqual(host.closed, [OVERLAY]);
});

test("while herdr-app check loads it, neither a chat nor the overlay copy reads the layout document", async () => {
  for (const props of [{ terminal: TERM }, { overlay: OVERLAY }]) {
    const host = fakeHost({ layout: splitBeside(), props, labels: { [LABEL]: ADDRESS }, focus: { pane: "p-term", terminal: TERM } });
    host.checking = () => true;
    const cx = await overlayOn(host);
    await cx.tick();
    assert.deepEqual(host.docCalls, []);
    assert.deepEqual(host.ran, []);
  }
});

test("panes and tabs of another machine, which live in that machine's document, do not hold the pair back; a chat of another machine's terminal makes none", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  host.paneList = [...panesOf(host.layout.value), { pane: "m2/p1", tab: "m2/c1", terminal: "m2/t1" }];
  const spacesOf = host.spaces;
  host.spaces = () => [...spacesOf(), { id: "m2/w1", tabs: [{ id: "m2/c1" }] }];
  await overlayOn(host);
  assert.equal(written(host).length, 1);
  const remote = fakeHost({ layout: splitBeside({ terminal: "m2/t7" }), props: { terminal: "m2/t7" } });
  const cx = await overlayOn(remote);
  await cx.tick();
  assert.deepEqual(remote.docCalls, []);
});

test("a swap for a terminal whose chat is not its pair yet opens no second chat, writes nothing and says why", async () => {
  for (const layout of [splitBeside(), layoutOf({ id: "s-root", type: "row", children: [termBlock("p-term"), chatBlock("p-chat")] })]) {
    const { host } = await pairChat({ layout, props: { overlay: OVERLAY }, focus: { pane: "p-term", terminal: TERM } });
    assert.deepEqual(host.ran, []);
    assert.deepEqual(written(host), []);
    assert.deepEqual(bodies(host), [chat.SWAP_NOTICES.unpaired]);
    assert.deepEqual(host.closed, [OVERLAY]);
  }
});

test("a swap with no terminal to name, or for a terminal herdr shows in no pane, does nothing and says why", async () => {
  const none = await pairChat({ layout: pairedLayout(), props: { overlay: OVERLAY }, focus: null });
  assert.deepEqual(bodies(none.host), [chat.SWAP_NOTICES.noTerminal]);
  assert.deepEqual([none.host.ran, written(none.host), none.host.closed], [[], [], [OVERLAY]]);
  const lost = await pairChat({ layout: layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9")] }), props: { overlay: OVERLAY, terminal: TERM }, focus: null });
  assert.deepEqual(bodies(lost.host), [chat.SWAP_NOTICES.noPane]);
  assert.deepEqual([lost.host.ran, written(lost.host), lost.host.closed], [[], [], [OVERLAY]]);
});

test("a chat beside its terminal in a column makes no pair and says so in a line with the blocked dot", async () => {
  const { view, host } = await pairChat({ layout: layoutOf({ id: "s-root", type: "column", children: [termBlock("p-term"), chatBlock("p-chat")] }) });
  assert.deepEqual(written(host), []);
  const line = byId(view.render(), "campfire-pair");
  assert.deepEqual([textOf(line), find(line, isDot).with.bg], [chat.NOTICES.apart, [DARK.blocked]]);
});

test("a chat the terminal's label names already adds the label campfire.paired where it is missing, and writes nothing where both are there", async () => {
  const named = await pairChat({ layout: pairedLayout(), labels: { [LABEL]: ADDRESS, [CHAT_LABEL]: "p-chat" } });
  assert.deepEqual(named.host.hcCalls, [["label", TERM, `${CHAT_LABEL}=p-chat`, `${PAIRED}=1`]]);
  const both = await pairChat({ layout: pairedLayout(), labels: { [LABEL]: ADDRESS, [CHAT_LABEL]: "p-chat", [PAIRED]: "1" } });
  assert.deepEqual(both.host.hcCalls, []);
});

test("a chat whose terminal herdr does not list yet is not closed for it", async () => {
  const { cx, host } = await pairChat({ layout: layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), chatBlock("p-chat")] }) });
  await cx.tick();
  await cx.tick();
  assert.deepEqual(host.ran, []);
});

test("closing a chat that its terminal's label does not name leaves the label to the chat it names", async () => {
  const { view, cx, host } = await pairChat({ layout: pairedLayout(), labels: { [LABEL]: ADDRESS, [CHAT_LABEL]: "p-chat2" } });
  host.hcCalls.length = 0;
  host.layout = { value: chatClosed(), version: 2 };
  await closed(view, cx);
  assert.deepEqual(host.hcCalls, []);
});

test("a bad value of one setting leaves the other as set, and each problem has its part of the line", async () => {
  const thinking = '„thinking“ in ~/.config/herdr-app/campfire/settings.json ist "open", nicht "shown", "folds" oder "hidden"; es gilt "folds"';
  const { view, host } = await pairChat({ layout: splitBeside(), settingsText: '{"thinking":"open","start":"terminal"}' });
  assert.equal(textOf(byId(view.render(), "campfire-settings")), thinking);
  assert.deepEqual(rootOf(written(host)[0]).children[1].children, [termBlock("p-term"), chatBlock("p-chat", undefined, { hidden: true })]);
  const both = await pairChat({ layout: splitBeside(), settingsText: '{"thinking":"open","start":"x"}' });
  assert.equal(textOf(byId(both.view.render(), "campfire-settings")), `${thinking}; „start“ in ~/.config/herdr-app/campfire/settings.json ist "x", nicht "chat" oder "terminal"; es gilt "chat"`);
});

test("a terminal campfire paired, left hidden without its chat as where herdr did not call the chat's close(), is shown again by any chat once herdr's panes change; one campfire never paired stays hidden", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout() });
  host.terminalList.push({ address: "t5", labels: { [PAIRED]: "1" } }, { address: "t6", labels: {} });
  const left = withTab(withTab(pairedLayout(), termBlock("p-left", "t5", { hidden: true })), termBlock("p-own", "t6", { hidden: true }), "c3");
  host.layout = { value: left, version: 2 };
  await cx.tick();
  assert.deepEqual(written(host), [withTab(withTab(pairedLayout(), termBlock("p-left", "t5")), termBlock("p-own", "t6", { hidden: true }), "c3")]);
  assert.deepEqual(host.ran, []);
});

test("a chat's own terminal, without the label campfire.paired, left hidden alone in another tab is shown again once herdr's panes change", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout() });
  const apart = (more) => withTab(layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), chatBlock("p-chat"), termBlock("p-x", "t8")] }), termBlock("p-term", TERM, more), "c3");
  assert.equal(host.terminalList[0].labels[PAIRED], undefined);
  host.layout = { value: apart({ hidden: true }), version: 2 };
  await cx.tick();
  assert.deepEqual(written(host), [apart()]);
});

test("a chat left hidden whose terminal is in no tab, which herdr starts no copy of, is shown and closed by any chat once herdr's panes change", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout() });
  host.layout = { value: withTab(pairedLayout(), chatBlock("p-lone", { terminal: "t5" }, { hidden: true })), version: 2 };
  await cx.tick();
  assert.deepEqual(written(host), [withTab(pairedLayout(), chatBlock("p-lone", { terminal: "t5" }))]);
  assert.deepEqual(host.ran, [["pane.close", { pane: "p-lone" }]]);
});

test("the swap shows a terminal left hidden without its chat, and opens its chat where its session has a helper process", async () => {
  const left = layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), termBlock("p-term", TERM, { hidden: true })] });
  const { host } = await pairChat({ layout: left, props: { overlay: OVERLAY }, focus: { pane: "p-term", terminal: TERM }, labels: { [LABEL]: ADDRESS, [PAIRED]: "1" } });
  assert.deepEqual(written(host), [layoutOf({ id: "s-root", type: "row", children: [termBlock("p-other", "t9"), termBlock("p-term")] })]);
  assert.deepEqual(host.ran, [["pane.split", { direction: "right", pane: "p-term", mod: CHAT_MOD, props: { ...SAVED_CONVERSATION.chatProps, start: "chat" } }]]);
});

test("a chat shown whose terminal's helper process has been gone for ten watches, as after Claude Code ended by a signal in a shell, shows its terminal again and gives it the keyboard", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout(), focus: { pane: "p-chat", terminal: null } });
  delete host.terminalList[0].labels[LABEL];
  for (let i = 1; i < chat.NO_HELPER_WATCHES; i++) await cx.tick();
  assert.deepEqual(written(host), [], "a helper process started again takes a moment");
  await cx.tick();
  assert.deepEqual(written(host), [pairedLayout({ chatHidden: true })]);
  assert.deepEqual(host.ran, [["pane.focus", { pane: "p-term" }]]);
  await cx.tick();
  assert.equal(written(host).length, 1);
});

test("where hc cannot write the terminal's label, the chat says so in a line below the conversation", async () => {
  const host = fakeHost({ layout: splitBeside(), labels: { [LABEL]: ADDRESS } });
  host.hcAnswer = () => ({ code: 1, stdout: "", stderr: "hc: no terminal t7\nmore" });
  const view = new chat.default();
  globalThis.__chatHost = host;
  view.init(host.copyProps, chatCx());
  await settle();
  assert.equal(textOf(byId(view.render(), "campfire-pair")), chat.NOTICES.unlabeled("hc: no terminal t7"));
});

test("a closed chat whose terminal's label cannot be cleared says so in a notification", async () => {
  const { view, cx, host } = await pairChat({ layout: pairedLayout(), labels: { [LABEL]: ADDRESS, [CHAT_LABEL]: "p-chat" } });
  host.hcAnswer = () => ({ code: 1, stdout: "", stderr: "hc: gone" });
  host.layout = { value: chatClosed(), version: 2 };
  await closed(view, cx);
  assert.deepEqual(bodies(host), [chat.NOTICES.unfreed("hc: gone")]);
  assert.deepEqual(written(host), [chatClosed({ termHidden: false })]);
});

test("a closed chat whose terminal herdr has not written yet stops reading 150 ms into close() and says so, before herdr's 250 ms for close() are over", async () => {
  const { view, cx, host } = await pairChat({ layout: pairedLayout() });
  host.layout = { value: chatClosed(), version: 2 };
  host.paneList = [...panesOf(chatClosed()), { pane: "p-new", tab: "c1", terminal: "t12" }];
  const realNow = Date.now;
  let now = 0;
  let toldAt = null;
  const { exec, notify } = host;
  host.exec = (...args) => ((now += 20), exec(...args));
  host.notify = (n) => ((toldAt = now), notify(n));
  Date.now = () => now;
  try {
    let done = false;
    const closing = view.close(cx).finally(() => (done = true));
    for (let i = 0; i < 50 && !done; i++) {
      now += chat.CLOSE_WAIT_MS;
      await cx.wake();
    }
    await closing;
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(written(host), []);
  assert.deepEqual(bodies(host), [chat.NOTICES.closed(chat.SWAP_NOTICES.waiting)]);
  assert.ok(toldAt >= 150 && toldAt < 250, `told at ${toldAt} ms`);
});

test("a chat left hidden outside a pair whose terminal shows in another tab is shown again and stays open", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout() });
  const lone = withTab(withTab(pairedLayout(), chatBlock("p-lone", { terminal: "t5" }, { hidden: true })), termBlock("p-t5", "t5"), "c3");
  host.layout = { value: lone, version: 2 };
  await cx.tick();
  assert.deepEqual(written(host), [withTab(withTab(pairedLayout(), chatBlock("p-lone", { terminal: "t5" })), termBlock("p-t5", "t5"), "c3")]);
  assert.deepEqual(host.ran, []);
});

test("a helper process that comes back within ten watches starts the count anew, so gaps of a few /clear do not add up", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout(), focus: { pane: "p-chat", terminal: null } });
  const labels = host.terminalList[0].labels;
  const half = chat.NO_HELPER_WATCHES / 2;
  delete labels[LABEL];
  for (let i = 0; i < half; i++) await cx.tick();
  labels[LABEL] = ADDRESS;
  await cx.tick();
  delete labels[LABEL];
  for (let i = 0; i < half; i++) await cx.tick();
  assert.deepEqual(written(host), []);
  assert.deepEqual(host.ran, []);
});

test("a chat whose pair is made reads herdr's layout document again only once herdr's panes change, while its helper process runs", async () => {
  const { cx, host } = await pairChat({ layout: splitBeside() });
  assert.equal(written(host).length, 1);
  const reads = host.docCalls.length;
  await cx.tick();
  await cx.tick();
  assert.equal(host.docCalls.length, reads);
});

test("the swap, and a closing chat, close a chat left hidden whose terminal is in no tab once they have shown it", async () => {
  const lone = (doc) => withTab(doc, chatBlock("p-lone", { terminal: "t5" }, { hidden: true }));
  const swapped = await pairChat({ layout: lone(pairedLayout()), props: { overlay: OVERLAY }, focus: { pane: "p-chat", terminal: null } });
  assert.deepEqual(swapped.host.ran, [["pane.close", { pane: "p-lone" }], ["pane.focus", { pane: "p-term" }]]);
  const { view, cx, host } = await pairChat({ layout: pairedLayout() });
  host.layout = { value: lone(chatClosed()), version: 2 };
  await closed(view, cx);
  assert.deepEqual(host.ran, [["pane.close", { pane: "p-lone" }]]);
});

test("a closing chat whose writes herdr refuses each time closes no chat left hidden, as it has shown none", async () => {
  const { view, cx, host } = await pairChat({ layout: pairedLayout() });
  host.layout = { value: withTab(chatClosed(), chatBlock("p-lone", { terminal: "t5" }, { hidden: true })), version: 2 };
  host.docAnswer = (request) => {
    if (request.method === "doc.set") host.layout = { ...host.layout, version: host.layout.version + 1 };
    return null;
  };
  await closed(view, cx);
  assert.ok(written(host).length > 0);
  assert.deepEqual(host.ran, []);
  assert.deepEqual(bodies(host), [chat.NOTICES.closed(chat.SWAP_NOTICES.waiting)]);
});

test("once the chat has shown its terminal for a helper process gone, a swap back to the chat holds", async () => {
  const { cx, host } = await pairChat({ layout: pairedLayout(), focus: { pane: "p-chat", terminal: null } });
  delete host.terminalList[0].labels[LABEL];
  for (let i = 0; i < chat.NO_HELPER_WATCHES; i++) await cx.tick();
  assert.equal(written(host).length, 1);
  host.layout = { value: pairedLayout(), version: host.layout.version + 1 };
  await cx.tick();
  assert.equal(written(host).length, 1);
});

const ORIGIN = ADDRESS.split("#")[0];
const TOKEN = ADDRESS.split("#")[1];
const { waiting: WAITING_MESSAGE, sent: SENT_MESSAGE } = SENT_MESSAGES;
const withId = (served, recorded, given) => JSON.parse(JSON.stringify(served).replaceAll(recorded, given));
function posted(host) {
  const posts = host.calls.filter((c) => c.options?.method === "POST");
  for (const p of posts) assert.equal(p.options.headers[TOKEN_HEADER], TOKEN);
  return posts.map((c) => [c.url.replace(ORIGIN, ""), JSON.parse(c.options.body)]);
}
const lastSentId = (host) => posted(host).filter(([path]) => path === "/send").at(-1)[1].id;
// herdr running the field's bound key: the action's handler, which must stop it, as herdr runs any action a mod leaves as its own command.
function act(view, cx, action) {
  const box = byId(view.render(), "campfire-field");
  const handler = box.calls.find((c) => c[0] === "on_action" && c[1] === action)?.[2];
  assert.ok(handler, `the field has no handler for ${action}`);
  const stopped = cx.stopped;
  cx.call((own) => handler({}, own));
  assert.equal(cx.stopped, stopped + 1);
}
const click = (view, cx, id) => cx.call((own) => byId(view.render(), id).with.on_click[0]({}, own));
const armedLine = (view) => byId(view.render(), "campfire-field-armed");
// A key herdr hands the field's frame: no binding took it (down), or it was let go (up); whether the frame stopped it.
function fieldKey(view, cx, handler, key) {
  const box = byId(view.render(), "campfire-field");
  const stopped = cx.stopped;
  cx.call((own) => box.with[handler][0]({ key, keystroke: key, modifiers: {} }, own));
  return cx.stopped > stopped;
}
const fieldContext = (view) => byId(view.render(), "campfire-field").with.key_context[0];
// The helper's answer to the first open request to `path`.
async function answerAt(host, path, result = ok("{}")) {
  const call = host.calls.find((c) => !c.done && c.url.endsWith(path));
  assert.ok(call, `no open request to ${path}`);
  call.done = true;
  call.resolve({ status: result.status, ok: result.status >= 200 && result.status < 300, url: call.url, text: async () => result.body });
  await settle();
}
const pressedKeys = (host) => host.hcCalls.filter((args) => args[0] === "keys");
// herdr reporting the session idle after the Escape, and the chat looking again.
async function wentIdle(host, cx) {
  host.agentList = [{ address: TERM, status: "idle" }];
  await cx.wake();
}
const withMessages = (served, messages) => ({ ...served, live: { ...served.live, messages } });

test("Enter sends the field's text to the helper process as it is, with an id of its own, empties the field and shows the message as the person's bubble at once; it stays one bubble once the helper serves it", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  assert.deepEqual(cx.bound, chat.FIELD_KEYS);
  assert.deepEqual(cx.bound.find((k) => k.keystroke === "enter"), { keystroke: "enter", action: "campfire_send", context: "CampfireField > Input" });
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.equal(host.field.value(), "");
  const id = lastSentId(host);
  assert.match(id, /^m[0-9a-f]{32}$/);
  assert.deepEqual(posted(host), [["/send", { ...SENT_MESSAGES.steps.send.asked.body, id }]]);
  assert.equal(shown(view).at(-1), SENT_MESSAGE.text);
  await host.answer(ok("{}"));
  await host.answer(ok(JSON.stringify(withId(SENT_MESSAGES.served.sent, SENT_MESSAGE.id, id))));
  assert.deepEqual(shown(view).filter((s) => s === SENT_MESSAGE.text).length, 1);
  await polled(live, SENT_MESSAGES.served.sentSaved, false);
  assert.deepEqual(shown(view).filter((s) => s === SENT_MESSAGE.text).length, 1);
  assert.equal(listOf(view.render()).getKey(SENT_MESSAGES.served.sentSaved.rows.length - 1), "u4");
});

test("Shift+Enter is the field's own line break: the mod binds no Shift+Enter, and sends nothing for it", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  assert.ok(!chat.FIELD_KEYS.some((k) => k.keystroke.includes("shift")));
  host.field.type("Erste Zeile", cx);
  host.field.enter(cx, { shift: true });
  await settle();
  assert.equal(host.field.value(), "Erste Zeile\n");
  assert.deepEqual(posted(host), []);
  assert.ok(view.render());
});

test("where herdr dropped the field's keys, its own Enter is taken back, the keys are bound again and the text is sent to the steer lane; Ctrl+Enter there sends now", async () => {
  const { view, cx, host } = await liveChat();
  host.field.type(WAITING_MESSAGE.text, cx);
  host.field.enter(cx);
  await settle();
  assert.equal(host.field.value(), "");
  assert.deepEqual(cx.bound, [...chat.FIELD_KEYS, ...chat.FIELD_KEYS]);
  host.field.type(SENT_MESSAGE.text, cx);
  host.field.enter(cx, { secondary: true });
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  await wentIdle(host, cx);
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text, body.lane]), [["/send", WAITING_MESSAGE.text, "steer"], ["/send", SENT_MESSAGE.text, "queue"]]);
  assert.ok(view.render());
});

test(`the field grows with its text up to ${chat.FIELD_ROWS} lines, then scrolls`, async () => {
  const { view, host } = await liveChat();
  assert.equal(chat.FIELD_ROWS, 8);
  assert.deepEqual(host.field.autoGrow, [1, 8]);
  assert.equal(find(view.render(), (e) => e.kind === "textarea").state, host.field);
  assert.equal(host.field.placeholder, "Nachricht an Claude Code");
});

test("Enter while an answer runs sends the field's text to the steer lane, into the running answer", async () => {
  const { view, cx, host } = await liveChat();
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(posted(host), [["/send", { ...SENT_MESSAGES.steps.steer.asked.body, id: lastSentId(host) }]]);
});

test('Ctrl+X, then Enter, however long after, queues the message: a line above the field says so meanwhile; it waits above the field until the session takes it, with "Jetzt senden", "Zurück ins Feld" and "Verwerfen"; "Jetzt senden" sends it to the steer lane, into the running answer', async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  assert.deepEqual(chat.FIELD_KEYS.find((k) => k.keystroke.startsWith("ctrl-x")), { keystroke: "ctrl-x", action: "campfire_queue_next", context: "CampfireField > Input" });
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.queueNext);
  await settle();
  assert.deepEqual(posted(host), []);
  assert.equal(textOf(armedLine(view)), "Strg+X: Enter reiht ein, Esc bricht ab");
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.equal(armedLine(view), null);
  const id = lastSentId(host);
  assert.deepEqual(posted(host), [["/send", { ...SENT_MESSAGES.steps.queue.asked.body, id }]]);
  await host.answer(ok("{}"));
  await host.answer(ok(JSON.stringify(withId(SENT_MESSAGES.served.queued, WAITING_MESSAGE.id, id))));
  assert.ok(!shown(view).includes(WAITING_MESSAGE.text), "no bubble while it waits");
  assert.equal(textOf(byId(view.render(), `campfire-message-${id}`)), `Wartet${WAITING_MESSAGE.text}Jetzt sendenZurück ins FeldVerwerfen`);
  click(view, cx, `campfire-message-${id}-send`);
  await settle();
  assert.deepEqual(posted(host).at(-1), ["/send", { ...SENT_MESSAGES.steps.steer.asked.body, id }]);
  await host.answer(ok("{}"));
  await host.answer(ok(JSON.stringify(withId(SENT_MESSAGES.served.steered, WAITING_MESSAGE.id, id))));
  assert.equal(byId(view.render(), `campfire-message-${id}`), null);
  assert.equal(shown(view).filter((s) => s === WAITING_MESSAGE.text).length, 1);
  await polled(live, SENT_MESSAGES.served.steeredSaved);
  assert.equal(shown(view).filter((s) => s === WAITING_MESSAGE.text).length, 1);
});

test("Esc after Ctrl+X cancels it and leaves the keyboard in the field, where the next Enter sends to the steer lane", async () => {
  const { view, cx, host } = await liveChat();
  host.field.focus();
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.queueNext);
  act(view, cx, chat.FIELD_ACTIONS.leave);
  assert.equal(host.keyboard, "field");
  assert.equal(armedLine(view), null);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(posted(host), [["/send", { ...SENT_MESSAGES.steps.steer.asked.body, id: lastSentId(host) }]]);
});

test("any other key after Ctrl+X cancels it and does what it does; so does the field losing the keyboard", async () => {
  const { view, cx, host } = await liveChat();
  const armed = () => (act(view, cx, chat.FIELD_ACTIONS.queueNext), assert.ok(armedLine(view)));
  armed();
  assert.equal(fieldKey(view, cx, "on_key_up", "x"), false, "the release of Ctrl+X's own key");
  assert.ok(armedLine(view));
  assert.equal(fieldKey(view, cx, "on_key_down", "a"), false, "the key goes on to the field");
  assert.equal(armedLine(view), null);
  armed();
  fieldKey(view, cx, "on_key_up", "backspace");
  assert.equal(armedLine(view), null, "a key the field's own bindings take, at its release");
  armed();
  act(view, cx, chat.FIELD_ACTIONS.older);
  assert.equal(armedLine(view), null);
  armed();
  host.field.loseFocus(cx);
  assert.equal(armedLine(view), null);
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(posted(host), [["/send", { ...SENT_MESSAGES.steps.steer.asked.body, id: lastSentId(host) }]]);
});

test("Ctrl+X with text selected in the field cuts it, as the field's own Ctrl+X does", async () => {
  const { view, cx, host } = await liveChat();
  host.field.type("Hallo Welt", cx);
  host.field.set_selected_range({ start: 0, end: 6 });
  act(view, cx, chat.FIELD_ACTIONS.queueNext);
  assert.equal(cx.clipboard, "Hallo ");
  assert.equal(host.field.value(), "Welt");
  assert.deepEqual(host.field.selected_range(), { start: 0, end: 0 });
  assert.equal(armedLine(view), null);
  host.field.type("Hallo Welt Ende", cx);
  host.field.set_selected_range({ start: 0, end: 6 });
  host.field.otherSelection = { start: 11, end: 15 };
  act(view, cx, chat.FIELD_ACTIONS.queueNext);
  assert.equal(cx.clipboard, "Hallo ");
  assert.equal(host.field.value(), "Welt Ende", "with several cursors it cuts only what it copied");
});

test("where herdr dropped the field's keys after a Ctrl+X, the field's own Enter still queues", async () => {
  const { view, cx, host } = await liveChat();
  act(view, cx, chat.FIELD_ACTIONS.queueNext);
  host.field.type(WAITING_MESSAGE.text, cx);
  assert.equal(fieldKey(view, cx, "on_key_down", "enter"), false);
  host.field.enter(cx);
  await settle();
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text, body.lane]), [["/send", WAITING_MESSAGE.text, "queue"]]);
  assert.equal(armedLine(view), null);
});

test("Alt+Enter, pi's key, queues the message too, with no timing to keep", async () => {
  const { view, cx, host } = await liveChat();
  assert.deepEqual(chat.FIELD_KEYS.find((k) => k.keystroke === "alt-enter"), { keystroke: "alt-enter", action: chat.FIELD_ACTIONS.queue, context: `${chat.FIELD_CONTEXT} > Input` });
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.queue);
  await settle();
  assert.deepEqual(posted(host), [["/send", { ...SENT_MESSAGES.steps.queue.asked.body, id: lastSentId(host) }]]);
});

test("Ctrl+Enter sends now: the queued messages leave campfire-claude's queue, Escape stops the running answer, and once the session is idle their texts and the field's go to it together, one message", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  assert.deepEqual(chat.FIELD_KEYS.find((k) => k.action === chat.FIELD_ACTIONS.sendNow), { keystroke: "ctrl-enter", action: "campfire_send_now", context: "CampfireField > Input" });
  await polled(live, SENT_MESSAGES.served.queued);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  assert.equal(host.field.value(), "");
  assert.deepEqual(pressedKeys(host), [], "no Escape before the discard is answered");
  await answerAt(host, "/discard");
  assert.equal(byId(view.render(), `campfire-message-${WAITING_MESSAGE.id}`), null);
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  assert.ok(!posted(host).some(([path]) => path === "/send"), "the message waits until the answer has stopped");
  await wentIdle(host, cx);
  assert.deepEqual(posted(host).map(([path, body]) => (path === "/send" ? [path, body.text, body.lane] : [path, body])), [
    ["/discard", { id: WAITING_MESSAGE.id }],
    ["/send", `${WAITING_MESSAGE.text}\n\n${SENT_MESSAGE.text}`, "queue"],
  ]);
});

test("Ctrl+Enter in an empty field sends the queued messages now, together, once the running answer stops", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  await polled(live, SENT_MESSAGES.served.queued);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  await answerAt(host, "/discard");
  await wentIdle(host, cx);
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text, body.lane]), [["/discard", undefined, undefined], ["/send", WAITING_MESSAGE.text, "queue"]]);
});

test("Ctrl+Enter leaves out of what it sends a queued message the session took before campfire-claude could take it out", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  await polled(live, SENT_MESSAGES.served.queued);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  await answerAt(host, "/discard", ok(JSON.stringify({ went: true })));
  await wentIdle(host, cx);
  const [path, body] = posted(host).at(-1);
  assert.deepEqual([path, body.text, body.lane], ["/send", SENT_MESSAGE.text, "queue"]);
});

test("a discard for Ctrl+Enter the helper process refuses is named above the field, and that message stays out of what is sent", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  await polled(live, SENT_MESSAGES.served.queued);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  await answerAt(host, "/discard", { status: 504, body: JSON.stringify({ error: "campfire-claude hat nicht geantwortet" }) });
  await wentIdle(host, cx);
  const [path, body] = posted(host).at(-1);
  assert.deepEqual([path, body.text, body.lane], ["/send", SENT_MESSAGE.text, "queue"]);
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Nicht aus der Warteschlange genommen: campfire-claude hat nicht geantwortet");
});

test("where herdr cannot press Escape in the terminal, Ctrl+Enter's stop goes to campfire-claude; one the helper process refuses is named above the field, and the field's text still goes to the queue lane", async () => {
  const { view, cx, host } = await liveChat();
  host.hcAnswer = (args) => (args[0] === "keys" ? { code: 1, stdout: "", stderr: "no such terminal" } : undefined);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  await answerAt(host, "/stop", { status: 404, body: JSON.stringify({ error: "not found" }) });
  await answerAt(host, "/send");
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text, body.lane]), [["/stop", undefined, undefined], ["/send", SENT_MESSAGE.text, "queue"]]);
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Die Antwort hält nicht an: not found");
});

test("Ctrl+Enter while no answer runs sends the field's text at once and stops nothing", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text, body.lane]), [["/send", SENT_MESSAGE.text, "queue"]]);
});

test('while the session works "Stop" stands beside the field in place of "Senden" and ends the running answer with Escape in the terminal, as the person\'s own Stop; idle, "Senden" sends', async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  assert.equal(byId(view.render(), "campfire-send"), null);
  assert.deepEqual(byId(view.render(), "campfire-stop").with.accessibility_label, [chat.FIELD_TEXT.stop]);
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  assert.deepEqual(posted(host), []);
  await wentIdle(host, cx);
  assert.equal(byId(view.render(), "campfire-field-problem"), null);
  await host.answer(ok(JSON.stringify(SENT_MESSAGES.served.stopped)));
  assert.equal(byId(view.render(), "campfire-stop"), null);
  host.field.type(SENT_MESSAGE.text, cx);
  click(view, cx, "campfire-send");
  await settle();
  assert.deepEqual(posted(host).at(-1)[1].text, SENT_MESSAGE.text);
  assert.equal(host.field.value(), "");
});

test('"Stop" stands beside the field also while the session waits on the person, as on a permission prompt', async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  await polled(live, { ...LIVE_ANSWER.served.thinking, live: { ...LIVE_ANSWER.served.thinking.live, state: "waiting" } }, false);
  assert.equal(byId(view.render(), "campfire-send"), null);
  host.agentList = [{ address: TERM, status: "blocked" }];
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  assert.deepEqual(posted(host), []);
});

test('"Stop" stands beside the field also while herdr reports the terminal working or waiting on the person with no answer running, as when a Code Mode script that outlived its turn asks a question; it presses Escape there', async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  assert.equal(byId(view.render(), "campfire-stop"), null);
  for (const status of ["working", "blocked"]) {
    host.agentList = [{ address: TERM, status }];
    assert.ok(byId(view.render(), "campfire-stop"), status);
    assert.equal(byId(view.render(), "campfire-send"), null);
  }
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  assert.deepEqual(posted(host), []);
  await wentIdle(host, cx);
  assert.equal(byId(view.render(), "campfire-stop"), null);
  assert.equal(byId(view.render(), "campfire-field-problem"), null);
});

test("Ctrl+Enter stops by the stop button's rule: also while herdr reports the terminal working with no answer running, and sends once it is idle", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  host.agentList = [{ address: TERM, status: "working" }];
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  assert.deepEqual(posted(host), []);
  await wentIdle(host, cx);
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text, body.lane]), [["/send", SENT_MESSAGE.text, "queue"]]);
});

test('"Stop" presses Escape only while herdr reports the terminal working or waiting on the person, never idle or done, where a second Escape opens Rewind or clears the prompt; there, while the helper process still sees an answer running, it ends it with $.turn.abort', async () => {
  const { view, cx, host } = await liveChat();
  for (const status of ["idle", "done"]) {
    host.agentList = [{ address: TERM, status }, { address: "t9", status: "working" }];
    click(view, cx, "campfire-stop");
    await settle();
  }
  assert.deepEqual(pressedKeys(host), []);
  assert.deepEqual(posted(host), [["/stop", {}], ["/stop", {}]]);
  host.agentList = [{ address: TERM, status: "working" }];
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
});

test('one Escape per press of "Stop": the next only a second after the last, whatever herdr reports meanwhile', async () => {
  const { view, cx, host } = await liveChat();
  const realNow = Date.now;
  let now = 50_000;
  Date.now = () => now;
  try {
    const press = async () => (click(view, cx, "campfire-stop"), await settle(), pressedKeys(host).length);
    host.agentList = [{ address: TERM, status: "working" }];
    assert.equal(await press(), 1);
    assert.equal(await press(), 1);
    host.agentList = [{ address: TERM, status: "blocked" }];
    assert.equal(await press(), 1);
    now += chat.STOP_REPEAT_MS - 1;
    assert.equal(await press(), 1);
    now += 1;
    assert.equal(await press(), 2);
  } finally {
    Date.now = realNow;
  }
});

test('an Escape after which herdr does not report the terminal idle within a few seconds shows that the answer did not stop', async () => {
  const { view, cx, host } = await liveChat();
  host.agentList = [{ address: TERM, status: "working" }];
  click(view, cx, "campfire-stop");
  await settle();
  for (let i = 1; i < chat.STOP_CHECKS; i++) await cx.wake();
  assert.equal(byId(view.render(), "campfire-field-problem"), null);
  await cx.wake();
  assert.equal(chat.STOP_CHECKS * chat.STOP_CHECK_MS, 3000);
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Die Antwort hält nicht an: die Sitzung arbeitet nach 3 s noch");
  assert.deepEqual(posted(host), []);
});

test("where herdr lists no agent for the terminal, the helper process decides: no answer running, no key; one that stops after the Escape leaves no line", async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  const told = [];
  const idle = new chat.Stopper({ terminal: TERM, tell: async (verb, body) => (told.push([verb, body]), { ok: true }) }, () => false);
  const stopped = idle.stop(cx);
  await settle();
  assert.deepEqual(pressedKeys(host), []);
  assert.deepEqual(await stopped, { ok: true });
  assert.deepEqual(told, []);
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(pressedKeys(host), [["keys", TERM, "esc"]]);
  await polled(live, SENT_MESSAGES.served.stopped, false);
  for (let i = 0; i < chat.STOP_CHECKS; i++) await cx.wake();
  assert.equal(byId(view.render(), "campfire-field-problem"), null);
  assert.deepEqual(posted(host), []);
});

test("a terminal herdr reports idle only during the last of the checks after an Escape leaves no line", async () => {
  const { view, cx, host } = await liveChat();
  host.agentList = [{ address: TERM, status: "working" }];
  click(view, cx, "campfire-stop");
  await settle();
  for (let i = 1; i < chat.STOP_CHECKS; i++) await cx.wake();
  await wentIdle(host, cx);
  assert.equal(byId(view.render(), "campfire-field-problem"), null);
});

test('where hc cannot press Escape, or the terminal is on another machine, "Stop" goes to campfire-claude, which ends the turn with $.turn.abort', async () => {
  const { view, cx, host } = await liveChat();
  host.hcAnswer = (args) => (args[0] === "keys" ? { code: 1, stdout: "", stderr: "no such terminal" } : undefined);
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(posted(host), [["/stop", {}]]);
  host.hcAnswer = (args) => {
    if (args[0] === "keys") throw new Error("hc is not installed");
  };
  click(view, cx, "campfire-stop");
  await settle();
  assert.deepEqual(posted(host), [["/stop", {}], ["/stop", {}]]);
  const told = [];
  const far = new chat.Stopper({ terminal: `laptop/${TERM}`, tell: async (verb, body) => (told.push([verb, body]), { ok: true }) }, () => true);
  assert.deepEqual(await far.stop(cx), { ok: true });
  assert.deepEqual(told, [["stop", {}]]);
  assert.equal(pressedKeys(host).length, 2);
});

test('where herdr lists no agent for the terminal, the helper process decides: while the session waits on the person with no answer running, as on a dialog of its own, "Senden" stays beside the field, and while campfire-claude is not connected no "Stop" shows; where herdr reports the terminal waiting, "Stop" stands there', async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, host } = live;
  const waiting = (served, more = {}) => ({ ...served, live: { ...served.live, state: "waiting", ...more } });
  await polled(live, waiting(SENT_MESSAGES.served.stopped), false);
  assert.equal(byId(view.render(), "campfire-stop"), null);
  assert.ok(byId(view.render(), "campfire-send"));
  await polled(live, waiting(LIVE_ANSWER.served.thinking), false);
  assert.ok(byId(view.render(), "campfire-stop"));
  await polled(live, waiting(LIVE_ANSWER.served.thinking, { connected: false }), false);
  assert.equal(byId(view.render(), "campfire-stop"), null);
  await polled(live, waiting(SENT_MESSAGES.served.stopped), false);
  host.agentList = [{ address: TERM, status: "blocked" }];
  assert.ok(byId(view.render(), "campfire-stop"));
  assert.equal(byId(view.render(), "campfire-send"), null);
});

test("the up arrow in the empty field brings back the person's last message, again the one before, and down the later ones and the empty field; commands are left out, and an edited message moves the cursor again", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.sentSaved);
  const recall = `${chat.FIELD_CONTEXT} ${chat.RECALL_CONTEXT}`;
  assert.equal(fieldContext(view), recall);
  assert.deepEqual(chat.FIELD_KEYS.filter((k) => k.context === `${chat.RECALL_CONTEXT} > Input`).map((k) => k.keystroke), ["up", "down"]);
  act(view, cx, chat.FIELD_ACTIONS.older);
  assert.equal(host.field.value(), SENT_MESSAGE.text);
  assert.deepEqual(host.field.selected_range(), { start: SENT_MESSAGE.text.length, end: SENT_MESSAGE.text.length });
  assert.equal(fieldContext(view), recall);
  act(view, cx, chat.FIELD_ACTIONS.older);
  assert.equal(host.field.value(), WAITING_MESSAGE.text);
  act(view, cx, chat.FIELD_ACTIONS.older);
  act(view, cx, chat.FIELD_ACTIONS.older);
  assert.equal(host.field.value(), SAVED_CONVERSATION.conversation.rows[4].text, "past the commands, to the message before them");
  act(view, cx, chat.FIELD_ACTIONS.older);
  act(view, cx, chat.FIELD_ACTIONS.older);
  assert.equal(host.field.value(), SAVED_CONVERSATION.conversation.rows[0].text, "the first message stays");
  act(view, cx, chat.FIELD_ACTIONS.newer);
  assert.equal(host.field.value(), SAVED_CONVERSATION.conversation.rows[4].text);
  host.field.type(`${host.field.value()}!`, cx);
  assert.equal(fieldContext(view), chat.FIELD_CONTEXT, "edited: the arrows move the cursor");
  host.field.type("", cx);
  act(view, cx, chat.FIELD_ACTIONS.older);
  act(view, cx, chat.FIELD_ACTIONS.newer);
  assert.equal(host.field.value(), "");
  assert.deepEqual(chat.historyOf([{ kind: "user", text: "/clear", command: true }, { kind: "user", text: "! ls", command: true }, { kind: "user", text: "Hallo" }, { kind: "user", text: "Hallo" }, { kind: "answer", text: "Hi" }]), ["Hallo"]);
});

test("Esc in the field gives the conversation the keyboard, where the arrow keys, Page Up and Down, Home and End scroll it; up leaves the end, so new text does not pull it back", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  measureAll(view, cx, () => 40);
  assert.deepEqual(chat.FIELD_KEYS.find((k) => k.keystroke === "escape"), { keystroke: "escape", action: chat.FIELD_ACTIONS.leave, context: `${chat.FIELD_CONTEXT} > Input` });
  act(view, cx, chat.FIELD_ACTIONS.leave);
  assert.equal(host.keyboard, "list");
  const rows = SENT_MESSAGES.served.stopped.rows.length;
  Object.assign(host.scroll, { viewport: 200, content: rows * 52, y: rows * 52 - 200 });
  const list = byId(view.render(), "campfire-list");
  assert.ok(list.with.track_focus);
  const key = (k, modifiers = {}) => {
    const stopped = cx.stopped;
    cx.call((own) => list.with.on_key_down[0]({ key: k, modifiers }, own));
    return cx.stopped > stopped;
  };
  const at = Math.floor(host.scroll.y / 52);
  assert.ok(key("up"));
  assert.deepEqual(host.scrolledTo.at(-1), [at, "top"], "the item cut at the top comes whole");
  assert.equal(view.follow, false);
  const bottomBefore = host.scrolledToBottom;
  await cx.tick();
  assert.ok(view.render());
  assert.equal(view.follow, false, "still at the end until herdr has scrolled up, the list does not follow");
  assert.equal(host.scrolledToBottom, bottomBefore);
  assert.ok(key("pageup"));
  assert.deepEqual(host.scrolledTo.at(-1), [Math.floor((host.scroll.y - 200) / 52), "top"]);
  assert.ok(key("home"));
  assert.deepEqual(host.scrolledTo.at(-1), [0, "top"]);
  const bottom = host.scrolledToBottom;
  assert.ok(key("end"));
  assert.equal(host.scrolledToBottom, bottom + 1);
  assert.equal(view.follow, true);
  assert.ok(!key("a"), "other keys go on to herdr");
  assert.ok(!key("up", { control: true }));
});

test("when herdr gives the chat's pane the keyboard, the field takes it", async () => {
  const { host } = await liveChat();
  assert.notEqual(host.keyboard, "field");
  await host.command("focus");
  assert.equal(host.keyboard, "field");
  assert.ok(JSON.parse(readFileSync(join(repo, "mods/campfire/mod.json"), "utf8")).focusable, "herdr hands focus only to a focusable mod");
});

test("when the chat's pane gets the keyboard without a word from herdr, as the swap's pane.focus or a click on its tab gives it, the field takes it, once each time", async () => {
  const { view, cx, host } = await liveChat({ focus: { pane: "p-other", terminal: "t9" } });
  const looked = async () => (view.render(), await cx.fire());
  await looked();
  assert.equal(view.pair.pane, "p-chat");
  assert.notEqual(host.keyboard, "field");
  host.focus = { pane: "p-chat", terminal: null };
  await looked();
  assert.equal(host.keyboard, "field");
  act(view, cx, chat.FIELD_ACTIONS.leave);
  await looked();
  assert.equal(host.keyboard, "list", "the pane keeps the keyboard: the field does not take it back");
  host.focus = { pane: "p-other", terminal: "t9" };
  await looked();
  host.focus = { pane: "p-chat", terminal: null };
  await looked();
  assert.equal(host.keyboard, "field");
});

test("a chat that had the keyboard when it left the screen, hidden by the swap or behind another tab, where herdr draws it no more, gives it to the field again when it comes back", async () => {
  const { view, cx, host } = await liveChat({ focus: { pane: "p-chat", terminal: null } });
  const looked = async () => (view.render(), await cx.fire());
  await looked();
  assert.equal(host.keyboard, "field");
  host.focus = { pane: "p-term", terminal: TERM };
  host.keyboard = "terminal";
  await cx.tick();
  host.focus = { pane: "p-chat", terminal: null };
  await looked();
  assert.equal(host.keyboard, "field");
});

test("a chat that opens with the keyboard in its pane gives it to the field once the conversation is there; a new helper process later does not take it from the conversation", async () => {
  const { view, cx, host } = await openChat({ focus: { pane: "p-chat", terminal: null } });
  const looked = async () => (view.render(), await cx.fire());
  await looked();
  assert.notEqual(host.keyboard, "field");
  await host.answer(ok(JSON.stringify(SENT_MESSAGES.served.stopped)));
  await looked();
  assert.equal(host.keyboard, "field");
  act(view, cx, chat.FIELD_ACTIONS.leave);
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  await looked();
  const load = host.calls.find((c) => !c.done && c.url.startsWith(OTHER.split("#")[0]));
  load.done = true;
  load.resolve({ status: 200, ok: true, url: load.url, text: async () => JSON.stringify(SENT_MESSAGES.served.stopped) });
  await settle();
  await looked();
  assert.equal(host.keyboard, "list");
});

test('"Jetzt senden" for a waiting message the helper process refuses leaves that message waiting above the field, once, and names why', async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  const { id } = WAITING_MESSAGE;
  await polled(live, SENT_MESSAGES.served.queued);
  click(view, cx, `campfire-message-${id}-send`);
  await settle();
  await answerAt(host, "/send", { status: 409, body: JSON.stringify({ error: "sie ist schon gesendet" }) });
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Nicht jetzt gesendet: sie ist schon gesendet");
  assert.equal(findAll(view.render(), (e) => /^campfire-message-[^-]+$/.test(e.with.id?.[0] ?? "")).length, 1);
  assert.equal(textOf(byId(view.render(), `campfire-message-${id}`)), `Wartet${WAITING_MESSAGE.text}Jetzt sendenZurück ins FeldVerwerfen`);
  assert.ok(!shown(view).includes(WAITING_MESSAGE.text));
});

test('a message the helper process could not send shows its reason above the field, and "Jetzt senden" sends it again under its id to the steer lane; so does one whose sending failed in the chat', async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  const id = lastSentId(host);
  await host.answer({ status: 409, body: JSON.stringify({ error: "der Helper-Prozess ist beschäftigt" }) });
  assert.ok(!shown(view).includes(SENT_MESSAGE.text));
  assert.equal(textOf(byId(view.render(), `campfire-message-${id}`)), `Nicht gesendet: der Helper-Prozess ist beschäftigt${SENT_MESSAGE.text.split("\n")[0]}Jetzt sendenZurück ins FeldVerwerfen`);
  await host.answer(ok(JSON.stringify(SENT_MESSAGES.served.stopped)));
  click(view, cx, `campfire-message-${id}-send`);
  await settle();
  assert.deepEqual(posted(host).at(-1), ["/send", { id, text: SENT_MESSAGE.text, lane: "steer" }]);
  await host.answer(ok("{}"));
  const failed = withMessages(SENT_MESSAGES.served.stopped, [{ id, text: SENT_MESSAGE.text, state: "failed", reason: "a hook refused it" }, { id: 7 }, { id: "x", text: "y", state: "failed" }]);
  await host.answer(ok(JSON.stringify(failed)));
  assert.equal(findAll(view.render(), (e) => /^campfire-message-[^-]+$/.test(e.with.id?.[0] ?? "")).length, 1, "a message without its id, text or reason is not drawn");
  assert.match(textOf(byId(view.render(), `campfire-message-${id}`)), /^Nicht gesendet: a hook refused it/);
  click(view, cx, `campfire-message-${id}-send`);
  await settle();
  assert.deepEqual(posted(host).at(-1), ["/send", { id, text: SENT_MESSAGE.text, lane: "steer" }]);
});

test('"Zurück ins Feld" takes a queued or failed message out of what campfire-claude holds and puts its text into the field, before what the field holds; "Verwerfen" takes it out and drops it; one the helper process does not give up stays, with the reason', async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  const other = { id: "m-other", text: "Noch etwas.", state: "failed", reason: "a hook refused it" };
  await polled(live, withMessages(SENT_MESSAGES.served.queued, [...SENT_MESSAGES.served.queued.live.messages, other]));
  host.field.type("Angefangen", cx);
  click(view, cx, `campfire-message-${WAITING_MESSAGE.id}-take-back`);
  await settle();
  assert.deepEqual(posted(host).at(-1), ["/take-back", { id: WAITING_MESSAGE.id }]);
  await answerAt(host, "/take-back");
  assert.equal(host.field.value(), `${WAITING_MESSAGE.text}\n\nAngefangen`);
  assert.equal(byId(view.render(), `campfire-message-${WAITING_MESSAGE.id}`), null);
  click(view, cx, `campfire-message-${other.id}-discard`);
  await settle();
  assert.deepEqual(posted(host).at(-1), ["/discard", { id: other.id }]);
  await answerAt(host, "/discard", { status: 409, body: JSON.stringify({ error: "der Helper-Prozess hält sie nicht" }) });
  assert.ok(byId(view.render(), `campfire-message-${other.id}`));
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Nicht aus der Warteschlange genommen: der Helper-Prozess hält sie nicht");
  click(view, cx, `campfire-message-${other.id}-discard`);
  await settle();
  await answerAt(host, "/discard");
  assert.equal(byId(view.render(), `campfire-message-${other.id}`), null);
  assert.equal(host.field.value(), `${WAITING_MESSAGE.text}\n\nAngefangen`);
});

test('"Zurück ins Feld" for a waiting message the session took meanwhile puts nothing back into the field: the chat says it went, and shows it as sent, once', async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  const { id } = WAITING_MESSAGE;
  await polled(live, SENT_MESSAGES.served.queued);
  host.field.type("Angefangen", cx);
  click(view, cx, `campfire-message-${id}-take-back`);
  await settle();
  await answerAt(host, "/take-back", ok(JSON.stringify({ went: true })));
  assert.equal(host.field.value(), "Angefangen");
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Schon an Claude Code gesendet.");
  await polled(live, withId(SENT_MESSAGES.served.steered, WAITING_MESSAGE.id, id));
  assert.equal(byId(view.render(), `campfire-message-${id}`), null);
  assert.equal(shown(view).filter((s) => s === WAITING_MESSAGE.text).length, 1);
  assert.deepEqual(posted(host).map(([path]) => path), ["/take-back"]);
});

test('a message whose sending failed in the chat goes back into the field with "Zurück ins Feld", or is dropped with "Verwerfen", without asking the helper process', async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  const failSending = async (text) => {
    host.field.type(text, cx);
    act(view, cx, chat.FIELD_ACTIONS.send);
    await settle();
    await answerAt(host, "/send", { status: 409, body: JSON.stringify({ error: "der Helper-Prozess ist beschäftigt" }) });
    return lastSentId(host);
  };
  const kept = await failSending(SENT_MESSAGE.text);
  const dropped = await failSending(WAITING_MESSAGE.text);
  const sends = posted(host).length;
  click(view, cx, `campfire-message-${dropped}-discard`);
  click(view, cx, `campfire-message-${kept}-take-back`);
  await settle();
  assert.equal(posted(host).length, sends);
  assert.equal(host.field.value(), SENT_MESSAGE.text);
  for (const id of [kept, dropped]) assert.equal(byId(view.render(), `campfire-message-${id}`), null);
});

test('the chat offers only the verbs and lanes the helper process names: without any, no field, no "Senden" and no "Stop"; without the queue lane, Alt+Enter sends nothing and Ctrl+X promises no queueing; without stop, Ctrl+Enter sends nothing; without the steer lane, Enter sends nothing and a waiting message has no "Jetzt senden"', async () => {
  const { capabilities, ...bare } = LIVE_ANSWER.served.thinking;
  assert.ok(capabilities);
  const live = await liveChat({}, bare);
  const { view, cx, host } = live;
  for (const id of ["campfire-field", "campfire-send", "campfire-stop"]) assert.equal(byId(view.render(), id), null, id);
  await polled(live, { ...SENT_MESSAGES.served.queued, capabilities: { verbs: ["send"], lanes: ["steer"] } });
  assert.equal(byId(view.render(), "campfire-stop"), null);
  assert.ok(byId(view.render(), "campfire-send"));
  assert.equal(textOf(byId(view.render(), `campfire-message-${WAITING_MESSAGE.id}`)), `Wartet${WAITING_MESSAGE.text}Jetzt senden`);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.queue);
  act(view, cx, chat.FIELD_ACTIONS.queueNext);
  assert.equal(armedLine(view), null, "no line promising a queue the helper does not offer");
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  assert.deepEqual(posted(host), []);
  assert.equal(host.field.value(), SENT_MESSAGE.text);
  await polled(live, { ...SENT_MESSAGES.served.queued, capabilities: { verbs: ["send", "take-back", "discard"], lanes: ["queue"] } });
  assert.equal(textOf(byId(view.render(), `campfire-message-${WAITING_MESSAGE.id}`)), `Wartet${WAITING_MESSAGE.text}Zurück ins FeldVerwerfen`);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(posted(host), []);
  assert.equal(host.field.value(), SENT_MESSAGE.text);
});

test("a message the chat put back into the field when the terminal's helper process changed, which the new one serves as returned, is not put back twice", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.queue);
  await settle();
  const id = lastSentId(host);
  host.field.type("Angefangen", cx);
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  const load = host.calls.find((c) => !c.done && c.url.startsWith(OTHER.split("#")[0]));
  load.done = true;
  load.resolve({ status: 200, ok: true, url: load.url, text: async () => JSON.stringify(withMessages(SENT_MESSAGES.served.stopped, [{ id, text: WAITING_MESSAGE.text, state: "returned" }])) });
  await settle();
  assert.equal(host.field.value(), `${WAITING_MESSAGE.text}\n\nAngefangen`);
  assert.deepEqual(host.calls.filter((c) => c.options?.method === "POST").map((c) => c.url), [`${ORIGIN}/send`, `${OTHER.split("#")[0]}/take-back`]);
});

test("messages campfire-claude returns when the terminal's conversation changes come back into the field once, before what it holds, and the chat takes them back from the helper process", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  host.field.type("Angefangen", cx);
  const returned = withMessages(SENT_MESSAGES.served.stopped, [{ ...WAITING_MESSAGE, state: "returned" }]);
  await polled(live, returned, false);
  assert.equal(host.field.value(), `${WAITING_MESSAGE.text}\n\nAngefangen`);
  assert.equal(byId(view.render(), `campfire-message-${WAITING_MESSAGE.id}`), null);
  assert.deepEqual(posted(host), [["/take-back", { id: WAITING_MESSAGE.id }]]);
  await answerAt(host, "/take-back");
  await polled(live, returned, false);
  assert.equal(host.field.value(), `${WAITING_MESSAGE.text}\n\nAngefangen`);
  assert.equal(posted(host).length, 1);
});

test("without campfire-claude the field sends nothing, says why, and keeps its text", async () => {
  const { view, cx, host } = await loadedChat();
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(posted(host), []);
  assert.equal(host.field.value(), SENT_MESSAGE.text);
  assert.equal(textOf(byId(view.render(), "campfire-field-problem")), "Nicht gesendet: campfire-claude meldet sich nicht");
});

test("the field stands only below a conversation: not without a terminal or a helper process, nor while it loads", async () => {
  const { view, host } = await openChat();
  assert.equal(byId(view.render(), "campfire-field"), null, "loading");
  await host.answer(ok(JSON.stringify(SAVED_CONVERSATION.conversation)));
  assert.ok(byId(view.render(), "campfire-field"));
  const none = await openChat({ labels: {} });
  assert.equal(byId(none.view.render(), "campfire-field"), null);
});

test("a message the helper process serves to a poll that started before it took the message shows once", async () => {
  const { view, cx, host } = await liveChat();
  host.field.type(WAITING_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  const id = lastSentId(host);
  await cx.fire();
  await host.answer(ok("{}"));
  await host.answer(ok(JSON.stringify(withId(SENT_MESSAGES.served.sending, WAITING_MESSAGE.id, id))));
  assert.equal(shown(view).filter((s) => s === WAITING_MESSAGE.text).length, 1);
});

test("Enter in a field of only blanks and line breaks sends nothing and keeps the text", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  host.field.type("  \n ", cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(posted(host), []);
  assert.equal(host.field.value(), "  \n ");
});

test("a stop campfire-claude could not carry out shows its reason above the field", async () => {
  const live = await liveChat();
  const { view } = live;
  const reason = "campfire-claude kennt die laufende Antwort nicht";
  await polled(live, { ...LIVE_ANSWER.served.thinking, live: { ...LIVE_ANSWER.served.thinking.live, unstopped: reason } });
  assert.equal(textOf(byId(view.render(), "campfire-field-unstopped")), `Die Antwort hält nicht an: ${reason}`);
  await polled(live, LIVE_ANSWER.served.thinking);
  assert.equal(byId(view.render(), "campfire-field-unstopped"), null);
});

test("when the terminal's helper process changes, the messages the old one did not take or could not send go back in the field, not to the new one", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  const failed = { id: "m-failed", text: "Nicht angekommen.", state: "failed", reason: "a hook refused it" };
  await polled(live, { ...SENT_MESSAGES.served.stopped, live: { ...SENT_MESSAGES.served.stopped.live, messages: [failed] } }, false);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  const load = host.calls.find((c) => !c.done && c.url.startsWith(OTHER.split("#")[0]));
  load.done = true;
  load.resolve({ status: 200, ok: true, url: load.url, text: async () => JSON.stringify(SENT_MESSAGES.served.stopped) });
  await settle();
  assert.equal(host.field.value(), `${failed.text}\n\n${SENT_MESSAGE.text}`);
  assert.equal(byId(view.render(), `campfire-message-${failed.id}`), null);
  assert.deepEqual(posted(host).map(([path]) => path), ["/send"]);
});

test("keys herdr did not bind are named above the field until they are bound, whatever is sent meanwhile", async () => {
  let missing = 1;
  const live = await liveChat({ cx: { bindKeys: (bindings) => bindings.length - missing } }, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  const unbound = "Enter, Strg+X, Alt+Enter, Strg+Enter, Esc und die Pfeiltasten im Textfeld sind nicht gebunden: 6 von 7 gebunden";
  assert.equal(textOf(byId(view.render(), "campfire-field-keys")), unbound);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  await host.answer(ok("{}"));
  assert.equal(textOf(byId(view.render(), "campfire-field-keys")), unbound);
  missing = 0;
  host.field.type(WAITING_MESSAGE.text, cx);
  host.field.enter(cx);
  await settle();
  assert.equal(byId(view.render(), "campfire-field-keys"), null);
});

test("when the terminal's helper process changes, a message the old one took stays out of the field: campfire-claude has it", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  const failed = { id: "m-failed", text: "Nicht angekommen.", state: "failed", reason: "a hook refused it" };
  await polled(live, { ...SENT_MESSAGES.served.stopped, live: { ...SENT_MESSAGES.served.stopped.live, messages: [failed] } }, false);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  const send = host.calls.find((c) => !c.done && c.url.endsWith("/send"));
  send.done = true;
  send.resolve({ status: 200, ok: true, url: send.url, text: async () => "{}" });
  await settle();
  host.terminalList[0].labels[LABEL] = OTHER;
  await cx.tick();
  const load = host.calls.find((c) => !c.done && c.url.startsWith(OTHER.split("#")[0]));
  load.done = true;
  load.resolve({ status: 200, ok: true, url: load.url, text: async () => JSON.stringify(SENT_MESSAGES.served.stopped) });
  await settle();
  assert.equal(host.field.value(), failed.text);
});

test("a message of the person's that starts with a slash but is no command is brought back by the up arrow", async () => {
  const typed = { id: "u-etc", kind: "user", text: "/etc/hosts ist leer" };
  const served = SENT_MESSAGES.served.sentSaved;
  const { view, cx, host } = await liveChat({}, { ...served, rows: [...served.rows, typed] });
  act(view, cx, chat.FIELD_ACTIONS.older);
  assert.equal(host.field.value(), typed.text);
  assert.deepEqual(chat.historyOf([typed, { kind: "user", text: "/clear", command: true }]), [typed.text]);
});


const { command: COMMAND, folder: FOLDER, plain: PLAIN, replace: REPLACE, other: OTHER_TOOL } = APPROVALS;
// The chat's clock, moved on as a person's pause before a key is.
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const approvalBox = (view) => byId(view.render(), "campfire-approval");
// A key on the approval, pressed once it has stood long enough to be read unless `atOnce`; whether it stopped there.
const approvalKey = (view, cx, key, { atOnce = false, held = false, modifiers = {} } = {}) => {
  if (!atOnce) skew += chat.APPROVAL_ARM_MS;
  const stopped = cx.stopped;
  cx.call((own) => approvalBox(view).with.on_key_down[0]({ key, keystroke: key, modifiers, is_held: held }, own));
  return cx.stopped > stopped;
};
const openWith = (approvals, more = {}) => ({ ...APPROVALS.open, live: { ...APPROVALS.open.live, approvals }, ...more });
const replies = (host) => posted(host).filter(([path]) => path === "/reply").map(([, body]) => body);

test("an open approval stands above the text field with its tool, command and description, the question, and its answers numbered, the second naming the rule it applies; of several the oldest shows, with its place among them; a chat that connects while it is open shows it", async () => {
  const { view } = await liveChat({}, APPROVALS.open);
  const box = byId(byId(view.render(), "campfire-bottom"), "campfire-approval");
  assert.ok(box, "above the text field, not in the conversation");
  assert.equal(textOf(byId(box, "campfire-approval-head")), "AnfrageBash1 von 2");
  assert.equal(textOf(byId(box, "campfire-approval-command")), COMMAND.served.command);
  assert.equal(textOf(byId(box, "campfire-approval-description")), COMMAND.served.description);
  assert.equal(textOf(byId(box, "campfire-approval-question")), "Möchtest du fortfahren?");
  assert.deepEqual(["once", "always", "reject"].map((c) => textOf(byId(box, `campfire-approval-${c}`))), [
    "1Ja",
    "2Ja, und nicht mehr fragen bei: git tag * (für dieses Projekt)",
    "3Nein",
  ]);
  assert.ok(!shown(view).some((s) => s.includes(COMMAND.served.command)));
});

test("a request without a suggested rule offers no second answer, also where a helper process names it: yes is 1, no is 2", async () => {
  const { view, cx, host } = await liveChat({}, openWith([{ ...PLAIN.served, choices: ["once", "always", "reject"] }]));
  assert.equal(byId(approvalBox(view), "campfire-approval-always"), null);
  assert.equal(textOf(byId(approvalBox(view), "campfire-approval-reject")), "2Nein");
  approvalKey(view, cx, "2");
  await settle();
  assert.deepEqual(replies(host), [PLAIN.replies.reject]);
});

test("a request shows all it would allow: the file an edit changes with its old and new text in full below it, each under its field's name, cutting nothing; another tool's whole input", async () => {
  const { view } = await liveChat({}, openWith([REPLACE.served]));
  const input = byId(approvalBox(view), `campfire-approval-input-${REPLACE.served.id}`);
  assert.equal(textOf(byId(input, "campfire-approval-command")), REPLACE.served.command);
  assert.deepEqual(REPLACE.served.fields.map((_, i) => byId(input, `campfire-approval-field-${i}`).kids.map(textOf)), REPLACE.served.fields.map(({ name, text }) => [name, text]));
  assert.deepEqual(findAll(input, (e) => "truncate" in e.with || "line_clamp" in e.with), []);
  const other = await liveChat({}, openWith([OTHER_TOOL.served]));
  assert.equal(textOf(byId(byId(approvalBox(other.view), `campfire-approval-input-${OTHER_TOOL.served.id}`), "campfire-approval-command")), OTHER_TOOL.served.command);
  assert.equal(byId(approvalBox(other.view), "campfire-approval-field-0"), null);
});

test("a long input scrolls in an area of its own, at most APPROVAL_INPUT_HEIGHT high, that scrolls itself as herdr's plain areas do, with a bar of its name; the next request's area is another, so it opens at its top", async () => {
  const { view, cx } = await liveChat({}, APPROVALS.open);
  const areaOf = (box, approval) => byId(box, `campfire-approval-input-${approval.id}`);
  const barsOf = (box) => findAll(box, (e) => e.kind === "scrollbar");
  const box = approvalBox(view);
  const area = areaOf(box, COMMAND.served);
  assert.deepEqual([area.with.max_h, area.with.overflow_y_scroll, area.with.overflow_y_scrollbar], [[chat.APPROVAL_INPUT_HEIGHT], [], undefined], "not overflow_y_scrollbar, whose inner area max_h does not bound");
  assert.deepEqual(area.kids.map((k) => k.with.flex_none), area.kids.map(() => []), "nothing in it shrinks to fit");
  const edited = areaOf(approvalBox((await liveChat({}, openWith([REPLACE.served]))).view), REPLACE.served);
  assert.deepEqual([edited.kids.length > 2, edited.kids.map((k) => k.with.flex_none)], [true, edited.kids.map(() => [])], "nor does a field's row");
  const frame = find(box, (e) => e.kids.includes(area));
  assert.deepEqual([frame.with.relative, barsOf(box).map((b) => [b.listId, b.with.absolute, b.with.inset_0, frame.kids.includes(b)])], [[], [[`campfire-approval-input-${COMMAND.served.id}`, [], [], true]]]);
  approvalKey(view, cx, "1");
  await settle();
  const next = approvalBox(view);
  assert.equal(areaOf(next, COMMAND.served), null);
  assert.ok(areaOf(next, FOLDER.served), "the next request's area, under its own name");
  assert.deepEqual(barsOf(next).map((b) => b.listId), [`campfire-approval-input-${FOLDER.served.id}`]);
});

test("a request the chat cannot read in full, or with no answer it offers, is not drawn", async () => {
  for (const broken of [{ ...REPLACE.served, fields: "old_string" }, { ...REPLACE.served, fields: [{ name: "old_string" }] }, { ...PLAIN.served, choices: ["always"] }, { ...PLAIN.served, command: 1 }]) {
    const { view } = await liveChat({}, openWith([broken]));
    assert.equal(approvalBox(view), null, JSON.stringify(broken));
  }
});

test("a sub-agent's request names the agent", async () => {
  const { view } = await liveChat({}, openWith([FOLDER.served]));
  assert.equal(textOf(byId(approvalBox(view), "campfire-approval-head")), "AnfrageBash · vom Agenten Tests prüfen (general-purpose)");
});

test("the number keys answer a request, as do the arrow keys and Enter, a click, and Esc, which refuses; each answer goes to the helper process as its choice; a key held with a modifier goes on to herdr", async () => {
  for (const [how, choice] of [["1", "once"], ["2", "always"], ["3", "reject"], ["down down enter", "reject"], ["down up enter", "once"], ["click", "always"], ["escape", "reject"]]) {
    const { view, cx, host } = await liveChat({}, openWith([COMMAND.served]));
    assert.ok(!approvalKey(view, cx, "a"), "other keys go on to herdr");
    assert.ok(!approvalKey(view, cx, "4"), "a number it does not offer");
    for (const modifier of ["control", "alt", "platform", "shift"]) {
      for (const key of ["1", "enter"]) assert.ok(!approvalKey(view, cx, key, { modifiers: { [modifier]: true } }), `${modifier}+${key} goes on to herdr`);
    }
    await settle();
    assert.deepEqual(replies(host), [], "no answer from a key with a modifier");
    if (how === "click") click(view, cx, "campfire-approval-always");
    else for (const key of how.split(" ")) assert.ok(approvalKey(view, cx, key), `${key} is the approval's`);
    await settle();
    assert.deepEqual(replies(host), [COMMAND.replies[choice]], how);
    assert.equal(approvalBox(view), null, "it leaves once answered");
  }
});

test("a key in the first half second a request shows, as one meant for the text field or the request before, answers nothing, nor does a held key; a click answers at once", async () => {
  const { view, cx, host } = await liveChat({}, APPROVALS.open);
  assert.ok(approvalKey(view, cx, "1", { atOnce: true }), "the approval's key stops there");
  await settle();
  assert.deepEqual(replies(host), [], "just arrived");
  assert.ok(approvalKey(view, cx, "enter", { held: true }));
  await settle();
  assert.deepEqual(replies(host), [], "a key held down");
  approvalKey(view, cx, "1");
  await settle();
  assert.deepEqual(replies(host), [COMMAND.replies.once]);
  approvalKey(view, cx, "1", { atOnce: true });
  await settle();
  assert.deepEqual(replies(host), [COMMAND.replies.once], "the next request just came");
  click(view, cx, "campfire-approval-reject");
  await settle();
  assert.deepEqual(replies(host), [COMMAND.replies.once, FOLDER.replies.reject]);
});

test("j and k, and Ctrl+N, Ctrl+P, Ctrl+J and Ctrl+K, move the selection as the arrow keys do; Ctrl with any other key, and these with any other modifier, go on to herdr", async () => {
  const control = { control: true };
  for (const [how, choice] of [["j j enter", "reject"], ["j k enter", "once"], ["^n ^n enter", "reject"], ["^n ^p enter", "once"], ["down ^n k enter", "always"], ["k ^p enter", "once"], ["^j ^j enter", "reject"], ["^j ^k enter", "once"], ["^j ^n ^k enter", "always"]]) {
    const { view, cx, host } = await liveChat({}, openWith([COMMAND.served]));
    for (const [key, modifiers] of [["j", { shift: true }], ["k", { alt: true }], ["j", { platform: true }], ["n", { control: true, shift: true }], ["p", { control: true, alt: true }], ["j", { control: true, shift: true }], ["k", { control: true, platform: true }], ["1", control], ["enter", control], ["escape", control], ["down", control]]) {
      assert.ok(!approvalKey(view, cx, key, { modifiers }), `${Object.keys(modifiers).join("+")}+${key} goes on to herdr`);
    }
    for (const key of ["n", "p"]) assert.ok(!approvalKey(view, cx, key), `${key} alone goes on to herdr`);
    await settle();
    assert.deepEqual(replies(host), [], "none of them answers");
    for (const key of how.split(" ")) assert.ok(approvalKey(view, cx, key.replace("^", ""), { modifiers: key.startsWith("^") ? control : {} }), `${key} is the approval's`);
    await settle();
    assert.deepEqual(replies(host), [COMMAND.replies[choice]], how);
  }
});

test("j, k, Ctrl+N, Ctrl+P, Ctrl+J and Ctrl+K in the first half second a request shows, or held down, stop there and move nothing", async () => {
  const { view, cx, host } = await liveChat({}, openWith([COMMAND.served]));
  const keys = [["k", {}], ["p", { control: true }], ["j", {}], ["n", { control: true }], ["k", { control: true }], ["j", { control: true }]];
  for (const [key, modifiers] of keys) assert.ok(approvalKey(view, cx, key, { atOnce: true, modifiers }), `${key} just after it came`);
  for (const [key, modifiers] of keys) assert.ok(approvalKey(view, cx, key, { held: true, modifiers }), `${key} held`);
  approvalKey(view, cx, "enter");
  await settle();
  assert.deepEqual(replies(host), [COMMAND.replies.once]);
});

test("while a request shows it has the keyboard; after the answer the keyboard is back in the text field, or with the next request", async () => {
  const { view, cx, host } = await liveChat({ focus: { pane: "p-chat", terminal: null } }, APPROVALS.open);
  view.render();
  await cx.fire();
  assert.equal(host.keyboard, "approval");
  approvalKey(view, cx, "1");
  assert.equal(host.keyboard, "approval", "the sub-agent's request is next");
  assert.equal(textOf(byId(approvalBox(view), "campfire-approval-head")), "AnfrageBash · vom Agenten Tests prüfen (general-purpose)");
  approvalKey(view, cx, "1");
  assert.equal(host.keyboard, "field");
  assert.equal(approvalBox(view), null);
});

test("a request that comes while the terminal's pane has the keyboard leaves it there; the request takes it once the chat's pane gets it", async () => {
  const live = await liveChat({ focus: { pane: "p-term", terminal: TERM } });
  const { view, cx, host } = live;
  view.render();
  await cx.fire();
  await polled(live, openWith([COMMAND.served]), false);
  view.render();
  await cx.fire();
  assert.ok(approvalBox(view), "it stands in the chat");
  assert.notEqual(host.keyboard, "approval");
  host.focus = { pane: "p-chat", terminal: null };
  view.render();
  await cx.fire();
  assert.equal(host.keyboard, "approval");
});

test("the text field is locked while a request is open: it sends nothing and offers no Senden, and Stop still stands", async () => {
  const { view, cx, host } = await liveChat({}, openWith([COMMAND.served], { live: { ...APPROVALS.open.live, approvals: [COMMAND.served], answering: false, state: "waiting" } }));
  host.field.type("Lass das.", cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  act(view, cx, chat.FIELD_ACTIONS.queue);
  act(view, cx, chat.FIELD_ACTIONS.sendNow);
  await settle();
  assert.deepEqual(posted(host), []);
  assert.equal(byId(view.render(), "campfire-send"), null);
  assert.deepEqual(find(view.render(), (e) => e.kind === "textarea").with.disabled, [true]);
  await polled({ cx, host }, openWith([COMMAND.served]), false);
  assert.ok(byId(view.render(), "campfire-stop"), "Stop ends the running answer and the request with it");
});

test('while a request is open a held message offers no "Jetzt senden", as the terminal takes no message while its dialog is open; "Zurück ins Feld" and "Verwerfen" stay', async () => {
  const [held] = SENT_MESSAGES.served.queued.live.messages;
  const { view } = await liveChat({}, openWith([COMMAND.served], { live: { ...APPROVALS.open.live, approvals: [COMMAND.served], messages: [held] } }));
  const id = `campfire-message-${held.id}`;
  assert.ok(byId(view.render(), id));
  assert.equal(byId(view.render(), `${id}-send`), null);
  assert.ok(byId(view.render(), `${id}-take-back`));
  assert.ok(byId(view.render(), `${id}-discard`));
});

test("an answer given in the terminal clears the chat's request: once the helper process no longer serves it, it leaves, and the field is free again", async () => {
  const live = await liveChat({ focus: { pane: "p-chat", terminal: null } }, openWith([COMMAND.served]));
  const { view, cx, host } = live;
  view.render();
  await cx.fire();
  assert.equal(host.keyboard, "approval");
  await polled(live, openWith([]), false);
  assert.equal(approvalBox(view), null);
  assert.equal(host.keyboard, "field");
  assert.ok(byId(view.render(), "campfire-send") || byId(view.render(), "campfire-stop"));
});

test("an answer the helper process refuses, as for a request the terminal answered meanwhile, says so above the field", async () => {
  const live = await liveChat({}, openWith([COMMAND.served]));
  const { view, cx, host } = live;
  approvalKey(view, cx, "1");
  await settle();
  await answerAt(host, "/reply", { status: 409, body: JSON.stringify({ error: "die Anfrage ist nicht mehr offen" }) });
  assert.equal(textOf(byId(view.render(), "campfire-approval-problem")), "Nicht beantwortet: die Anfrage ist nicht mehr offen");
  await polled(live, openWith([]), false);
  assert.equal(approvalBox(view), null);
  assert.equal(byId(view.render(), "campfire-approval-problem"), null, "the line leaves with its request");
});

test("while a request is open the chat draws itself every watch, so its reads keep saying it is on screen; with none open it does not", async () => {
  const open = await liveChat({}, openWith([FOLDER.served]));
  const before = open.cx.notified;
  await open.cx.tick();
  assert.ok(open.cx.notified > before);
  const none = await liveChat({}, openWith([]));
  const quiet = none.cx.notified;
  await none.cx.tick();
  assert.equal(none.cx.notified, quiet);
});

test("a helper process that names no reply among its capabilities gets no request drawn, and the field stays free", async () => {
  const { view } = await liveChat({}, openWith([COMMAND.served], { capabilities: { ...APPROVALS.open.capabilities, verbs: ["send", "stop"] } }));
  assert.equal(approvalBox(view), null);
  assert.ok(byId(view.render(), "campfire-send") || byId(view.render(), "campfire-stop"));
});

test("a chat herdr draws says with each read that it is on screen; one herdr has not drawn lately, hidden in its pair or behind another tab, does not", async () => {
  const { view, cx, host } = await liveChat({}, openWith([FOLDER.served]));
  const onScreen = (call) => call.options.headers["x-campfire-on-screen"] ?? null;
  assert.equal(onScreen(host.calls[0]), null, "not drawn before its first read");
  view.render();
  await cx.tick();
  assert.equal(onScreen(host.calls.at(-1)), "1");
  await host.answer(ok(JSON.stringify(openWith([FOLDER.served]))));
  skew += chat.ON_SCREEN_MS;
  await cx.tick();
  assert.equal(onScreen(host.calls.at(-1)), null);
});

test("a chat that could not draw a request does not say it is on screen: not while the conversation is out of reach, nor while it loads a new helper process's conversation, nor where the helper process takes no reply", async () => {
  const onScreen = (call) => call.options.headers["x-campfire-on-screen"] ?? null;
  const lost = await liveChat({}, openWith([FOLDER.served]));
  await lost.cx.tick();
  await lost.host.answer({ status: 500, body: JSON.stringify({ error: "EISDIR" }) });
  lost.view.render();
  await lost.cx.tick();
  assert.equal(onScreen(lost.host.calls.at(-1)), null);
  const moved = await liveChat({}, openWith([FOLDER.served]));
  moved.view.render();
  moved.host.terminalList[0].labels[LABEL] = OTHER;
  await moved.cx.tick();
  assert.equal(asked(moved.host.calls.at(-1)), askOf(OTHER));
  assert.equal(onScreen(moved.host.calls.at(-1)), null);
  const unoffered = await liveChat({}, openWith([FOLDER.served], { capabilities: { ...APPROVALS.open.capabilities, verbs: ["send", "stop"] } }));
  unoffered.view.render();
  await unoffered.cx.tick();
  assert.equal(onScreen(unoffered.host.calls.at(-1)), null);
});


// The chat's design: the drawn tree read for each rule of its look.
const DARK = copperTheme("dark");
const MONO = "Sample Mono";
const drawnRow = (view, id) => {
  const list = listOf(view.render());
  return drawnRows(list)[[...Array(list.count).keys()].find((i) => list.getKey(i) === id)];
};
const bubbleIn = (row) => find(row, (e) => e.with.max_w?.[0] === chat.BUBBLE_WIDTH);
const stripeIn = (el) => find(el, (e) => e.with.absolute && e.with.w?.[0] === chat.STRIPE);
const bordered = (el) => findAll(el, (e) => e.styles.some((s) => s.startsWith("border")));
const isDot = (e) => e.with.w?.[0] === chat.DOT && e.with.h?.[0] === chat.DOT;

test("a bubble stands at the left on raised, with a stripe in copper's blue at its outer edge, by default", async () => {
  const { view } = await loadedChat();
  const row = drawnRow(view, "u1");
  const bubble = bubbleIn(row);
  assert.ok(find(row, (e) => e.calls.some(([p]) => p === "justify_start")));
  assert.deepEqual([bubble.with.bg, bubble.with.rounded, bubble.with.pl, bubble.with.pr], [[DARK.raised], [8], [14 + chat.STRIPE], [14]]);
  const stripe = stripeIn(bubble);
  assert.deepEqual([stripe.with.bg, stripe.with.left, stripe.with.right], [[DARK["copper-blue"]], [0], undefined]);
  assert.equal(chat.CHAT_DEFAULTS.bubbleSide, "left");
});

test('"bubbleSide", "bubbleLook" and "bubbleTone" in the settings file set a bubble\'s side, a stripe or the whole bubble tinted, and its tone: copper\'s colors on a copper theme, the theme\'s own blue, violet, teal, green or yellow on another', async () => {
  for (const tone of chat.BUBBLE_TONES) {
    const right = await loadedChat({ settingsText: JSON.stringify({ bubbleSide: "right", bubbleTone: tone }) });
    const row = drawnRow(right.view, "u1");
    const stripe = stripeIn(bubbleIn(row));
    assert.ok(find(row, (e) => e.calls.some(([p]) => p === "justify_end")), tone);
    assert.deepEqual([stripe.with.bg, stripe.with.right, stripe.with.left, bubbleIn(row).with.pr], [[DARK[`copper-${tone}`]], [0], undefined, [14 + chat.STRIPE]], tone);
    right.host.colors = catppuccinTheme();
    assert.deepEqual(stripeIn(bubbleIn(drawnRow(right.view, "u1"))).with.bg, [catppuccinTheme()[HUE_SLOTS[tone]]], tone);
    for (const side of ["left", "right"]) {
      const filled = await loadedChat({ settingsText: JSON.stringify({ bubbleSide: side, bubbleLook: "fill", bubbleTone: tone }) });
      const bubble = bubbleIn(drawnRow(filled.view, "u1"));
      assert.equal(stripeIn(bubble), null, `${tone} ${side}`);
      assert.deepEqual([bubble.with.bg, bubble.with.rounded, bubble.with[side === "left" ? "rounded_bl" : "rounded_br"]], [[DARK[`copper-${tone}-4`]], [12], [4]], `${tone} ${side}`);
      const other = catppuccinTheme();
      filled.host.colors = other;
      const tinted = bubbleIn(drawnRow(filled.view, "u1")).with.bg[0];
      const [own, ground] = [rgbOf(other[HUE_SLOTS[tone]]), rgbOf(other.surface)];
      assert.match(tinted, /^#[0-9a-f]{6}$/, tone);
      assert.ok(rgbOf(tinted).every((c, i) => c >= Math.min(own[i], ground[i]) && c <= Math.max(own[i], ground[i])), `${tone}: its tone laid over the surface`);
      assert.ok(![other.raised, other.surface, other[HUE_SLOTS[tone]]].includes(tinted), `${tone}: a tint of the theme's own`);
    }
  }
});

test("a value of the bubble's settings that is none of its choices is named below the conversation, and the default holds", async () => {
  const { view } = await loadedChat({ settingsText: '{"bubbleSide":"middle","bubbleLook":"glow","bubbleTone":"red"}' });
  const file = "~/.config/herdr-app/campfire/settings.json";
  assert.equal(textOf(byId(view.render(), "campfire-settings")), [
    `„bubbleSide“ in ${file} ist "middle", nicht "left" oder "right"; es gilt "left"`,
    `„bubbleLook“ in ${file} ist "glow", nicht "stripe" oder "fill"; es gilt "stripe"`,
    `„bubbleTone“ in ${file} ist "red", nicht "blue", "violet", "teal", "green" oder "yellow"; es gilt "blue"`,
  ].join("; "));
  const row = drawnRow(view, "u1");
  assert.ok(find(row, (e) => e.calls.some(([p]) => p === "justify_start")));
  assert.deepEqual(stripeIn(bubbleIn(row)).with.bg, [DARK["copper-blue"]]);
});

test("what is said stands in the UI typeface and what is done in herdr's terminal font, smaller: a message and an answer have no font of their own; a command's bubble, a thinking's line and the working line take the terminal font", async () => {
  const { view, host } = await liveChat();
  host.settings = () => ({ zoom: 1, font_family: MONO });
  const fonts = (el) => findAll(el, (e) => e.with.font_family).map((e) => e.with.font_family[0]);
  assert.deepEqual(fonts(drawnRow(view, "u1")), []);
  const answer = find(drawnRow(view, "a2"), (e) => e.with.text_size && find(e, (k) => k.kind === "textview"));
  assert.deepEqual([fonts(drawnRow(view, "a2")), answer.with.text_size, answer.with.line_height], [[], [chat.ANSWER_SIZE], [`${chat.ANSWER_LINE}px`]]);
  const loaded = await loadedChat();
  loaded.host.settings = () => ({ zoom: 1, font_family: MONO });
  assert.deepEqual(fonts(drawnRow(loaded.view, "c1")), [MONO]);
  assert.equal(find(drawnRow(loaded.view, "c1"), (e) => e.with.font_family).with.text_size[0], chat.COMMAND_SIZE);
  const thinking = drawnRow(view, "thinking-1");
  const name = find(thinking, (e) => e.kids.includes(chat.THINKING_NOW));
  assert.deepEqual([name.with.font_family, name.with.text_size], [[MONO], [chat.LINE_SIZE]]);
  const working = drawnRow(view, chat.WORKING_ID);
  assert.deepEqual(find(working, (e) => e.kids.includes(chat.WORKING)).with.font_family, [MONO]);
  const thought = find(thinking, (e) => e.kids.some((k) => k.kind === "textview"));
  assert.deepEqual([thought.with.font_family, thought.with.text_size], [undefined, [chat.THINKING_SIZE]]);
});

test("a bubble stands on raised and an approval's command on canvas; an answer's text and a thinking stand on nothing; only the text field and an approval have a border, no row of the conversation and no status line (the notice, the settings file's, the one for missing live updates)", async () => {
  const { view, cx } = await liveChat();
  await polled({ view, cx, host: globalThis.__chatHost }, LIVE_ANSWER.served.writing);
  const rows = drawnRows(listOf(view.render()));
  assert.deepEqual(rows.flatMap(bordered), []);
  for (const id of ["a2", "thinking-1", "answer-1"]) assert.deepEqual(findAll(drawnRow(view, id), (e) => e.with.bg), [], id);
  const loaded = await loadedChat({ settingsText: '{"x":' });
  const tree = loaded.view.render();
  for (const id of ["campfire-no-live", "campfire-settings"]) assert.deepEqual(bordered(byId(tree, id)).filter((e) => !isDot(e)), [], id);
  const empty = await openChat();
  await empty.host.answer(ok('{"rows":[]}'));
  assert.deepEqual(bordered(byId(empty.view.render(), "campfire-notice")).filter((e) => !isDot(e)), [], "the notice");
  const open = await liveChat({}, APPROVALS.open);
  const bottom = byId(open.view.render(), "campfire-bottom");
  assert.equal(bottom.with.border_t, undefined);
  assert.deepEqual([approvalBox(open.view).with.border, byId(bottom, "campfire-field").with.border], [[1], [1]]);
  assert.deepEqual(byId(bottom, "campfire-approval-command").with.bg, [DARK.canvas]);
});

test("colour means state: a running thinking's dot is in working, the working line in working's text; an approval's stripe and name in blocked; the selected answer on selected, framed in the accent; a finished thinking is grey", async () => {
  const live = await liveChat();
  const { view } = live;
  const CAT = catppuccinTheme();
  const dotIn = (el) => find(el, isDot);
  const nameIn = (row, name) => find(row, (e) => e.kids.includes(name)).with.text_color;
  assert.deepEqual(dotIn(drawnRow(view, "thinking-1")).with.bg, [DARK.working]);
  assert.deepEqual(nameIn(drawnRow(view, "thinking-1"), chat.THINKING_NOW), [DARK.foreground], "a running thinking's name is lit");
  assert.deepEqual(nameIn(drawnRow(view, chat.WORKING_ID), chat.WORKING), [DARK["copper-orange-text"]]);
  live.host.colors = CAT;
  assert.deepEqual(nameIn(drawnRow(view, chat.WORKING_ID), chat.WORKING), [CAT.working]);
  live.host.colors = DARK;
  await polled(live, LIVE_ANSWER.served.writing);
  await live.cx.fire();
  const done = drawnRow(view, "thinking-1");
  assert.deepEqual([dotIn(done), find(done, (e) => e.kids.includes("▸")).with.text_color], [null, [DARK.dim]]);
  assert.deepEqual(nameIn(done, chat.THOUGHT), [DARK.muted], "a finished thinking's name is not");
  const textless = await liveChat({}, TEXTLESS_THINKING.served.writing);
  assert.deepEqual(dotIn(drawnRow(textless.view, "thinking-1")).with.bg, [DARK.dim]);
  const open = await liveChat({}, APPROVALS.open);
  const box = approvalBox(open.view);
  const label = (el) => find(byId(el, "campfire-approval-head"), (e) => e.kids.includes(chat.APPROVAL_TEXT.label)).with.text_color;
  assert.deepEqual([box.with.bg, stripeIn(box).with.bg, label(box)], [[DARK["copper-neutral-4"]], [DARK.blocked], [DARK["copper-red-text"]]]);
  const [picked, other] = ["once", "always"].map((c) => byId(box, `campfire-approval-${c}`));
  assert.deepEqual([picked.with.bg, picked.with.border_color], [[DARK.selected], [`${DARK.accent.slice(0, 7)}80`]]);
  assert.deepEqual([other.with.bg, other.with.border_color], [undefined, [DARK["copper-neutral-4"]]]);
  assert.deepEqual([picked, other].map((a) => find(a, (e) => e.kids.includes(a === picked ? "1" : "2")).with.border_color), [[DARK.accent], [DARK.border]]);
  open.host.colors = CAT;
  const plain = approvalBox(open.view);
  assert.deepEqual([plain.with.bg, stripeIn(plain).with.bg, label(plain)], [[CAT.raised], [CAT.blocked], [CAT.blocked]]);
  assert.deepEqual(byId(plain, "campfire-approval-once").with.border_color, [`${CAT.accent.slice(0, 7)}80`]);
});

test("a copper theme that lacks any copper color copperColors asks for, even one the chat never draws, draws in the theme's own colors", async () => {
  const partial = { ...DARK };
  delete partial["copper-violet-text"];
  const live = await liveChat();
  live.host.colors = partial;
  assert.deepEqual(find(drawnRow(live.view, chat.WORKING_ID), (e) => e.kids.includes(chat.WORKING)).with.text_color, [DARK.working]);
  const open = await liveChat({}, APPROVALS.open);
  open.host.colors = partial;
  const box = approvalBox(open.view);
  assert.deepEqual([box.with.bg, find(byId(box, "campfire-approval-head"), (e) => e.kids.includes(chat.APPROVAL_TEXT.label)).with.text_color], [[DARK.raised], [DARK.blocked]]);
  const filled = await loadedChat({ settingsText: '{"bubbleLook":"fill"}' });
  filled.host.colors = partial;
  const tinted = bubbleIn(drawnRow(filled.view, "u1")).with.bg[0];
  const [own, ground] = [rgbOf(DARK.ansi4), rgbOf(DARK.surface)];
  assert.notEqual(tinted, DARK["copper-blue-4"]);
  assert.ok(rgbOf(tinted).every((c, i) => c >= Math.min(own[i], ground[i]) && c <= Math.max(own[i], ground[i])), "blue's tint over the surface");
});

test("only what runs moves: the dot of a running thinking and the square that stops pulse by opacity, the fire burns; a finished thinking, a queued message, the field and the status lines stand still", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.queued);
  const { view } = live;
  const moving = (tree) => {
    const measured = new Set(findAll(byId(tree, "campfire-measure"), () => true));
    return [tree, ...drawnRows(listOf(tree))].flatMap((el) => findAll(el, (e) => e.with.loop && !measured.has(e)));
  };
  const now = moving(view.render());
  assert.deepEqual(now.map((e) => [e.with.loop, e.with.bg]), [[["opacity", chat.PULSE], [DARK.working]], [["opacity", chat.PULSE], [DARK.working]]]);
  assert.ok(find(byId(view.render(), "campfire-stop"), (e) => e.with.loop), "the square that stops");
  assert.ok(find(drawnRow(view, "thinking-1"), (e) => e.with.loop), "the running thinking's dot");
  assert.ok(find(drawnRow(view, chat.WORKING_ID), (e) => e.kind === "image"), "the fire");
  await polled(live, SENT_MESSAGES.served.stopped);
  assert.deepEqual(moving(view.render()), []);
  const loaded = await loadedChat();
  assert.deepEqual(moving(loaded.view.render()), []);
});

test("thinking, a queued message and the status texts draw as one line: a mark, a name, a detail that shortens and a measure at the right", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.queued);
  const { view } = live;
  const parts = (line) => line.kids;
  const [mark, name, detail, measure] = parts(byId(view.render(), `campfire-message-${WAITING_MESSAGE.id}`));
  assert.deepEqual([mark.with.w, isDot(mark.kids[0]), mark.kids[0].with.border, mark.kids[0].with.bg], [[chat.MARK_WIDTH], true, [1.5], undefined], "a ring: it waits");
  assert.deepEqual([textOf(name), name.with.text_color], [chat.FIELD_TEXT.queued, [DARK.foreground]]);
  assert.deepEqual([textOf(detail), detail.with.truncate, detail.with.flex_1], [WAITING_MESSAGE.text.split("\n")[0], [], []]);
  assert.deepEqual([measure.with.ml_auto, measure.kids.map((k) => k.with.id[0])], [[], ["send", "take-back", "discard"].map((a) => `campfire-message-${WAITING_MESSAGE.id}-${a}`)]);
  await polled(live, LIVE_ANSWER.served.writing);
  await live.cx.fire();
  const thought = find(drawnRow(view, "thinking-1"), (e) => e.kids.length === 3 && e.kids[0].with.w?.[0] === chat.MARK_WIDTH);
  assert.deepEqual(thought.kids.map(textOf), ["▸", chat.THOUGHT, "3 s"]);
  const empty = await openChat();
  await empty.host.answer(ok('{"rows":[]}'));
  const [ring, said] = find(byId(empty.view.render(), "campfire-notice"), (e) => e.kids[0]?.with?.w?.[0] === chat.MARK_WIDTH).kids;
  assert.deepEqual([ring.kids[0].with.border, textOf(said)], [[1.5], chat.NOTICES.empty]);
  const failed = await openChat();
  await failed.host.answer(new Error("connection refused"));
  const [cross] = find(byId(failed.view.render(), "campfire-notice"), (e) => e.kids[0]?.with?.w?.[0] === chat.MARK_WIDTH).kids;
  assert.deepEqual(cross.kids[0].with.bg, [DARK.blocked]);
  const unreadable = await openChat();
  await unreadable.host.answer(ok(JSON.stringify({ rows: [{ id: 4, kind: "user", text: "kaputt" }] })));
  const dropped = byId(unreadable.view.render(), "campfire-notice");
  assert.deepEqual([textOf(dropped), find(dropped, isDot).with.bg], [chat.NOTICES.dropped(1), [DARK.blocked]]);
  const lines = (await loadedChat({ settingsText: '{"x":' })).view.render();
  assert.deepEqual(find(byId(lines, "campfire-settings"), isDot).with.bg, [DARK.blocked], "a problem of the settings file");
  assert.deepEqual([find(byId(lines, "campfire-no-live"), isDot).with.border, find(byId(lines, "campfire-no-live"), isDot).with.bg], [[1.5], undefined], "no live updates: a ring");
});

test("an answer's text stands in a column up to COLUMN wide, at its size and line height; a message of the person's after another row starts an exchange, TURN_GAP below it", async () => {
  const { view } = await loadedChat();
  const rows = SAVED_CONVERSATION.conversation.rows;
  assert.equal(chat.COLUMN, 680);
  for (const row of rows) {
    const drawn = drawnRow(view, row.id);
    assert.deepEqual(drawn.kids[0].with.max_w, [chat.COLUMN], row.id);
    const turn = row.kind === "user" && rows.indexOf(row) > 0 && rows[rows.indexOf(row) - 1].kind !== "user";
    assert.deepEqual(drawn.with.pt, turn ? [chat.TURN_GAP - chat.ROW_GAP / 2] : undefined, row.id);
  }
  assert.deepEqual(rows.filter((r, i) => r.kind === "user" && i > 0 && rows[i - 1].kind !== "user").map((r) => r.id), ["c1", "k1", "k4", "b1"]);
});

test('the text field has a border, in the theme\'s input color while it has the keyboard, with the arrow that sends or the square that stops inside it; while an approval is open its text is dimmed and the square is not', async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  const field = () => byId(view.render(), "campfire-field");
  assert.deepEqual([field().with.border, field().with.border_color, field().with.bg], [[1], [DARK.border], [DARK.surface]]);
  host.field.focus();
  assert.deepEqual(field().with.border_color, [DARK.input]);
  host.field.loseFocus(cx);
  assert.deepEqual(field().with.border_color, [DARK.border]);
  const send = byId(field(), "campfire-send");
  assert.deepEqual([send.with.bg, find(send, (e) => e.kind === "path").paint], [[DARK.foreground], DARK.surface]);
  const busy = await liveChat({}, SENT_MESSAGES.served.queued);
  assert.deepEqual(byId(byId(busy.view.render(), "campfire-field"), "campfire-stop").with.bg, [DARK.raised]);
  const open = await liveChat({}, APPROVALS.open);
  const locked = byId(open.view.render(), "campfire-field");
  assert.deepEqual([find(locked, (e) => e.kind === "textarea").with.opacity, locked.with.opacity], [[chat.LOCKED_OPACITY], undefined]);
  assert.equal(find(byId(locked, "campfire-stop"), (e) => e.with.opacity), null);
});

// The segments a path draws, each from the point before it.
function segmentsOf({ commands }) {
  const segments = [];
  let at = null;
  for (const [name, ...args] of commands) {
    if (name === "close") continue;
    const to = args.slice(-2);
    if (name !== "move_to") segments.push([at, to, name, args]);
    at = to;
  }
  return segments;
}
// The centre of an SVG arc_to (rotation 0) from `from`, as SVG's implementation notes find it.
function arcCentre([x1, y1], [rx, , , large, sweep, x2, y2]) {
  const [hx, hy] = [(x1 - x2) / 2, (y1 - y2) / 2];
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx ** 4 - rx ** 2 * (hx ** 2 + hy ** 2)) / (rx ** 2 * (hx ** 2 + hy ** 2))));
  return [k * hy + (x1 + x2) / 2, -k * hx + (y1 + y2) / 2];
}

test("the text field is one line with its control beside the text inside its frame, at the bottom right as the text grows: an arrow pointing up in the solid look sends, dimmed and taking no click while the field holds no text", async () => {
  const { view, cx, host } = await liveChat({}, SENT_MESSAGES.served.stopped);
  const field = () => byId(view.render(), "campfire-field");
  const send = () => byId(field(), "campfire-send");
  assert.equal(field().kind, "h_flex");
  assert.ok(field().styles.includes("items_end"), "the control stays at the bottom as the text grows");
  assert.deepEqual([field().kids.length, field().kids.at(-1).with.id, find(field().kids[0], (e) => e.kind === "textarea") !== null], [2, ["campfire-send"], true]);
  assert.deepEqual([send().with.w, send().with.h, send().with.rounded, send().with.bg], [[26], [26], [6], [DARK.foreground]]);
  assert.equal(textOf(send()), "");
  assert.deepEqual(send().with.accessibility_label, [chat.FIELD_TEXT.send]);
  const arrow = find(send(), (e) => e.kind === "path");
  assert.deepEqual([arrow.path.fill, arrow.paint, arrow.with.w, arrow.with.h], [false, DARK.surface, [chat.ARROW], [chat.ARROW]]);
  const segments = segmentsOf(arrow.path);
  const tip = segments.flatMap(([a, b]) => [a, b]).reduce((top, p) => (p[1] < top[1] ? p : top));
  assert.equal(tip[0], chat.ARROW / 2, "the tip in the middle, at the top");
  assert.ok(segments.some(([a, b]) => a[0] === tip[0] && b[0] === tip[0] && Math.max(a[1], b[1]) - tip[1] > chat.ARROW / 2), "a shaft down from the tip");
  const head = segments.filter(([a, b]) => a[0] !== b[0]).map(([a, b]) => (a[1] > b[1] ? a : b));
  assert.equal(head.length, 2);
  assert.ok(head.every((p) => p[1] > tip[1]) && head[0][1] === head[1][1] && head[0][0] + head[1][0] === 2 * tip[0], "two arms down from the tip, one to each side");
  for (const text of ["", "  \n "]) {
    host.field.type(text, cx);
    assert.deepEqual([send().with.opacity, send().with.on_click], [[0.3], undefined], JSON.stringify(text));
    act(view, cx, chat.FIELD_ACTIONS.send);
    await settle();
    assert.deepEqual(posted(host), [], "Enter in an empty field sends nothing");
  }
  host.field.type(SENT_MESSAGE.text, cx);
  assert.equal(send().with.opacity, undefined);
  click(view, cx, "campfire-send");
  await settle();
  assert.deepEqual(posted(host).map(([path, body]) => [path, body.text]), [["/send", SENT_MESSAGE.text]]);
  const open = await liveChat({}, APPROVALS.open);
  const locked = byId(open.view.render(), "campfire-field");
  assert.deepEqual([byId(locked, "campfire-send"), locked.with.min_h], [null, [chat.LOCKED_HEIGHT]], "locked, the field draws no arrow and keeps its height");
});

test("while an answer runs, the field's control is a square in the working colour that pulses, in the plain look, in place of the word", async () => {
  const { view } = await liveChat({}, SENT_MESSAGES.served.queued);
  const stop = byId(byId(view.render(), "campfire-field"), "campfire-stop");
  assert.deepEqual([stop.with.w, stop.with.h, stop.with.rounded, stop.with.bg, textOf(stop)], [[26], [26], [6], [DARK.raised], ""]);
  assert.deepEqual(stop.with.accessibility_label, [chat.FIELD_TEXT.stop]);
  const square = stop.kids[0];
  assert.deepEqual([square.with.w, square.with.h, square.with.rounded, square.with.bg, square.with.loop], [[chat.STOP_SQUARE], [chat.STOP_SQUARE], [2], [DARK.working], ["opacity", chat.PULSE]]);
});

// A stripe at `side` of `box`, whose corners inside its border have `radius`: its two ends drawn inside the corners' curve, its middle between them.
function assertStripeFollowsCorners(box, radius, color, side) {
  const parts = box.kids.filter((e) => e.with?.absolute && e.with.w?.[0] === chat.STRIPE);
  const ends = parts.filter((e) => e.kind === "path");
  const middle = parts.filter((e) => e.kind !== "path");
  const other = side === "left" ? "right" : "left";
  assert.deepEqual([ends.length, middle.length], [2, 1], side);
  assert.deepEqual([middle[0].with.top, middle[0].with.bottom, middle[0].with[side], middle[0].with[other], middle[0].with.bg], [[radius], [radius], [0], undefined, [color]], side);
  const centreX = side === "left" ? radius : chat.STRIPE - radius;
  for (const [end, centre] of [[ends.find((e) => e.with.top), [centreX, radius]], [ends.find((e) => e.with.bottom), [centreX, 0]]]) {
    assert.deepEqual([end.with[side], end.with[other], end.with.h, end.path.fill, end.paint], [[0], undefined, [radius], true, color], side);
    const segments = segmentsOf(end.path);
    const inside = ([x, y]) => x >= 0 && x <= chat.STRIPE && y >= 0 && y <= radius && (x - centre[0]) ** 2 + (y - centre[1]) ** 2 <= radius ** 2 + 1e-6;
    assert.ok(segments.every(([a, b]) => inside(a) && inside(b)), `every point inside the corner's curve, ${side}`);
    const arcs = segments.filter(([, , name]) => name === "arc_to");
    assert.equal(arcs.length, 1);
    const [[from, , , args]] = arcs;
    assert.deepEqual([args[0], args[1]], [radius, radius]);
    assert.deepEqual(arcCentre(from, args).map((n) => Math.round(n * 1000) / 1000), centre, `the end's edge is the corner's own curve, ${side}`);
  }
}

test("an approval's stripe follows the card's rounded corners: its two ends are drawn inside the corners' curve, its middle between them", async () => {
  const { view } = await liveChat({}, APPROVALS.open);
  const box = approvalBox(view);
  assertStripeFollowsCorners(box, box.with.rounded[0] - box.with.border[0], DARK.blocked, "left");
});

test("a bubble's stripe has the shape of an inset shadow on the rounded bubble: its ends run into the corners and thin there, between the corner's curve and that curve moved in by the stripe's width, at the left or with \"bubbleSide\": \"right\" at the right", async () => {
  const [s, round] = [chat.STRIPE, (p) => p.map((n) => Math.round(n * 1000) / 1000)];
  for (const bubbleSide of ["left", "right"]) {
    const { view } = await loadedChat({ settingsText: JSON.stringify({ bubbleSide }) });
    const bubble = bubbleIn(drawnRow(view, "u1"));
    const r = bubble.with.rounded[0];
    const other = bubbleSide === "left" ? "right" : "left";
    const x = (n) => (bubbleSide === "left" ? n : r + s - n);
    const middle = bubble.kids.filter((e) => e.with?.absolute && e.kind !== "path");
    assert.deepEqual(middle.map((e) => [e.with.w, e.with.top, e.with.bottom, e.with[bubbleSide], e.with[other], e.with.bg]), [[[s], [r], [r], [0], undefined, [DARK["copper-blue"]]]], bubbleSide);
    const ends = bubble.kids.filter((e) => e.with?.absolute && e.kind === "path");
    // [from, to, the arc's centre or the line] for each part of the ruling's paths, the bottom end in its own box r high.
    const expected = {
      top: [[[r, 0], [0, r], [r, r]], [[0, r], [s, r], "line_to"], [[s, r], [r + s, 0], [r + s, r]]],
      bottom: [[[0, 0], [r, r], [r, 0]], [[r, r], [r + s, r], "line_to"], [[r + s, r], [s, 0], [r + s, 0]]],
    };
    for (const at of ["top", "bottom"]) {
      const end = ends.find((e) => e.with[at]);
      assert.deepEqual([end.with[at], end.with[bubbleSide], end.with[other], end.with.w, end.with.h, end.path.fill, end.paint], [[0], [0], undefined, [r + s], [r], true, DARK["copper-blue"]], `${bubbleSide} ${at}`);
      const drawn = segmentsOf(end.path).map(([from, to, name, args]) => [round(from), round(to), name === "arc_to" ? (assert.deepEqual(args.slice(0, 3), [r, r, 0]), round(arcCentre(from, args))) : name]);
      const mirrored = expected[at].map(([from, to, how]) => [[x(from[0]), from[1]], [x(to[0]), to[1]], Array.isArray(how) ? [x(how[0]), how[1]] : how]);
      assert.deepEqual(drawn, mirrored, `${bubbleSide} ${at}`);
    }
    assert.equal(ends.length, 2, bubbleSide);
  }
});

test('an approval is a card: its head names it "Anfrage", its tool and its place among several; its command stands in the terminal font; each answer shows its number as a key', async () => {
  const { view, host } = await liveChat({}, APPROVALS.open);
  host.settings = () => ({ zoom: 1, font_family: MONO });
  const box = approvalBox(view);
  assert.deepEqual(byId(box, "campfire-approval-head").kids.map(textOf), [chat.APPROVAL_TEXT.label, "Bash", "1 von 2"]);
  assert.deepEqual(byId(box, "campfire-approval-command").with.font_family, [MONO]);
  assert.deepEqual(["once", "always", "reject"].map((c) => byId(box, `campfire-approval-${c}`).kids.map(textOf)), [
    ["1", "Ja"],
    ["2", `Ja, und ${APPROVALS.command.served.rule}`],
    ["3", "Nein"],
  ]);
});

test("a filled bubble, an approval, a queued message and the text field draw in the theme's colors too: copper-dark, catppuccin-mocha, copper-light", async () => {
  const views = [
    await loadedChat({ settingsText: '{"bubbleLook":"fill","bubbleTone":"teal"}' }),
    await liveChat({}, APPROVALS.open),
    await liveChat({}, SENT_MESSAGES.served.queued),
  ];
  for (const [name, colors] of [["copper-dark", copperTheme("dark")], ["catppuccin-mocha", catppuccinTheme()], ["copper-light", copperTheme("light")]]) {
    for (const { view, host } of views) {
      globalThis.__chatHost = host;
      host.colors = colors;
      const tree = view.render();
      const used = [tree, ...drawnRows(listOf(tree) ?? { render: () => [], count: 0 })].flatMap((el) => findAll(el, () => true))
        .flatMap((e) => [...["bg", "text_color", "border_color"].filter((p) => e.with[p]).map((p) => e.with[p][0]), ...(e.kind === "path" ? [e.paint] : [])]);
      const allowed = themeColors(colors, name.startsWith("copper"));
      assert.deepEqual(used.filter((c) => !allowed.has(c)), [], name);
      assert.ok(used.every((c) => /^#[0-9a-f]{6,8}$/.test(c)), name);
    }
  }
});

test("the field's and an approval's problems draw as the line too: a blocked dot for what failed or needs the person, a ring for the Ctrl+X hint; the reason of a message not sent wraps, so it stays readable and its actions in reach", async () => {
  const markOf = (el) => find(el, isDot).with;
  const loaded = await loadedChat();
  loaded.host.field.type(SENT_MESSAGE.text, loaded.cx);
  act(loaded.view, loaded.cx, chat.FIELD_ACTIONS.send);
  await settle();
  assert.deepEqual(markOf(byId(loaded.view.render(), "campfire-field-problem")).bg, [DARK.blocked], "campfire-field-problem");
  const unbound = await liveChat({ cx: { bindKeys: (bindings) => bindings.length - 1 } }, SENT_MESSAGES.served.stopped);
  assert.deepEqual(markOf(byId(unbound.view.render(), "campfire-field-keys")).bg, [DARK.blocked], "campfire-field-keys");
  const live = await liveChat();
  await polled(live, { ...LIVE_ANSWER.served.thinking, live: { ...LIVE_ANSWER.served.thinking.live, unstopped: "campfire-claude kennt die laufende Antwort nicht" } });
  assert.deepEqual(markOf(byId(live.view.render(), "campfire-field-unstopped")).bg, [DARK.blocked], "campfire-field-unstopped");
  await polled(live, LIVE_ANSWER.served.thinking);
  live.host.field.type(WAITING_MESSAGE.text, live.cx);
  act(live.view, live.cx, chat.FIELD_ACTIONS.queueNext);
  await settle();
  assert.deepEqual([markOf(armedLine(live.view)).border, markOf(armedLine(live.view)).bg], [[1.5], undefined], "campfire-field-armed");
  const asked = await liveChat({}, openWith([COMMAND.served]));
  approvalKey(asked.view, asked.cx, "1");
  await settle();
  await answerAt(asked.host, "/reply", { status: 409, body: JSON.stringify({ error: "die Anfrage ist nicht mehr offen" }) });
  assert.deepEqual(markOf(byId(asked.view.render(), "campfire-approval-problem")).bg, [DARK.blocked], "campfire-approval-problem");
  const unsent = await liveChat({}, SENT_MESSAGES.served.stopped);
  unsent.host.field.type(SENT_MESSAGE.text, unsent.cx);
  act(unsent.view, unsent.cx, chat.FIELD_ACTIONS.send);
  await settle();
  const id = lastSentId(unsent.host);
  await unsent.host.answer({ status: 409, body: JSON.stringify({ error: "der Helper-Prozess ist beschäftigt" }) });
  const [, name] = byId(unsent.view.render(), `campfire-message-${id}`).kids;
  assert.deepEqual([textOf(name), name.with.flex_shrink, name.with.min_w, name.with.flex_none], ["Nicht gesendet: der Helper-Prozess ist beschäftigt", [1], [0], undefined]);
  const [, waits] = byId((await liveChat({}, SENT_MESSAGES.served.queued)).view.render(), `campfire-message-${WAITING_MESSAGE.id}`).kids;
  assert.deepEqual([textOf(waits), waits.with.flex_none], [chat.FIELD_TEXT.queued, []], "a waiting one's short name keeps its width");
});

test('"Schon an Claude Code gesendet." only tells what happened and asks nothing: its line takes the ring, not the blocked dot', async () => {
  const live = await liveChat();
  const { view, cx, host } = live;
  await polled(live, SENT_MESSAGES.served.queued);
  click(view, cx, `campfire-message-${WAITING_MESSAGE.id}-take-back`);
  await settle();
  await answerAt(host, "/take-back", ok(JSON.stringify({ went: true })));
  const line = byId(view.render(), "campfire-field-problem");
  const mark = find(line, isDot).with;
  assert.deepEqual([textOf(line), mark.border, mark.bg], [chat.FIELD_TEXT.went, [1.5], undefined]);
});

test("an approval's other fields stand on canvas like its command, in the terminal font, each under its name on the card", async () => {
  const { view, host } = await liveChat({}, openWith([REPLACE.served]));
  host.settings = () => ({ zoom: 1, font_family: MONO });
  const box = approvalBox(view);
  const command = byId(box, "campfire-approval-command").with;
  assert.ok(REPLACE.served.fields.length > 0);
  REPLACE.served.fields.forEach((_, i) => {
    const [name, text] = byId(box, `campfire-approval-field-${i}`).kids;
    assert.deepEqual([name.with.bg, name.with.font_family], [undefined, undefined], `field ${i}'s name`);
    assert.deepEqual([text.with.bg, text.with.font_family, text.with.text_size, text.with.rounded], [[DARK.canvas], [MONO], command.text_size, command.rounded], `field ${i}'s text`);
  });
});

test("a sent message that starts an exchange keeps its measured height when the saved row takes its place", async () => {
  const live = await liveChat({}, SENT_MESSAGES.served.stopped);
  const { view, cx, host } = live;
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, () => 40);
  host.field.type(SENT_MESSAGE.text, cx);
  act(view, cx, chat.FIELD_ACTIONS.send);
  await settle();
  const id = lastSentId(host);
  assert.match(measuring(view.render()).find((el) => rowIdOf(el) === id).with.id[0], /:turn:/, "it starts an exchange");
  measureAll(view, cx, (el) => (rowIdOf(el) === id ? 70 : 40));
  await host.answer(ok("{}"));
  await host.answer(ok(JSON.stringify(withId(SENT_MESSAGES.served.sent, SENT_MESSAGE.id, id))));
  await polled(live, SENT_MESSAGES.served.sentSaved, false);
  const tree = view.render();
  const list = listOf(tree);
  const at = [...Array(list.count).keys()].find((i) => list.getKey(i) === "u4");
  assert.deepEqual([measuring(tree).map(rowIdOf).includes("u4"), list.sizes[at]], [false, 70 + chat.ROW_GAP]);
});

test("a row is measured anew when what its measure key carries changes: a bubble's look, and whether a message starts an exchange", async () => {
  const { view, cx, host } = await loadedChat();
  resized(view.render(), { width: 500, height: 800 }, cx);
  measureAll(view, cx, heightOf);
  host.settingsText = '{"bubbleLook":"fill"}';
  await cx.tick();
  const users = SAVED_CONVERSATION.conversation.rows.filter((r) => r.kind === "user").map((r) => r.id);
  assert.deepEqual(measuring(view.render()).map(rowIdOf), users);
  const turned = await openChat();
  await turned.host.answer(ok(JSON.stringify({ rows: [{ id: "q1", kind: "user", text: "Erst?" }, { id: "t1", kind: "thinking", text: "Hm.", ms: 2000 }, { id: "q2", kind: "user", text: "Dann?" }] })));
  resized(turned.view.render(), { width: 500, height: 800 }, turned.cx);
  measureAll(turned.view, turned.cx, () => 40);
  turned.host.settingsText = '{"thinking":"hidden"}';
  await turned.cx.tick();
  assert.deepEqual(measuring(turned.view.render()).map(rowIdOf), ["q2"], "now right after another message of the person's, it starts no exchange");
});
