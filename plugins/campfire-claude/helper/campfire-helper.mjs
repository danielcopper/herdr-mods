#!/usr/bin/env node
// Usage: campfire-helper.mjs --terminal <t7> --transcript <session.jsonl>
//   CLAUDE_PID, when set, is the session's process: the helper ends with it.
//   CAMPFIRE_ASK_WAIT_MS, when set, replaces the 9 minutes an ask waits.
//
// Listens on 127.0.0.1 and names itself in the terminal's label, and on
// stdout as "campfire-helper: serving <address>", as
// http://127.0.0.1:<port>#<token>; every request carries the token in the
// x-campfire-token header.
//
// POST /live takes { seq, events: [...] }, what the Claude Code mod reports
// of the session as it happens (plugins/campfire-claude/hooks/register.ts),
// its reports numbered from 1.
//
// The chat's verbs (docs/adr/0001-one-protocol-between-a-chat-and-its-helper.md):
// POST /send takes { id, text, lane }, a message the chat sends, its lane
// "steer" (into the running answer, or a turn of its own while the session is
// idle) or "queue" (to wait until the session is idle); sent to the steer
// lane, a queued message leaves the queue. POST /stop {} stops the running
// answer. POST /take-back { id } and POST /discard { id } take a queued,
// failed or returned message out of what the helper holds, the chat putting
// its text back into the text field or dropping it. The helper hands each to
// the Claude Code mod as a line on stdout,
// "campfire-helper: <send|stop|take-back|discard> <JSON>" (a take-back or
// discard only of a queued message). A take-back or discard of a queued
// message is answered only once the mod reports it took the message out of
// its queue ("taken-out": {}) or that the session had taken it ("went":
// { went: true }, the message then served as sent); one of a message the chat
// sent that is not queued, or that the helper served as sent and has let go
// since, is answered { went: true } at once; with no report within 5 s,
// 504 { error }, and a take-out the mod reports later serves the message as
// returned, also where a hello meant it failed meanwhile. It answers
// 409 { error } to a /send of a message it holds that it cannot send again or
// whose take-out is under way, to a /take-back or /discard of an id it holds
// no queued, failed or returned message of, and to one of a message whose
// take-out is under way. POST /reply { id, choice } answers an approval with
// one of its choices, "once", "always" (only where it names a rule) or
// "reject", as the answer to the mod's waiting /ask; 409 { error } where it
// is no longer open.
//
// POST /ask { id, tool, command, description?, fields?, rule?, agent?,
// onScreenOnly? } is the Claude Code mod holding an approval for the chat:
// command is the field the tool's dialog heads with, or another tool's whole
// input as JSON, and fields ([{ name, text }]) every other field of the
// input. The helper serves it until the request is answered, with
// { choice } once the chat replies, { gone: true } once the mod reports it
// "answered" in the terminal, { release: true } for one onScreenOnly where no
// chat has said it is on screen (the header x-campfire-on-screen: 1 on a read
// it answered) for 3 s since the later of the request's arrival and the last
// such read, or { wait: true } after 9 minutes, short of the mod's
// ten-minute fetch, which the mod asks again with the same id within 5 s. A
// request whose connection closes unanswered is withdrawn, and a hello that
// names the ids the mod still holds (held) answers every other one
// { gone: true }.
//
// GET /conversation answers { version, capabilities: { verbs, lanes }, rows:
// [{ id, kind, text, command? }], live: { connected, state, answering, rows } }.
// capabilities: the verbs and lanes the Claude Code mod carries out. rows:
// kind "user" for a message the person typed or a command they ran (that one
// with command: true), "answer" for an answer's text, "output" for what a
// built-in or shell command wrote, in the order the transcript holds
// them, and "thinking" (with its length in ms) for a thinking the mod
// reported, before the answer it led to, or, where no saved answer follows
// it in its turn, after the row that was last when the turn ended or the
// next one began. version changes with rows; asked with ?version=<n> while
// it is still n, the answer leaves rows out. live:
// whether the mod is connected (from its hello until a report goes
// missing or fails), the session's state (busy, waiting or idle), whether an
// answer runs (a turn of the conversation, not a sub-agent's, that the mod
// reported started, or its hello named, and has not reported ended), and the
// rows of the turn under way that the transcript does not hold yet: a
// thinking (without ms while it lasts), an answer's text so far, and a
// message the chat sent that the mod is sending or has sent; and, where
// there are any, messages: [{ id, text, state }], each a message the mod
// holds until the session is idle ("queued"), could not send ("failed",
// with its reason), or held when the terminal's conversation changed
// ("returned", for the chat to take back); and unstopped, the reason the last
// stop asked for did not stop the running answer, while the session is not
// idle, until a turn ends or the next stop is asked for; and, where there are
// any, approvals: [{ id, tool, command, description?, fields?, rule?, agent?,
// choices }],
// the open ones in the order they came.
// Where it cannot read the transcript, 500 { error }, the error also on
// stderr.

