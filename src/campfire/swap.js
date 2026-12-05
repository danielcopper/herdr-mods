import { notify, panes, run, terminals } from "herdr";
import { helperAddress } from "./conversation.js";
import { editLayout } from "./layout.js";
import { MOD, isChatOf, placeOf, swapIn, terminalOfPane } from "./pair.js";

export const SWAP_NOTICES = {
  title: "Chat",
  noHelper: "Dieses Terminal hat keinen Helper-Prozess von campfire-claude, also keinen Chat.",
  waiting: "herdr hat seine letzte Änderung am Layout noch nicht gespeichert; versuch es gleich noch einmal.",
  failed: (reason) => `Chat und Terminal ließen sich nicht tauschen: ${reason}`,
};

const told = (body, level = "info") => notify({ title: SWAP_NOTICES.title, body, level });

export async function swapPair(asked, focus, wait) {
  let terminal = asked;
  let chat = false;
  const done = await editLayout((doc) => {
    terminal = asked ?? focus?.terminal ?? (focus?.pane ? terminalOfPane(doc, focus.pane) : null);
    if (!terminal) return null;
    chat = Boolean(placeOf(doc, isChatOf(terminal)));
    return swapIn(doc, terminal);
  }, wait);
  if (done.waiting) return told(SWAP_NOTICES.waiting);
  if (done.result) return run("pane.focus", { pane: done.result });
  if (!terminal || chat) return null;
  if (!helperAddress(terminals(), terminal)) return told(SWAP_NOTICES.noHelper);
  const pane = panes().find((p) => p.terminal === terminal)?.pane;
  return pane ? run("pane.split", { direction: "right", pane, mod: MOD, props: { terminal, start: "chat" } }) : null;
}
