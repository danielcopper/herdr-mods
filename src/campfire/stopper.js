import { agents, hc } from "herdr";
import { VERBS } from "./conversation.js";
import { onThisMachine } from "../../lib/machine.js";

export const STOP_CHECK_MS = 100;
export const STOP_CHECKS = 30;
export const STOP_REPEAT_MS = 1000;
export const STOP_TEXT = {
  running: `die Sitzung arbeitet nach ${(STOP_CHECKS * STOP_CHECK_MS) / 1000} s noch`,
};

const RUNNING = new Set(["working", "blocked"]);

// Escape is the person's own Stop: unlike $.turn.abort it also ends a Code Mode script that outlives the turn, and the
// dialog that script raised.
export class Stopper {
  constructor(chat, answering) {
    this.chat = chat;
    this.answering = answering;
    this.last = null;
  }

  status() {
    return agents().find((a) => a.address === this.chat.terminal)?.status ?? null;
  }

  reportsRunning() {
    return RUNNING.has(this.status());
  }

  running() {
    const status = this.status();
    return status === null ? this.answering() : RUNNING.has(status);
  }

  async stop(cx) {
    const terminal = this.chat.terminal;
    if (!terminal || !onThisMachine(terminal)) return this.chat.tell(VERBS.stop, {});
    // At an idle prompt a second Escape within about half a second opens Rewind or clears the prompt.
    if (!this.running()) return this.answering() ? this.chat.tell(VERBS.stop, {}) : { ok: true };
    if (this.last !== null && Date.now() - this.last < STOP_REPEAT_MS) return { ok: true };
    const at = Date.now();
    this.last = at;
    const pressed = await hc(["keys", terminal, "esc"]).then((ran) => ran.code === 0, () => false);
    if (!pressed) {
      if (this.last === at) this.last = null;
      return this.chat.tell(VERBS.stop, {});
    }
    for (let i = 0; i < STOP_CHECKS; i++) {
      if (!this.running()) return { ok: true };
      await cx.sleep(STOP_CHECK_MS);
    }
    return this.running() ? { ok: false, reason: STOP_TEXT.running } : { ok: true };
  }
}