import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

const LABEL = "campfire";
const TOKEN_HEADER = "x-campfire-token";
const PARENT_POLL_MS = 2000;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
// herdr-core terminals.rs: t, a digit 1-9, then digits and consonants other than l.
const TERMINAL_ID = /^t[1-9][\dbcdfghjkmnpqrstvwxyz]*$/;

function options(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { terminal: { type: "string" }, transcript: { type: "string" } }, strict: true }));
  } catch (e) {
    throw new Error(`campfire-helper: ${e.message}`);
  }
  if (!values.terminal || !values.transcript) throw new Error("campfire-helper: --terminal and --transcript are required");
  if (!TERMINAL_ID.test(values.terminal)) throw new Error(`campfire-helper: --terminal ${JSON.stringify(values.terminal)} is no herdr terminal id`);
  const projects = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  const transcript = resolve(values.transcript);
  if (!transcript.startsWith(projects + sep) || extname(transcript) !== ".jsonl") {
    throw new Error(`campfire-helper: --transcript must name a .jsonl file under ${projects}`);
  }
  return { terminal: values.terminal, transcript };
}

const COMMAND_NAME = /<command-name>([\s\S]*?)<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;

function commandOf(text) {
  const name = COMMAND_NAME.exec(text)?.[1].trim().replace(/^\//, "");
  if (!name) return null;
  const args = COMMAND_ARGS.exec(text)?.[1].trim();
  return args ? `/${name} ${args}` : `/${name}`;
}

const COMMAND = /^\s*<command-name>/;
const OUTPUT = /^\s*<local-command-stdout>([\s\S]*?)<\/local-command-stdout>\s*$/;
const COLORS = /\x1b\[[0-9;]*m/g;

const outputOf = (text) => OUTPUT.exec(text)?.[1].replace(COLORS, "").trim();
// The chat draws an output as Markdown, which joins a paragraph's lines.
const hardBreaks = (text) => text.replace(/([^\n])\n(?=[^\n])/g, "$1  \n");

const SHELL = /^\s*<bash-(?:input|stdout|stderr)>/;
const SHELL_INPUT = /^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*$/;
const SHELL_STREAMS = [/<bash-stdout>([\s\S]*?)<\/bash-stdout>/, /<bash-stderr>([\s\S]*?)<\/bash-stderr>/];
const ESC = String.fromCodePoint(0x1b);
const CSI = String.fromCodePoint(0x9b);
const ST = String.fromCodePoint(0x9c);
const BEL = String.fromCodePoint(0x07);
const STRING_INTRODUCERS = "PX^_";

const codeIn = (text, i, low, high) => {
  const code = text.codePointAt(i);
  return code >= low && code <= high;
};

function runEnd(text, from, low, high) {
  let i = from;
  while (codeIn(text, i, low, high)) i++;
  return i;
}

// ECMA-48: parameter bytes 0x30-0x3F, then intermediate bytes 0x20-0x2F, then a final byte 0x40-0x7E.
function controlSequenceEnd(text, from) {
  const final = runEnd(text, runEnd(text, from, 0x30, 0x3f), 0x20, 0x2f);
  return codeIn(text, final, 0x40, 0x7e) ? final + 1 : -1;
}

function stringEnd(text, from, osc) {
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === ST || (osc && char === BEL)) return i + 1;
    if (char === ESC && text[i + 1] === "\\") return i + 2;
    if (char === ESC && osc) return -1;
  }
  return -1;
}

function sequenceEnd(text, i, lastStringEnd) {
  if (text[i] === CSI) return controlSequenceEnd(text, i + 1);
  if (text[i] !== ESC) return -1;
  const kind = text[i + 1];
  let end = -1;
  if (kind === "[") end = controlSequenceEnd(text, i + 2);
  else if (kind === "]") end = stringEnd(text, i + 2, true);
  else if (STRING_INTRODUCERS.includes(kind) && lastStringEnd >= i + 2) end = stringEnd(text, i + 2, false);
  if (end >= 0) return end;
  const final = runEnd(text, i + 1, 0x20, 0x2f);
  return codeIn(text, final, 0x30, 0x7e) ? final + 1 : -1;
}

