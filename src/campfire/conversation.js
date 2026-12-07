import { labelsOf } from "./terminals.js";
import { onThisMachine } from "../../lib/machine.js";

export const LABEL = "campfire";
export const CONVERSATION_PATH = "/conversation";
export const TOKEN_HEADER = "x-campfire-token";
export const VERBS = { send: "send", stop: "stop", takeBack: "take-back", discard: "discard", reply: "reply" };
export const APPROVAL_CHOICES = { once: "once", always: "always", reject: "reject" };
export const ON_SCREEN_HEADER = "x-campfire-on-screen";
export const NO_CAPABILITIES = { verbs: [], lanes: [] };
const HELPER_ADDRESS = /^(http:\/\/127\.0\.0\.1:\d{1,5})#([0-9a-f]{32})$/;

// A terminal of another machine is not served yet.
export function helperAddress(list, terminal) {
  if (!terminal || !onThisMachine(terminal)) return null;
  const label = labelsOf(list, terminal)[LABEL];
  return typeof label === "string" && HELPER_ADDRESS.test(label) ? label : null;
}

function conversationRequest(address, version, onScreen) {
  const [, origin, token] = HELPER_ADDRESS.exec(address);
  const asked = version === null ? "" : `?version=${version}`;
  return [`${origin}${CONVERSATION_PATH}${asked}`, { headers: { [TOKEN_HEADER]: token, ...(onScreen ? { [ON_SCREEN_HEADER]: "1" } : {}) } }];
}

const KINDS = new Set(["user", "answer", "output", "thinking"]);
const STATES = new Set(["busy", "waiting", "idle"]);
const isMessage = (m) =>
  typeof m?.id === "string" && typeof m.text === "string" && (m.state === "queued" || m.state === "returned" || (m.state === "failed" && typeof m.reason === "string"));
const words = (list) => (Array.isArray(list) ? list.filter((w) => typeof w === "string") : []);
const SHOWN_CHOICES = new Set(Object.values(APPROVAL_CHOICES));
const optional = (v) => v === undefined || typeof v === "string";
const isField = (f) => typeof f?.name === "string" && typeof f.text === "string";
const isApproval = (a) =>
  typeof a?.id === "string" && typeof a.tool === "string" && typeof a.command === "string" && [a.description, a.rule, a.agent].every(optional) &&
  (a.fields === undefined || (Array.isArray(a.fields) && a.fields.every(isField)));
const approvalOf = ({ id, tool, command, description, fields, rule, agent, choices }) => ({
  id, tool, command, ...(description ? { description } : {}), ...(fields?.length ? { fields: fields.map(({ name, text }) => ({ name, text })) } : {}),
  ...(rule ? { rule } : {}), ...(agent ? { agent } : {}),
  choices: words(choices).filter((c) => SHOWN_CHOICES.has(c) && (c !== APPROVAL_CHOICES.always || rule)),
});
const isRow = (row) =>
  typeof row?.id === "string" && KINDS.has(row.kind) && typeof row.text === "string" && (row.ms === undefined || (row.kind === "thinking" && Number.isFinite(row.ms)));

function readRows(rows) {
  const read = rows.filter(isRow);
  return { rows: read, dropped: rows.length - read.length };
}

// Asked with the version it holds, the helper leaves the rows out: the
// answer then has no rows of its own.
function parseConversation(text, asked) {
  const answer = JSON.parse(text);
  const version = Number.isInteger(answer?.version) ? answer.version : null;
  const rows = answer?.rows;
  if (!Array.isArray(rows) && (version === null || version !== asked)) throw new Error("keine Zeilen in der Antwort");
  const live = answer?.live;
  const liveRows = readRows(Array.isArray(live?.rows) ? live.rows : []);
  return {
    version,
    capabilities: { verbs: words(answer?.capabilities?.verbs), lanes: words(answer?.capabilities?.lanes) },
    ...(Array.isArray(rows) ? readRows(rows) : {}),
    live: {
      connected: live?.connected === true,
      state: STATES.has(live?.state) ? live.state : "idle",
      answering: live?.answering === true,
      rows: liveRows.rows,
      dropped: liveRows.dropped,
      messages: Array.isArray(live?.messages) ? live.messages.filter(isMessage).map(({ id, text, state, reason }) => ({ id, text, state, ...(state === "failed" ? { reason } : {}) })) : [],
      unstopped: typeof live?.unstopped === "string" ? live.unstopped : "",
      approvals: Array.isArray(live?.approvals) ? live.approvals.filter(isApproval).map(approvalOf).filter((a) => a.choices.length > 0) : [],
    },
  };
}

function jsonOf(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function helperError(body) {
  const error = jsonOf(body)?.error;
  return typeof error === "string" ? error.trim() : "";
}

const helperFailure = (status, body) => helperError(body) || `der Helper-Prozess antwortete mit ${status}`;

export async function tellHelper(address, verb, body) {
  const [, origin, token] = HELPER_ADDRESS.exec(address);
  try {
    const response = await fetch(`${origin}/${verb}`, { method: "POST", headers: { [TOKEN_HEADER]: token, "content-type": "application/json" }, body: JSON.stringify(body) });
    const said = await response.text();
    return response.ok ? { ok: true, went: jsonOf(said)?.went === true } : { ok: false, reason: helperFailure(response.status, said) };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export async function askHelper(address, version = null, onScreen = false) {
  try {
    const response = await fetch(...conversationRequest(address, version, onScreen));
    const body = await response.text();
    return response.ok ? { status: "ready", ...parseConversation(body, version) } : { status: "failed", reason: helperFailure(response.status, body) };
  } catch (e) {
    return { status: "failed", reason: e.message };
  }
}
