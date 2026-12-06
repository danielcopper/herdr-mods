import { onThisMachine } from "../../lib/machine.js";

export const MOD = "campfire";
export const CHAT_LABEL = "campfire.chat";
export const PAIRED_LABEL = "campfire.paired";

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
const isChat = (node) => node.content?.mod === MOD;
export const isChatOf = (terminal) => (node) => isChat(node) && node.content.props?.terminal === terminal;

export function terminalOfPane(doc, pane) {
  const node = placeOf(doc, (n) => n.id === pane)?.node;
  if (node && isChat(node)) return node.content.props?.terminal ?? null;
  return node?.content?.terminal ?? null;
}

export function pairOf(doc, terminal) {
  const term = placeOf(doc, isTerminal(terminal));
  const chat = placeOf(doc, isChatOf(terminal));
  if (!term || !chat || !term.parent || term.parent !== chat.parent || term.parent.type !== "row") return null;
  return { row: term.parent, terminal: term.node, chat: chat.node };
}

export const apartIn = (doc, terminal) =>
  !pairOf(doc, terminal) && Boolean(placeOf(doc, isTerminal(terminal))) && Boolean(placeOf(doc, isChatOf(terminal)));

const settled = (pair) => Boolean(pair.terminal.hidden) !== Boolean(pair.chat.hidden);
const shownOf = (pair) => (pair.terminal.hidden ? pair.chat : pair.terminal);
const hiddenOf = (pair) => (pair.terminal.hidden ? pair.terminal : pair.chat);

function show(pair, view) {
  const [shown, hidden] = view === "terminal" ? [pair.terminal, pair.chat] : [pair.chat, pair.terminal];
  delete shown.hidden;
  hidden.hidden = true;
  return { shown: shown.id, hidden: hidden.id };
}

const weightOf = (node) => (node.size === undefined ? 1 : node.size.weight);

// herdr's split puts the new pane into its target's row, a pair's row too.
function boxIn(pair, id, size) {
  const row = pair.row.children;
  row.splice(row.indexOf(pair.chat), 1);
  const box = { id, type: "row", children: [pair.terminal, pair.chat] };
  if (size) box.size = size;
  delete pair.terminal.size;
  delete pair.chat.size;
  row.splice(row.indexOf(pair.terminal), 1, box);
}

function bothShare(pair) {
  const weights = [weightOf(pair.terminal), weightOf(pair.chat)];
  return weights.every((w) => w !== undefined) ? { weight: weights[0] + weights[1] } : pair.terminal.size;
}

export function pairIn(doc, terminal, view, id) {
  const pair = pairOf(doc, terminal);
  if (!pair) return null;
  const crowded = pair.row.children.length > 2;
  if (settled(pair)) {
    if (!crowded) return null;
    boxIn(pair, id, shownOf(pair).size);
    return { shown: shownOf(pair).id, hidden: hiddenOf(pair).id };
  }
  if (crowded) boxIn(pair, id, bothShare(pair));
  return show(pair, view);
}

export function swapIn(doc, terminal) {
  const pair = pairOf(doc, terminal);
  if (!pair || !settled(pair)) return null;
  return show(pair, pair.chat.hidden ? "chat" : "terminal");
}

export function showTerminalIn(doc, terminal) {
  const pair = pairOf(doc, terminal);
  if (!pair || !settled(pair) || !pair.terminal.hidden) return null;
  return show(pair, "terminal");
}

// herdr keeps `hidden` on what is left of a pair whose other half went while no chat copy could see it.
// Another tool may hide a terminal too: only one `marked` as paired by campfire counts.
export function tidyIn(doc, marked) {
  const shown = [];
  const orphans = [];
  for (const tab of tabsOf(doc)) {
    if (tab.root) walk(tab.root, (node) => {
      if (!node.hidden || node.children) return;
      const chat = isChat(node);
      const terminal = chat ? node.content.props?.terminal : node.content?.terminal;
      if (typeof terminal !== "string" || (!chat && !marked(terminal))) return;
      const pair = pairOf(doc, terminal);
      if (pair && settled(pair) && (pair.terminal === node || pair.chat === node)) return;
      delete node.hidden;
      shown.push(node.id);
      if (chat && !placeOf(doc, isTerminal(terminal))) orphans.push(node.id);
    });
  }
  return shown.length ? { shown, orphans } : null;
}

// Whether the document holds the tabs and panes herdr shows: until it does,
// herdr has a change it has not written yet, and a write of ours would undo
// it. Ids of another machine live in that machine's document.
export function inStep(doc, panes, tabs) {
  const docTabs = new Set();
  const docPanes = new Set();
  for (const tab of tabsOf(doc)) {
    docTabs.add(tab.id);
    if (tab.root) walk(tab.root, (node) => {
      if (!node.children) docPanes.add(node.id);
    });
  }
  const same = (ids, set) => ids.length === set.size && ids.every((id) => set.has(id));
  return same(tabs.filter(onThisMachine), docTabs) && same(panes.filter(onThisMachine), docPanes);
}
