import { notify, panes, run, terminals } from "herdr";
import { helperAddress } from "./conversation.js";
import { editTidied } from "./layout.js";
import { MOD, isChatOf, placeOf, swapIn, terminalOfPane } from "./pair.js";

export const SWAP_NOTICES = {
  title: "Chat",
  noTerminal: "Kein Terminal: der Tausch gilt dem Terminal oder dem Chat, der die Tastatur hat.",
  unpaired: "Chat und Terminal dieses Terminals sind kein Paar: sie liegen nicht nebeneinander in einer Zeile, oder keiner der beiden ist versteckt.",
  noPane: "Das Terminal steht in keinem Bereich von herdr; neben ihm öffnet sich kein Chat.",
  noHelper: "Dieses Terminal hat keinen Helper-Prozess von campfire-claude, also keinen Chat.",
  waiting: "herdr hat seine letzte Änderung am Layout noch nicht gespeichert; versuch es gleich noch einmal.",
  failed: (reason) => `Chat und Terminal ließen sich nicht tauschen: ${reason}`,
};

const told = (body, level = "info") => notify({ title: SWAP_NOTICES.title, body, level });

export async function swapPair(asked, focus, wait) {
  let terminal = asked;
  let chat = false;
  const done = await editTidied((doc) => {
    terminal = asked ?? focus?.terminal ?? (focus?.pane ? terminalOfPane(doc, focus.pane) : null);
    chat = Boolean(terminal && placeOf(doc, isChatOf(terminal)));
    return terminal ? swapIn(doc, terminal) : null;
  }, { wait });
  if (done.waiting) return told(SWAP_NOTICES.waiting);
  if (done.result) return run("pane.focus", { pane: done.result.shown });
  if (!terminal) return told(SWAP_NOTICES.noTerminal);
  if (chat) return told(SWAP_NOTICES.unpaired);
  if (!helperAddress(terminals(), terminal)) return told(SWAP_NOTICES.noHelper);
  const pane = panes().find((p) => p.terminal === terminal)?.pane;
  if (!pane) return told(SWAP_NOTICES.noPane);
  return run("pane.split", { direction: "right", pane, mod: MOD, props: { terminal, start: "chat" } });
}
