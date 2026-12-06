import { exec, panes, run, spaces, terminals } from "herdr";
import { PAIRED_LABEL, inStep, tidyIn } from "./pair.js";
import { labelsOf } from "./terminals.js";
import { firstLine } from "../../lib/text.js";

export const LAYOUT_DOC = "herdr-app";
export const EDIT_TRIES = 20;
const HELLO = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } });
// hc connect takes its requests on stdin, which exec does not give a program.
const PIPED = String.raw`printf "%s\n%s\n" "$1" "$2" | hc connect`;

function parsed(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

async function rpc(method, params) {
  const request = JSON.stringify({ jsonrpc: "2.0", id: 2, method, params });
  const ran = await exec("sh", ["-c", PIPED, "sh", HELLO, request]);
  const answer = ran.stdout.split("\n").map(parsed).find((message) => message?.id === 2);
  if (!answer) throw new Error(firstLine(ran.stderr || ran.stdout) || `hc connect endete mit ${ran.code}`);
  if (answer.error) throw Object.assign(new Error(answer.error.message ?? `${method} schlug fehl`), { kind: answer.error.data?.kind ?? null });
  return answer.result;
}

const herdrTabs = () => spaces().flatMap((space) => space.tabs.map((tab) => tab.id));

export async function editLayout(edit, wait, giveUp = () => false, tried = 1) {
  const { value, version } = await rpc("doc.get", { name: LAYOUT_DOC });
  if (inStep(value, panes().map((pane) => pane.pane), herdrTabs())) {
    const result = edit(value);
    if (result === null) return { result };
    try {
      await rpc("doc.set", { name: LAYOUT_DOC, value, version });
      return { result };
    } catch (e) {
      if (e.kind !== "conflict") throw e;
    }
  }
  if (tried >= EDIT_TRIES || giveUp()) return { waiting: true };
  await wait();
  return editLayout(edit, wait, giveUp, tried + 1);
}

export async function editTidied(edit, { wait, giveUp, ownTerminal = null }) {
  const marked = (terminal) => terminal === ownTerminal || Boolean(labelsOf(terminals(), terminal)[PAIRED_LABEL]);
  let tidied = null;
  const done = await editLayout((doc) => {
    const result = edit(doc);
    tidied = tidyIn(doc, marked);
    return result || tidied ? { result } : null;
  }, wait, giveUp);
  if (done.waiting) return done;
  if (done.result) tidied?.orphans.forEach((pane) => run("pane.close", { pane }));
  return { result: done.result?.result ?? null };
}
