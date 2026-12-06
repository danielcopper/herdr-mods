import { checking, focused, hc, notify, panes, run, terminals } from "herdr";
import { editTidied } from "./layout.js";
import { CHAT_LABEL, PAIRED_LABEL, apartIn, isChatOf, pairIn, placeOf, showTerminalIn } from "./pair.js";
import { SWAP_NOTICES } from "./swap.js";
import { labelsOf } from "./terminals.js";
import { onThisMachine } from "../../lib/machine.js";
import { firstLine } from "../../lib/text.js";

export const PAIR_WAIT_MS = 100;
export const CLOSE_WAIT_MS = 10;
// herdr cancels close() 250 ms after it starts it: the rest is for the read under way and the notification.
export const CLOSE_GIVE_UP_MS = 150;
export const PAIR_BACKOFF_WATCHES = 30;
export const WAITING_ROUNDS = 3;
// Long enough for the helper process of a restart inside the process, /clear or /resume to name itself again.
export const NO_HELPER_WATCHES = 10;

export const PAIR_NOTICES = {
  unpaired: (reason) => `Chat und Terminal ließen sich nicht verbinden: ${reason}`,
  apart: "Chat und Terminal liegen nicht nebeneinander in einer Zeile: sie sind kein Paar, und der Tausch geht hier nicht.",
  waiting: "herdr hat seine letzte Änderung am Layout noch nicht gespeichert; Chat und Terminal warten darauf, ein Paar zu werden.",
  unlabeled: (reason) => `Die Labels ${CHAT_LABEL} und ${PAIRED_LABEL} des Terminals ließen sich nicht schreiben: ${reason}`,
  unfreed: (reason) => `Das Label ${CHAT_LABEL} des Terminals ließ sich nicht löschen: ${reason}`,
  closed: (reason) => `Der Chat ist zu, sein Terminal blieb versteckt: ${reason}`,
};

async function labelFailure(terminal, labels) {
  const ran = await hc(["label", terminal, ...Object.entries(labels).map(([key, value]) => `${key}=${value}`)]).catch((e) => ({ code: -1, stdout: "", stderr: e.message }));
  return ran.code === 0 ? "" : firstLine(ran.stderr || ran.stdout) || `hc label endete mit ${ran.code}`;
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const freshId = () => `s${hex(crypto.getRandomValues(new Uint8Array(16)))}`;

export class PairKeeper {
  constructor(terminal, startOf) {
    this.terminal = terminal;
    this.startOf = startOf;
    this.pane = null;
    this.problem = "";
    this.pairing = false;
    this.panesSeen = null;
    this.rounds = 0;
    this.skip = 0;
    this.helperless = 0;
    this.terminalDue = false;
    this.terminalShown = false;
    this.closing = false;
  }

  watch(address, cx) {
    this.helperless = address ? 0 : this.helperless + 1;
    if (this.helperless === NO_HELPER_WATCHES) this.terminalDue = true;
    this.keep(cx);
    this.followTerminal();
  }

  keep(cx) {
    if (this.pairing || !onThisMachine(this.terminal) || checking()) return;
    const seen = panes().map((p) => p.pane).sort().join(" ");
    if (seen === this.panesSeen && !this.terminalDue) return;
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    this.pairing = true;
    cx.spawn(async (cx) => {
      const view = await this.startOf();
      const showTerminal = this.terminalDue;
      let pane = null;
      let apart = false;
      try {
        const done = await editTidied((doc) => {
          const made = pairIn(doc, this.terminal, view, freshId());
          pane = placeOf(doc, isChatOf(this.terminal))?.node.id ?? null;
          apart = apartIn(doc, this.terminal);
          return (showTerminal ? showTerminalIn(doc, this.terminal) : null) ?? made;
        }, { wait: () => cx.sleep(PAIR_WAIT_MS), ownTerminal: this.terminal });
        if (done.waiting) this.retry(PAIR_NOTICES.waiting, WAITING_ROUNDS);
        else {
          this.panesSeen = seen;
          if (showTerminal) this.terminalDue = false;
          this.rounds = 0;
          this.problem = apart ? PAIR_NOTICES.apart : "";
          this.keyboardTo(done.result);
        }
      } catch (e) {
        this.retry(PAIR_NOTICES.unpaired(firstLine(e.message)), 1);
      }
      if (pane) await this.own(pane);
      this.pairing = false;
      cx.notify();
    });
  }

  retry(problem, shownAfter) {
    this.rounds++;
    this.skip = Math.min(2 ** (this.rounds - 1), PAIR_BACKOFF_WATCHES);
    if (this.rounds >= shownAfter) this.problem = problem;
  }

  // herdr gives the keyboard to the pane a split opens, which may be the one hidden.
  keyboardTo(paired) {
    if (paired && focused()?.pane === paired.hidden) run("pane.focus", { pane: paired.shown });
  }

  async own(pane) {
    this.pane = pane;
    const labels = labelsOf(terminals(), this.terminal);
    if (labels[CHAT_LABEL] === pane && labels[PAIRED_LABEL]) return;
    const failure = await labelFailure(this.terminal, { [CHAT_LABEL]: pane, [PAIRED_LABEL]: "1" });
    if (failure) this.problem = PAIR_NOTICES.unlabeled(failure);
  }

  // Else the chat, maybe hidden, would hold the pair's place alone.
  followTerminal() {
    if (!this.pane || this.closing) return;
    if (panes().some((p) => p.terminal === this.terminal)) this.terminalShown = true;
    else if (this.terminalShown) {
      this.closing = true;
      run("pane.close", { pane: this.pane });
    }
  }

  // herdr has removed a closed chat's pane first; on quit it is still there.
  async close(cx) {
    if (!this.pane || panes().some((p) => p.pane === this.pane)) return;
    const until = Date.now() + CLOSE_GIVE_UP_MS;
    const told = (body) => notify({ title: SWAP_NOTICES.title, body, level: "error" });
    if (labelsOf(terminals(), this.terminal)[CHAT_LABEL] === this.pane) {
      const failure = await labelFailure(this.terminal, { [CHAT_LABEL]: "" });
      if (failure) told(PAIR_NOTICES.unfreed(failure));
    }
    try {
      const done = await editTidied(() => null, { wait: () => cx.sleep(CLOSE_WAIT_MS), giveUp: () => Date.now() >= until, ownTerminal: this.terminal });
      if (done.waiting) told(PAIR_NOTICES.closed(SWAP_NOTICES.waiting));
    } catch (e) {
      told(PAIR_NOTICES.closed(firstLine(e.message)));
    }
  }
}