function withoutEscapes(text) {
  // A DCS, SOS, PM or APC with no terminator after it is no sequence; found once here, a run of them stays linear.
  const lastStringEnd = Math.max(text.lastIndexOf(ST), text.lastIndexOf(`${ESC}\\`));
  let kept = "";
  let from = 0;
  let i = 0;
  while (i < text.length) {
    const end = sequenceEnd(text, i, lastStringEnd);
    if (end < 0) {
      i++;
    } else {
      kept += text.slice(from, i);
      from = end;
      i = end;
    }
  }
  return kept + text.slice(from);
}

function withoutOuterBlanks(text) {
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") start = i + 1;
    else if (text[i] !== " " && text[i] !== "\t") break;
  }
  return text.slice(start).trimEnd();
}

function shown(line) {
  let end = line.length;
  while (line[end - 1] === "\r") end--;
  return line.slice(line.lastIndexOf("\r", end - 1) + 1, end);
}

const terminalOf = (text) => withoutOuterBlanks(withoutEscapes(text).split(/\r?\n/).map(shown).join("\n"));

function codeBlock(text) {
  let longest = 2;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

// Claude Code saves a `!` command and its output as user rows without an origin.
function shellRowOf(line, text) {
  const command = SHELL_INPUT.exec(text)?.[1].trim();
  if (command !== undefined) return command ? { id: line.uuid, kind: "user", text: `! ${command}`, command: true } : null;
  const output = SHELL_STREAMS.map((stream) => terminalOf(stream.exec(text)?.[1] ?? ""))
    .filter(Boolean)
    .join("\n");
  return output ? { id: line.uuid, kind: "output", text: codeBlock(output) } : null;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n\n");
}

// Claude Code saves a built-in command and its output as system rows, or as user
// rows without an origin; an output for the terminal only (isDisplayOnly) is
// saved again as Markdown in the meta row after it.
function commandRowOf(line, text, displayOnly) {
  if (COMMAND.test(text)) return { id: line.uuid, kind: "user", text: commandOf(text) ?? text, command: true };
  const output = outputOf(text);
  if (output === undefined) return null;
  if (line.isDisplayOnly) {
    displayOnly.add(line.uuid);
    return null;
  }
  return output ? { id: line.uuid, kind: "output", text: hardBreaks(output) } : null;
}

// A plugin's prompt submitted as the person's own words is one: campfire-claude submits the chat's messages so.
const typedBy = (origin) => origin?.kind === "human" || (origin?.kind === "plugin" && origin.asUser === true);

function userRowOf(line, displayOnly) {
  const text = textOf(line.message?.content);
  if (line.isMeta) return displayOnly.has(line.parentUuid) && text.trim() ? { id: line.uuid, kind: "output", text } : null;
  if (typedBy(line.origin)) {
    const command = commandOf(text);
    if (command) return { id: line.uuid, kind: "user", text: command, command: true };
    return text.trim() ? { id: line.uuid, kind: "user", text } : null;
  }
  if (line.origin) return null;
  return SHELL.test(text) ? shellRowOf(line, text) : commandRowOf(line, text, displayOnly);
}

// Claude Code saves a message that went into a running answer as an attachment of that answer's turn.
function sentInRowOf(line) {
  const sent = line.attachment;
  if (sent?.type !== "queued_command" || sent.commandMode !== "prompt" || !typedBy(sent.origin)) return null;
  const text = textOf(sent.prompt);
  return text.trim() ? { id: line.uuid, kind: "user", text } : null;
}

function rowOf(line, displayOnly) {
  if (line.isSidechain || typeof line.uuid !== "string" || !line.uuid) return null;
  if (line.type === "system" && line.subtype === "local_command" && typeof line.content === "string") {
    return commandRowOf(line, line.content, displayOnly);
  }
  if (line.type === "user") return userRowOf(line, displayOnly);
  if (line.type === "attachment") return sentInRowOf(line);
  if (line.type === "assistant") {
    const text = textOf(line.message?.content);
    return text.trim() ? { id: line.uuid, kind: "answer", text } : null;
  }
  return null;
}

function conversationOf(jsonl) {
  const rows = [];
  const displayOnly = new Set();
  for (const raw of jsonl.split("\n")) {
    if (!raw.trim()) continue;
    let line;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    const row = rowOf(line, displayOnly);
    if (row) rows.push(row);
  }
  return { rows };
}

async function readConversation(path) {
  try {
    return conversationOf(await readFile(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { rows: [] };
    throw e;
  }
}

function hc(args) {
  const r = spawnSync("hc", args, { encoding: "utf8", timeout: 10000 });
  if (r.error) throw new Error(`hc ${args[0]}: ${r.error.message}`);
  if (r.status !== 0) {
    const said = (r.stderr || r.stdout).trim() || `exit ${r.status}`;
    throw new Error(`hc ${args[0]}: ${said}`);
  }
  return r.stdout;
}

function label(terminal, address) {
  hc(["label", terminal, `${LABEL}=${address}`]);
}

// Another helper of the same terminal may have taken the label since.
function unlabel(terminal, address) {
  try {
    const now = JSON.parse(hc(["get", terminal, "--json"]))?.labels?.[LABEL];
    if (now === address) hc(["label", terminal, `${LABEL}=`]);
  } catch {
    // The terminal or herdr-core may be gone; the helper ends either way.
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

function holds(given, token) {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function savedRows(path) {
  let seen = null;
  let rows = [];
  return async () => {
    let now;
    try {
      const { size, mtimeMs } = await stat(path);
      now = `${size}:${mtimeMs}`;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      now = "none";
    }
    if (now !== seen) {
      rows = (await readConversation(path)).rows;
      seen = now;
    }
    return { rows, seen };
  };
}

const STATES = new Set(["busy", "waiting", "idle"]);
const MESSAGE_EVENTS = new Set(["queued", "sent", "unsent"]);
const SHOWN_MESSAGES = new Set(["queued", "failed", "returned"]);
const NOT_HELD = "campfire-claude hält sie nicht mehr";
const NO_ANSWER = "campfire-claude hat nicht geantwortet";
const SENT_ALREADY = "sie ist schon gesendet";
const TAKING_OUT = "campfire-claude nimmt sie gerade heraus";
const NOT_THERE = "der Helper-Prozess hält sie nicht";
const HOLD_MS = 5000;
const LEFT = new Set(["taken-out", "went"]);
const CAPABILITIES = { verbs: ["send", "stop", "take-back", "discard", "reply"], lanes: ["steer", "queue"] };
const LANES = new Set(CAPABILITIES.lanes);
const userIds = (rows) => new Set(rows.filter((r) => r.kind === "user").map((r) => r.id));
const isText = (v) => typeof v === "string";
const isTime = (v) => Number.isFinite(v);

// What the Claude Code mod reported, against the transcript: the blocks of
// the turn under way (thinking, an answer's text; a tool call only ends the
// block before it), and the finished thinking kept. An answer block counts
// as saved once the transcript holds an answer of the same text that was
// not there when its turn began. A message the chat sent stays until the
// transcript holds a row of the person's of its text that was not there when
// it was sent, or the mod has sent it and a turn ends.
class Live {
  connected = false;
  status = "idle";
  turn = null;
  kept = [];
  changes = 0;
  counts = { thinking: 0, answer: 0 };
  lastAt = 0;
  seq = 0;
  skipping = false;
  messages = new Map();
  dropped = new Set();
  delivered = new Set();
  leaving = new Map();
  claimed = new Set();
  order = 0;
  unstopped = null;
  runningTurn = null;

  numbered(seq) {
    if (!Number.isInteger(seq)) return;
    if (seq !== this.seq + 1) this.broken();
    this.seq = seq;
  }

  // A report missing, or taken only in part, leaves holes in the turn under
  // way: it goes, and the rest of it is left out; the mod's next hello
  // connects again.
  broken() {
    this.connected = false;
    this.turn = null;
    this.runningTurn = null;
    this.skipping = true;
  }

  begin(id, rows) {
    this.finish(rows);
    this.turn = { id, known: new Set(rows.filter((r) => r.kind === "answer").map((r) => r.id)), blocks: [] };
  }

  // Answers that never reached the transcript are dropped.
  finish(rows) {
    if (!this.turn) return;
    this.close(this.turn.blocks, this.lastAt);
    for (const block of this.turn.blocks) if (block.kind === "thinking" && !block.kept) this.keep(block, { after: rows.at(-1)?.id });
    this.turn = null;
  }

  close(blocks, at) {
    for (const block of blocks) if (block.end === undefined) block.end = Math.max(block.at, at);
  }

  keep(block, anchor) {
    block.kept = true;
    this.changes++;
    this.kept.push({ id: block.id, text: block.text, ms: block.end - block.at, ...anchor });
  }

  stepBlocks(e) {
    return this.turn.blocks.filter((b) => b.step === e.step);
  }

  piece(e, rows) {
    if (!isText(e.text) || !Number.isInteger(e.step) || !Number.isInteger(e.index)) return;
    if (this.turn?.id !== e.turn) this.begin(e.turn, rows);
    let block = this.stepBlocks(e).find((b) => b.index === e.index);
    if (!block) {
      this.close(this.stepBlocks(e), e.at);
      const kind = e.type === "text" ? "answer" : "thinking";
      block = { id: `${kind}-${++this.counts[kind]}`, kind, step: e.step, index: e.index, text: "", at: e.at, order: ++this.order };
      this.turn.blocks.push(block);
    }
    if (block.end === undefined) block.text += e.text;
  }

  send(id, text, lane, rows) {
    const state = this.messages.get(id)?.state;
    if (state !== undefined && state !== "failed" && !(state === "queued" && lane === "steer")) return false;
    this.dropped.delete(id);
    this.messages.set(id, { id, text, state: "sending", order: ++this.order, known: userIds(rows) });
    return true;
  }

  leave(id, verb) {
    if (this.leaving.get(id)?.late === false) return null;
    const entry = { verb, late: false };
    entry.done = new Promise((answer) => (entry.answer = answer));
    this.leaving.set(id, entry);
    return entry;
  }

  left(e) {
    const entry = this.leaving.get(e.id);
    const message = this.messages.get(e.id);
    this.leaving.delete(e.id);
    const held = message?.state === "queued" || message?.state === "failed";
    if (held) delete message.reason;
    if (e.type === "went") {
      if (held) Object.assign(message, { state: "sent", order: ++this.order });
      return entry?.late ? undefined : entry?.answer({ went: true });
    }
    if (held && entry?.late) message.state = "returned";
    else if (held) {
      this.messages.delete(e.id);
      this.dropped.add(e.id);
    }
    if (entry && !entry.late) entry.answer({});
  }

  takeOut(id) {
    const state = this.messages.get(id)?.state;
    if (!SHOWN_MESSAGES.has(state)) return null;
    this.messages.delete(id);
    this.dropped.add(id);
    return state;
  }

  told(e, rows) {
    const message = this.messages.get(e.id);
    if (e.type === "queued" && message?.state === "sending") message.state = "queued";
    else if (e.type === "sent" && message) Object.assign(message, { state: "sent", order: ++this.order });
    else if (e.type === "unsent" && message) Object.assign(message, { state: "failed", reason: isText(e.reason) ? e.reason : "" });
  }

  // The messages the mod holds, as its hello names them: a queued one it no longer holds has failed, unless a report after the hello says otherwise.
  held(queued, rows) {
    const held = new Map(this.named(queued).map((m) => [m.id, m]));
    for (const message of this.messages.values()) {
      if (message.state === "queued" && !held.has(message.id)) Object.assign(message, { state: "failed", reason: NOT_HELD });
    }
    for (const { id, text } of held.values()) {
      const message = this.messages.get(id);
      if (message) {
        message.state = "queued";
        delete message.reason;
      } else this.messages.set(id, { id, text, state: "queued", order: ++this.order, known: userIds(rows) });
    }
  }

  named(messages) {
    return messages.filter((m) => isText(m?.id) && isText(m.text) && !this.dropped.has(m.id));
  }

  returned(messages) {
    for (const { id, text } of this.named(messages)) this.messages.set(id, { id, text, state: "returned", order: ++this.order, known: new Set() });
  }

  stopping() {
    this.unstopped = null;
  }

  take(e, rows) {
    if (e?.type === "hello" || e?.type === "state") return this.sessionState(e, rows);
    if (MESSAGE_EVENTS.has(e?.type) && isText(e.id)) return this.told(e, rows);
    if (LEFT.has(e?.type) && isText(e.id)) return this.left(e);
    if (e?.type === "unstopped") return this.notStopped(e);
    if (e?.type === "turn" && isText(e.turn)) this.runningTurn = e.turn;
    if (e?.type === "end") this.turnEnded(e);
    if (isText(e?.turn) && isTime(e.at)) this.turnEvent(e, rows);
  }

  sessionState(e, rows) {
    const hello = e.type === "hello";
    if (hello) Object.assign(this, { connected: true, runningTurn: isText(e.turn) ? e.turn : null });
    if (STATES.has(e.state)) this.status = e.state;
    if (this.status === "idle") this.unstopped = null;
    if (!hello) return;
    this.held(Array.isArray(e.queued) ? e.queued : [], rows);
    if (Array.isArray(e.returned)) this.returned(e.returned);
  }

  notStopped(e) {
    if (this.status !== "idle") this.unstopped = isText(e.reason) ? e.reason : "";
  }

  turnEnded(e) {
    if (e.turn === this.runningTurn) this.runningTurn = null;
    this.unstopped = null;
    for (const message of this.messages.values()) {
      if (message.state !== "sent") continue;
      this.delivered.add(message.id);
      this.messages.delete(message.id);
    }
  }

  turnEvent(e, rows) {
    if (this.skipping && e.type !== "turn") return;
    this.skipping = false;
    this.lastAt = Math.max(this.lastAt, e.at);
    if (e.type === "turn") this.begin(e.turn, rows);
    else if (e.type === "text" || e.type === "thinking") this.piece(e, rows);
    else if (this.turn?.id !== e.turn) return;
    else if (e.type === "tool" || e.type === "stop") this.close(this.stepBlocks(e), e.at);
    else if (e.type === "end") {
      this.close(this.turn.blocks, e.at);
      this.turn.ended = true;
    }
  }

  settle(rows) {
    for (const message of this.messages.values()) {
      if (message.state !== "sending" && message.state !== "sent") continue;
      const saved = rows.find((r) => r.kind === "user" && !message.known.has(r.id) && !this.claimed.has(r.id) && r.text.trim() === message.text.trim());
      if (!saved) continue;
      this.claimed.add(saved.id);
      this.delivered.add(message.id);
      this.messages.delete(message.id);
    }
    if (!this.turn) return;
    const claimed = new Set(this.turn.blocks.map((b) => b.saved).filter(Boolean));
    const fresh = rows.filter((r) => r.kind === "answer" && !this.turn.known.has(r.id));
    for (const block of this.turn.blocks) {
      if (block.kind !== "answer" || block.saved || block.end === undefined) continue;
      block.saved = fresh.find((r) => !claimed.has(r.id) && r.text === block.text)?.id;
      if (block.saved) claimed.add(block.saved);
    }
    this.turn.blocks.forEach((block, i) => {
      if (block.kind !== "thinking" || block.kept || block.end === undefined) return;
      const answer = this.turn.blocks.slice(i + 1).find((b) => b.kind === "answer");
      if (answer?.saved) this.keep(block, { before: answer.saved });
      else if (!answer && this.turn.ended) this.keep(block, { after: rows.at(-1)?.id });
    });
  }

  rows(saved) {
    const kept = (anchor, id) => this.kept.filter((k) => k[anchor] === id).map(({ id, text, ms }) => ({ id, kind: "thinking", text, ms }));
    return saved.flatMap((row) => [...kept("before", row.id), row, ...kept("after", row.id)]);
  }

  state() {
    const blocks = (this.turn?.blocks ?? []).flatMap((b) => {
      if (b.kind === "answer") return b.saved ? [] : [{ order: b.order, row: { id: b.id, kind: "answer", text: b.text } }];
      if (b.kept) return [];
      return [{ order: b.order, row: { id: b.id, kind: "thinking", text: b.text, ...(b.end === undefined ? {} : { ms: b.end - b.at }) } }];
    });
    const all = [...this.messages.values()];
    const sent = all.filter((m) => m.state === "sending" || m.state === "sent").map((m) => ({ order: m.order, row: { id: m.id, kind: "user", text: m.text } }));
    const rows = [...blocks, ...sent].sort((a, b) => a.order - b.order).map((r) => r.row);
    const messages = all.filter((m) => SHOWN_MESSAGES.has(m.state))
      .map(({ id, text, state, reason }) => (state === "failed" ? { id, text, state, reason } : { id, text, state }));
    return { connected: this.connected, state: this.status, answering: this.runningTurn !== null, rows, ...(messages.length ? { messages } : {}), ...(this.unstopped === null ? {} : { unstopped: this.unstopped }) };
  }
}

const CHOICES = ["once", "always", "reject"];
const NOT_OPEN = "die Anfrage ist nicht mehr offen";
const ASK_WAIT_MS = Number(process.env.CAMPFIRE_ASK_WAIT_MS) || 9 * 60 * 1000;
const ASK_AGAIN_MS = 5000;
const SCREEN_MS = 3000;
const ON_SCREEN_HEADER = "x-campfire-on-screen";
const isOptionalText = (v) => v === undefined || isText(v);

const isField = (f) => isText(f?.name) && isText(f.text);

function approvalOf(body) {
  const { id, tool, command, description, rule, agent, fields, onScreenOnly } = askedOf(body);
  const shaped = isText(tool) && tool !== "" && isText(command) && [description, rule, agent].every(isOptionalText) && (fields === undefined || (Array.isArray(fields) && fields.every(isField)));
  if (!shaped || (onScreenOnly !== undefined && typeof onScreenOnly !== "boolean")) throw refused(400, "no approval");
  const shown = Object.fromEntries(Object.entries({ description, rule, agent }).filter(([, v]) => v));
  const listed = fields?.length ? { fields: fields.map(({ name, text }) => ({ name, text })) } : {};
  return { id, tool, command, ...shown, ...listed, choices: rule ? CHOICES : CHOICES.filter((c) => c !== "always"), onScreenOnly: onScreenOnly === true };
}

// The approvals the Claude Code mod holds, each answered once: to the waiting
// request, or, between its requests, to the next one with its id.
class Approvals {
  open = new Map();
  screenAt = -Infinity;

  ask(approval, waiter, now) {
    let entry = this.open.get(approval.id);
    if (!entry) {
      entry = { approval, at: now, waiter: null, answer: null, timer: null, screen: null };
      this.open.set(approval.id, entry);
      if (approval.onScreenOnly) this.watchScreen(entry);
    }
    if (entry.answer) {
      waiter(entry.answer);
      this.drop(approval.id);
      return null;
    }
    entry.waiter?.({ wait: true });
    entry.waiter = waiter;
    this.arm(entry, ASK_WAIT_MS, () => {
      entry.waiter?.({ wait: true });
      entry.waiter = null;
      this.arm(entry, ASK_AGAIN_MS, () => this.drop(approval.id));
    });
    return entry;
  }

  arm(entry, ms, fn) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(fn, ms);
  }

  watchScreen(entry) {
    const due = Math.max(entry.at, this.screenAt) + SCREEN_MS - Date.now();
    if (due > 0) entry.screen = setTimeout(() => this.watchScreen(entry), due);
    else this.settle(entry.approval.id, { release: true });
  }

  seen(now) {
    this.screenAt = now;
  }

  settle(id, answer) {
    const entry = this.open.get(id);
    if (!entry || entry.answer) return;
    clearTimeout(entry.screen);
    if (!entry.waiter) {
      entry.answer = answer;
      return;
    }
    entry.waiter(answer);
    this.drop(id);
  }

  drop(id) {
    const entry = this.open.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    clearTimeout(entry.screen);
    this.open.delete(id);
  }

  keepOnly(held) {
    for (const id of this.open.keys()) if (!held.has(id)) this.settle(id, { gone: true });
  }

  withdrawn(id, waiter) {
    if (this.open.get(id)?.waiter === waiter) this.drop(id);
  }

  reply(id, choice) {
    const entry = this.open.get(id);
    if (!entry || entry.answer) throw refused(409, NOT_OPEN);
    if (!entry.approval.choices.includes(choice)) throw refused(400, "no such choice");
    this.settle(id, { choice });
  }

  state() {
    const approvals = [...this.open.values()].filter((e) => !e.answer).map(({ approval: { onScreenOnly, ...served } }) => served);
    return approvals.length ? { approvals } : {};
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on("data", (part) => {
      size += part.length;
      if (size <= MAX_REPORT_BYTES) parts.push(part);
    });
    req.on("end", () => (size > MAX_REPORT_BYTES ? reject(Object.assign(new Error("report too large"), { status: 413 })) : resolve(Buffer.concat(parts).toString("utf8"))));
    req.on("error", reject);
  });
}

function reportOf(body) {
  let report;
  try {
    report = JSON.parse(body);
  } catch {
    report = null;
  }
  if (!Array.isArray(report?.events)) throw Object.assign(new Error("no events in the report"), { status: 400 });
  return report;
}

const MESSAGE_ID = /^[\w-]{1,64}$/;
const refused = (status, message) => Object.assign(new Error(message), { status });

function askedOf(body) {
  let asked;
  try {
    asked = JSON.parse(body);
  } catch {
    asked = null;
  }
  if (typeof asked?.id !== "string" || !MESSAGE_ID.test(asked.id)) throw refused(400, "no message id");
  return asked;
}

// JSON leaves U+2028 and U+2029 bare, which the mod's line pattern does not match.
const LINE_SEPARATORS = /[\u2028\u2029]/g;
const SEPARATOR_ESCAPES = { "\u2028": String.raw`\u2028`, "\u2029": String.raw`\u2029` };
const tell = (command, what) => process.stdout.write(`campfire-helper: ${command} ${JSON.stringify(what).replace(LINE_SEPARATORS, (c) => SEPARATOR_ESCAPES[c])}\n`);

function serve(transcript, token) {
  const saved = savedRows(transcript);
  const live = new Live();
  const approvals = new Approvals();
  let served = { seen: null, changes: 0, version: 0 };
  // One request at a time: a report and a read of the transcript both change what is served.
  let queue = Promise.resolve();
  const inTurn = (work) => (queue = queue.then(work, work));

  const conversation = async (asked) => {
    const { rows, seen } = await saved();
    live.settle(rows);
    if (seen !== served.seen || live.changes !== served.changes) served = { seen, changes: live.changes, version: served.version + 1 };
    const { version } = served;
    const now = { ...live.state(), ...approvals.state() };
    return asked === version ? { version, capabilities: CAPABILITIES, live: now } : { version, capabilities: CAPABILITIES, rows: live.rows(rows), live: now };
  };
  const report = async (body) => {
    const { seq, events } = reportOf(body);
    live.numbered(seq);
    try {
      await events.reduce(
        (before, e) =>
          before.then(async () => {
            if (e?.type === "answered" && isText(e.id)) {
              approvals.settle(e.id, { gone: true });
              return;
            }
            if (e?.type === "hello" && Array.isArray(e.held)) approvals.keepOnly(new Set(e.held));
            const needsRows = e?.type === "turn" || e?.type === "text" || e?.type === "thinking" || (e?.type === "hello" && Array.isArray(e.queued));
            live.take(e, needsRows ? (await saved()).rows : []);
          }),
        Promise.resolve(),
      );
    } catch (e) {
      live.broken();
      throw e;
    }
  };

  const send = async (body) => {
    const { id, text, lane } = askedOf(body);
    if (typeof text !== "string" || !text.trim()) throw refused(400, "no text in the message");
    if (!LANES.has(lane)) throw refused(400, "no lane");
    if (live.leaving.has(id)) throw refused(409, TAKING_OUT);
    if (!live.send(id, text, lane, (await saved()).rows)) throw refused(409, SENT_ALREADY);
    tell("send", { id, text, lane });
  };
  const takeOut = (verb) => async (body) => {
    const { id } = askedOf(body);
    const state = live.messages.get(id)?.state;
    if (state === "sending" || state === "sent" || live.delivered.has(id)) return { went: true };
    if (state !== "queued") {
      if (live.takeOut(id) === null) throw refused(409, NOT_THERE);
      return {};
    }
    const entry = live.leave(id, verb);
    if (!entry) throw refused(409, TAKING_OUT);
    tell(verb, { id });
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        entry.late = true;
        reject(refused(504, NO_ANSWER));
      }, HOLD_MS);
    });
    return { later: Promise.race([entry.done, late]).finally(() => clearTimeout(timer)) };
  };
  const reply = async (body) => {
    const { id, choice } = askedOf(body);
    approvals.reply(id, choice);
  };
  const ask = (req, res, answer, failed) =>
    void readBody(req)
      .then((body) => {
        const approval = approvalOf(body);
        const waiter = (said) => answer(200, said);
        if (approvals.ask(approval, waiter, Date.now())) res.on("close", () => res.writableEnded || approvals.withdrawn(approval.id, waiter));
      })
      .catch(failed);

  return createServer((req, res) => {
    const answer = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    const failed = (e) => {
      if (e.status) return answer(e.status, { error: e.message });
      process.stderr.write(`campfire-helper: ${e.message}\n`);
      answer(500, { error: e.message });
    };
    let url;
    try {
      url = new URL(req.url, "http://127.0.0.1");
    } catch {
      return answer(404, { error: "not found" });
    }
    const asked = (path, method, query = []) =>
      req.method === method && url.pathname === path && [...url.searchParams.keys()].every((k) => query.includes(k)) && holds(req.headers[TOKEN_HEADER], token);
    if (asked("/conversation", "GET", ["version"])) {
      const onScreen = req.headers[ON_SCREEN_HEADER] === "1";
      const version = /^\d+$/.test(url.searchParams.get("version") ?? "") ? Number(url.searchParams.get("version")) : null;
      return void inTurn(() =>
        conversation(version).then((body) => {
          if (onScreen) approvals.seen(Date.now());
          answer(200, body);
        }, failed),
      );
    }
    // A take-out's answer waits outside the turn for the report that settles it.
    const posted = (work) =>
      void readBody(req)
        .then((body) => inTurn(() => work(body)))
        .then((done) => done?.later ?? done ?? {})
        .then((body) => answer(200, body), failed);
    if (asked("/live", "POST")) return posted(report);
    if (asked("/send", "POST")) return posted(send);
    if (asked("/take-back", "POST")) return posted(takeOut("take-back"));
    if (asked("/discard", "POST")) return posted(takeOut("discard"));
    if (asked("/reply", "POST")) return posted(reply);
    if (asked("/ask", "POST")) return ask(req, res, answer, failed);
    if (asked("/stop", "POST")) {
      return posted(async () => {
        live.stopping();
        tell("stop", {});
      });
    }
    answer(404, { error: "not found" });
  });
}

async function main() {
  const { terminal, transcript } = options(process.argv.slice(2));
  const token = randomBytes(16).toString("hex");
  const server = serve(transcript, token);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = `http://127.0.0.1:${server.address().port}#${token}`;
  let ending = false;
  const end = () => {
    if (ending) return;
    ending = true;
    unlabel(terminal, address);
    server.close();
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, end);
  label(terminal, address);
  process.stdout.write(`campfire-helper: serving ${address}\n`);
  const parent = Number(process.env.CLAUDE_PID);
  if (parent > 0) setInterval(() => alive(parent) || end(), PARENT_POLL_MS);
}

try {
  await main();
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}
