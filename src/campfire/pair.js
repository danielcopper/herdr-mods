// The pair: a terminal and its chat side by side in one row of a tab in
// herdr's layout document, one of the two hidden. A row of the two alone
// carries the pair's size, so the panes beside it keep theirs.

export const MOD = "campfire";
// On the terminal, naming its chat's pane.
export const CHAT_LABEL = "campfire.chat";

function walk(node, visit, parent = null) {
  visit(node, parent);
  for (const child of node.children ?? []) walk(child, visit, node);
}

const tabsOf = (doc) => (doc?.spaces ?? []).flatMap((space) => space.tabs ?? []);

export function placeOf(doc, test) {
  for (const tab of tabsOf(doc)) {
    let found = null;
    if (tab.root) walk(tab.root, (node, parent) => {
      if (!found && test(node)) found = { node, parent, tab };
    });
    if (found) return found;
  }
  return null;
}

export const isTerminal = (terminal) => (node) => node.content?.terminal === terminal;
export const isChatOf = (terminal) => (node) => node.content?.mod === MOD && node.content.props?.terminal === terminal;

export function terminalOfPane(doc, pane) {
  const node = placeOf(doc, (n) => n.id === pane)?.node;
  if (node?.content?.mod === MOD) return node.content.props?.terminal ?? null;
  return node?.content?.terminal ?? null;
}

export function pairOf(doc, terminal) {
  const term = placeOf(doc, isTerminal(terminal));
  const chat = placeOf(doc, isChatOf(terminal));
  if (!term || !chat || !term.parent || term.parent !== chat.parent || term.parent.type !== "row") return null;
  return { row: term.parent, terminal: term.node, chat: chat.node };
}

const settled = (pair) => Boolean(pair.terminal.hidden) !== Boolean(pair.chat.hidden);

function show(pair, view) {
  const [shown, hidden] = view === "terminal" ? [pair.terminal, pair.chat] : [pair.chat, pair.terminal];
  delete shown.hidden;
  hidden.hidden = true;
  return shown.id;
}

const weightOf = (node) => (node.size === undefined ? 1 : node.size.weight);

// herdr's split puts the chat beside its terminal: in a row of the two, or
// in the terminal's row among others, each with half the terminal's share.
function wrap(doc, term, chat, id) {
  const row = term.parent?.children;
  if (!row || term.parent !== chat.parent || term.parent.type !== "row") return false;
  const weights = [weightOf(term.node), weightOf(chat.node)];
  row.splice(row.indexOf(chat.node), 1);
  const box = { id, type: "row", children: [term.node, chat.node] };
  if (weights.every((w) => w !== undefined)) box.size = { weight: weights[0] + weights[1] };
  else if (term.node.size) box.size = term.node.size;
  delete term.node.size;
  delete chat.node.size;
  row.splice(row.indexOf(term.node), 1, box);
  return true;
}

export function pairIn(doc, terminal, view, id) {
  let pair = pairOf(doc, terminal);
  if (pair && settled(pair)) return null;
  if (pair && pair.row.children.length > 2) {
    if (!wrap(doc, placeOf(doc, isTerminal(terminal)), placeOf(doc, isChatOf(terminal)), id)) return null;
    pair = pairOf(doc, terminal);
  }
  return pair ? show(pair, view) : null;
}

export function swapIn(doc, terminal) {
  const pair = pairOf(doc, terminal);
  if (!pair || !settled(pair)) return null;
  return show(pair, pair.chat.hidden ? "chat" : "terminal");
}

// Once its chat is gone, herdr gives the pair's place to the terminal, still
// hidden: shown again, it takes it.
export function releaseIn(doc, terminal) {
  const term = placeOf(doc, isTerminal(terminal));
  if (!term?.node.hidden || placeOf(doc, isChatOf(terminal))) return null;
  delete term.node.hidden;
  return term.node.id;
}

// Whether the document holds the tabs and panes herdr shows: until it does,
// herdr has a change it has not written yet, and a write of ours would undo
// it. Ids of another machine (with a "/") live in that machine's document.
export function inStep(doc, panes, tabs) {
  const docTabs = new Set();
  const docPanes = new Set();
  for (const tab of tabsOf(doc)) {
    docTabs.add(tab.id);
    if (tab.root) walk(tab.root, (node) => {
      if (!node.children) docPanes.add(node.id);
    });
  }
  const here = (id) => !String(id).includes("/");
  const same = (ids, set) => ids.length === set.size && ids.every((id) => set.has(id));
  return same(tabs.filter(here), docTabs) && same(panes.filter(here), docPanes);
}
