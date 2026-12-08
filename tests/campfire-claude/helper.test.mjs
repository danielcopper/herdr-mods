// The helper process of campfire-claude, started for real as the Claude Code
// mod starts it, with a stand-in for herdr-core's `hc` first on its PATH that
// keeps the terminal's labels in a file and logs each call. Its session file
// is a recorded sequence's (GLOSSARY.md).

import { after, test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { APPROVALS, LIVE_ANSWER, SAVED_CONVERSATION, SENT_MESSAGES, TEXTLESS_THINKING } from "../../plugins/campfire-claude/tests/sequences/conversation.ts";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HELPER = join(repo, "plugins/campfire-claude/helper/campfire-helper.mjs");
const work = mkdtempSync(join(tmpdir(), "campfire-helper-"));
after(() => rmSync(work, { recursive: true, force: true }));
const CONFIG = join(work, "claude");
const PROJECTS = join(CONFIG, "projects");

const HC = [
  "#!/bin/sh",
  'here="$(dirname "$0")"',
  'echo "$*" >>"$here/calls"',
  'case "$1" in',
  `  label) printf '%s' "\${3#${SAVED_CONVERSATION.label}=}" >"$here/label" ;;`,
  `  get) printf '{"address":"%s","labels":{"${SAVED_CONVERSATION.label}":"%s"}}' "$2" "$(cat "$here/label" 2>/dev/null)" ;;`,
  "esac",
  "",
].join("\n");

const test = (name, fn) => nodeTest(name, { timeout: 15000 }, fn);

let runs = 0;
// A helper for `terminal` over a session file holding `lines` (none: no
// file yet) in Claude Code's projects folder, its session's process `parent`.
function startHelper({ lines = SAVED_CONVERSATION.session, terminal = SAVED_CONVERSATION.terminal, parent = null, args = null, transcript = join(PROJECTS, String(runs + 1), "session.jsonl"), more = {} } = {}) {
  const dir = join(work, String(++runs));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "hc"), HC);
  chmodSync(join(bin, "hc"), 0o755);
  mkdirSync(dirname(transcript), { recursive: true });
  if (lines) writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: CONFIG, ...more };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name];
  delete env.NODE_TEST_CONTEXT;
  if (parent) env.CLAUDE_PID = String(parent);
  else delete env.CLAUDE_PID;
  // From Node 25 on, the runner's permission model, which it hands a node it starts by NODE_OPTIONS, bars listening; Claude Code starts the helper without it.
  const child = spawn("env", ["-u", "NODE_OPTIONS", process.execPath, HELPER, ...(args ?? ["--terminal", terminal, "--transcript", transcript])], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", (d) => (stdout += d));
  const exited = new Promise((done) => child.on("close", (code, signal) => done({ code, signal, stderr })));
  // SIGTERM, which the helper ends on: one killed outright writes no coverage.
  after(async () => {
    child.kill("SIGTERM");
    await exited;
  });
  const calls = () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").split("\n").filter(Boolean) : []);
  const label = () => (existsSync(join(bin, "label")) ? readFileSync(join(bin, "label"), "utf8") : null);
  const write = (written) => writeFileSync(transcript, written.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { child, exited, calls, label, write, stderr: () => stderr, stdout: () => stdout, setLabel: (value) => writeFileSync(join(bin, "label"), value) };
}
async function until(what, check, ms = 10000, said = () => "") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) {
    const value = check();
    if (value) return value;
  }
  assert.fail(`timed out waiting for ${what}${said()}`);
}
// Through a node of its own, as the chat asks with fetch: from Node 25 on, the runner's permission model bars a test's own connections.
const FETCH = `const [url, header, token, body, more] = process.argv.slice(1);
const sent = body === undefined || body === "" ? {} : { method: "POST", body };
fetch(url, { ...sent, headers: { ...(header ? { [header]: token } : {}), ...JSON.parse(more ?? "{}") }, signal: AbortSignal.timeout(10000) }).then(
  async (r) => process.stdout.write(JSON.stringify({ status: r.status, body: await r.json() })),
  (e) => process.stdout.write(JSON.stringify({ failed: e.cause?.code ?? e.message })),
);`;
const tokenOf = (address) => address.split("#")[1];
function get(address, { path = SAVED_CONVERSATION.path, token = tokenOf(address), body, more } = {}) {
  const url = `${address.split("#")[0]}${path}`;
  const header = token === null ? ["", ""] : [SAVED_CONVERSATION.tokenHeader, token];
  const sent = more === undefined ? (body === undefined ? [] : [body]) : [body ?? "", JSON.stringify(more)];
  const r = spawnSync("env", ["-u", "NODE_OPTIONS", process.execPath, "-e", FETCH, url, ...header, ...sent], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
// A request of exactly the bytes in request, through a node of its own as FETCH; gives the answer's status line.
const RAW = `const [port, request] = process.argv.slice(1);
const socket = require("node:net").connect(Number(port), "127.0.0.1", () => socket.write(request));
let said = "";
socket.on("data", (d) => (said += d));
socket.on("close", () => process.stdout.write(said.split("\\r\\n")[0]));
socket.on("error", (e) => process.stdout.write(e.code));`;
function raw(address, request) {
  const r = spawnSync("env", ["-u", "NODE_OPTIONS", process.execPath, "-e", RAW, new URL(address.split("#")[0]).port, request], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
// A report of bytes bytes, too long for an argument, built by a node of its own as FETCH.
const LARGE = `const [url, header, token, bytes] = process.argv.slice(1);
fetch(url, { method: "POST", body: "[".repeat(Number(bytes)), headers: { [header]: token }, signal: AbortSignal.timeout(5000) }).then(
  async (r) => process.stdout.write(JSON.stringify({ status: r.status, body: await r.json() })),
  (e) => process.stdout.write(JSON.stringify({ failed: e.cause?.code ?? e.message })),
);`;
function postLarge(address, bytes) {
  const r = spawnSync("env", ["-u", "NODE_OPTIONS", process.execPath, "-e", LARGE, `${address.split("#")[0]}/live`, SAVED_CONVERSATION.tokenHeader, tokenOf(address), String(bytes)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
// A report numbered as the Claude Code mod numbers them, one after the other for each helper process, or as `seq` says.
const numbers = new Map();
function report(address, events, { seq = (numbers.get(address) ?? 0) + 1, ...options } = {}) {
  numbers.set(address, seq);
  return get(address, { path: "/live", body: JSON.stringify({ seq, events }), ...options });
}
const addressOf = async (helper) => {
  const address = await until("the helper's label", helper.label, 10000, () => `; the helper said: ${helper.stderr()}`);
  assert.match(address, SAVED_CONVERSATION.addressShape);
  return address;
};

test("the helper process labels its terminal with its address and serves the recorded sequence's conversation there, read from the session file", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  assert.deepEqual(helper.calls(), [`label ${SAVED_CONVERSATION.terminal} ${SAVED_CONVERSATION.label}=${address}`]);
  assert.deepEqual(get(address), { status: 200, body: SAVED_CONVERSATION.conversation });
});

test("the helper process names its address on stdout, for the Claude Code mod to report to", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  await until("the address on stdout", () => helper.stdout() === `campfire-helper: serving ${address}\n`, 10000, () => `; stdout: ${helper.stdout()}`);
});

test("the helper process serves what the Claude Code mod reports as it comes: a thinking while it lasts, then with its length, the answer's text so far and the session's state; once the session file holds the answer, its row with the turn's thinking before it", async () => {
  const { reported, points, served, session } = LIVE_ANSWER;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  assert.deepEqual(report(address, reported.slice(0, points.thinking)), { status: 200, body: {} });
  assert.deepEqual(get(address), { status: 200, body: served.thinking });
  report(address, reported.slice(points.thinking, points.writing));
  assert.deepEqual(get(address), { status: 200, body: served.writing });
  report(address, reported.slice(points.writing));
  helper.write(session.written);
  assert.deepEqual(get(address), { status: 200, body: served.written });
});

test("a thinking reported without text, as Claude Code sends it without showThinkingSummaries, is served as a thinking of no text, while it lasts and with its length after", async () => {
  const { points, session } = LIVE_ANSWER;
  const { reported, served } = TEXTLESS_THINKING;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  report(address, reported.slice(0, points.thinking));
  assert.deepEqual(get(address), { status: 200, body: served.thinking });
  report(address, reported.slice(points.thinking, points.writing));
  assert.deepEqual(get(address), { status: 200, body: served.writing });
  report(address, reported.slice(points.writing));
  helper.write(session.written);
  assert.deepEqual(get(address), { status: 200, body: served.written });
});

test("the reports may come in pieces of any size: each block's text joins across them", async () => {
  const { reported, served, session } = LIVE_ANSWER;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  assert.equal(get(address).body.version, 1);
  const pieces = reported.flatMap((e) => (e.text ? [...e.text].map((ch, i) => ({ ...e, text: ch, at: e.at + i })) : [e]));
  for (let i = 0; i < pieces.length; i += 5) report(address, pieces.slice(i, i + 5));
  helper.write(session.written);
  assert.deepEqual(get(address), { status: 200, body: served.written });
});

test("asked with the version it serves, the helper process leaves out the rows; asked with another, it serves them", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const { version, capabilities, live } = SAVED_CONVERSATION.conversation;
  assert.deepEqual(get(address, { path: `${SAVED_CONVERSATION.path}?version=${version}` }), { status: 200, body: { version, capabilities, live } });
  assert.deepEqual(get(address, { path: `${SAVED_CONVERSATION.path}?version=${version + 1}` }), { status: 200, body: SAVED_CONVERSATION.conversation });
  assert.deepEqual(get(address, { path: `${SAVED_CONVERSATION.path}?version=x` }), { status: 200, body: SAVED_CONVERSATION.conversation });
});

test("the helper process reads the session file again once it changes, and serves its rows under a new version", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const helper = startHelper();
  const address = await addressOf(helper);
  assert.equal(get(address).body.version, 1);
  helper.write([...SAVED_CONVERSATION.session, { ...first, uuid: "u9", parentUuid: "b2", message: { role: "user", content: "Noch eine Frage." } }]);
  const { version, rows } = get(address).body;
  assert.equal(version, 2);
  assert.deepEqual(rows, [...SAVED_CONVERSATION.conversation.rows, { id: "u9", kind: "user", text: "Noch eine Frage." }]);
  assert.equal(get(address).body.version, 2);
});

test("a thinking with no answer after it in its turn stands after the row that was last when the turn ended; an answer the session file never holds is dropped when the next turn starts, its thinking kept after the last row", async () => {
  const { session } = LIVE_ANSWER;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  const turn = (id, at, more) => [{ type: "turn", turn: id, at }, ...more.map((e) => ({ turn: id, step: 0, ...e }))];
  report(address, [
    { type: "hello", state: "busy" },
    ...turn("t1", 0, [{ type: "thinking", index: 0, text: "Nur ein Werkzeug.", at: 1000 }, { type: "tool", index: 1, at: 2000 }, { type: "end", at: 3000 }]),
  ]);
  const thought = { id: "thinking-1", kind: "thinking", text: "Nur ein Werkzeug.", ms: 1000 };
  assert.deepEqual(get(address).body.rows.slice(-2), [{ id: "u3", kind: "user", text: "Und für Minuten?" }, thought]);
  report(address, turn("t2", 4000, [{ type: "thinking", index: 0, text: "Dann die Antwort.", at: 5000 }, { type: "text", index: 1, text: "Abgebrochen", at: 7000 }, { type: "end", at: 8000 }]));
  assert.deepEqual(get(address).body.rows.slice(-2), [{ id: "u3", kind: "user", text: "Und für Minuten?" }, thought]);
  assert.deepEqual(get(address).body.live.rows, [{ id: "thinking-2", kind: "thinking", text: "Dann die Antwort.", ms: 2000 }, { id: "answer-1", kind: "answer", text: "Abgebrochen" }]);
  report(address, [{ type: "turn", turn: "t3", at: 9000 }]);
  const { rows, live } = get(address).body;
  assert.deepEqual(rows.slice(-3), [{ id: "u3", kind: "user", text: "Und für Minuten?" }, thought, { id: "thinking-2", kind: "thinking", text: "Dann die Antwort.", ms: 2000 }]);
  assert.deepEqual(live.rows, []);
});

test("the helper process takes a report only with its token, and only as JSON of events", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const hello = JSON.stringify({ events: [{ type: "hello", state: "busy" }] });
  assert.deepEqual(get(address, { path: "/live", body: hello, token: null }), { status: 404, body: { error: "not found" } });
  assert.deepEqual(get(address, { path: "/live", body: hello, token: "0".repeat(32) }), { status: 404, body: { error: "not found" } });
  assert.deepEqual(get(address, { path: "/live", body: "{" }), { status: 400, body: { error: "no events in the report" } });
  assert.deepEqual(get(address, { path: "/live", body: '{"events":{}}' }), { status: 400, body: { error: "no events in the report" } });
  assert.deepEqual(get(address).body.live, SAVED_CONVERSATION.conversation.live);
  assert.deepEqual(get(address, { path: "/live", body: hello }), { status: 200, body: {} });
  assert.deepEqual(get(address).body.live, { connected: true, state: "busy", answering: false, rows: [] });
});

test("where a report goes missing, the turn under way leaves the live rows and the rest of it stays out, and the chat hears the mod is not connected until its next hello; the next turn shows live again", async () => {
  const { reported, points, session } = LIVE_ANSWER;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  report(address, reported.slice(0, points.thinking));
  report(address, reported.slice(points.thinking, points.thinking + 2), { seq: 3 });
  assert.deepEqual(get(address).body.live, { connected: false, state: "busy", answering: false, rows: [] });
  report(address, [{ type: "hello", state: "busy" }, ...reported.slice(points.thinking + 2, -1)]);
  const after = get(address).body;
  assert.deepEqual(after.live, { connected: true, state: "busy", answering: false, rows: [] });
  assert.deepEqual(after.rows, SAVED_CONVERSATION.conversation.rows.concat({ id: "u3", kind: "user", text: "Und für Minuten?" }));
  report(address, [{ type: "turn", turn: "t2", at: 20000 }, { type: "thinking", turn: "t2", step: 0, index: 0, text: "Weiter.", at: 20100 }]);
  assert.deepEqual(get(address).body.live.rows, [{ id: "thinking-2", kind: "thinking", text: "Weiter." }]);
});

test("a report the helper process cannot take to its end, as where it cannot read the session file, leaves holes in the turn under way as a missing one does: the turn leaves the live rows, and the chat hears the mod is not connected until its next hello", async () => {
  const { reported, points, session } = LIVE_ANSWER;
  const transcript = join(PROJECTS, "unread", "session.jsonl");
  const helper = startHelper({ lines: session.asked, transcript });
  const address = await addressOf(helper);
  report(address, reported.slice(0, points.thinking));
  rmSync(transcript);
  mkdirSync(transcript);
  assert.equal(report(address, reported.slice(points.thinking, points.thinking + 3)).status, 500);
  rmSync(transcript, { recursive: true });
  helper.write(session.asked);
  assert.deepEqual(get(address).body.live, { connected: false, state: "busy", answering: false, rows: [] });
  report(address, [{ type: "hello", state: "busy" }, ...reported.slice(points.thinking + 3, -1)]);
  const after = get(address).body;
  assert.deepEqual(after.live, { connected: true, state: "busy", answering: false, rows: [] });
  assert.deepEqual(after.rows, SAVED_CONVERSATION.conversation.rows.concat({ id: "u3", kind: "user", text: "Und für Minuten?" }));
});

test("an answer of the same text as one the session file held before its turn began stays live until the file holds the new one", async () => {
  const { session } = LIVE_ANSWER;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  const again = SAVED_CONVERSATION.conversation.rows.find((r) => r.id === "a5").text;
  report(address, [
    { type: "hello", state: "busy" },
    { type: "turn", turn: "t1", at: 0 },
    { type: "text", turn: "t1", step: 0, index: 0, text: again, at: 1000 },
    { type: "stop", turn: "t1", step: 0, at: 2000 },
    { type: "end", turn: "t1", at: 3000 },
  ]);
  assert.deepEqual(get(address).body.live.rows, [{ id: "answer-1", kind: "answer", text: again }]);
  const saved = session.written.at(-1);
  helper.write([...session.asked, { ...saved, message: { ...saved.message, content: [{ type: "text", text: again }] } }]);
  const { rows, live } = get(address).body;
  assert.deepEqual([rows.at(-1), live.rows], [{ id: "a9", kind: "answer", text: again }, []]);
});

test("a thinking whose turn goes on stays live while no answer follows it yet, then stands before the answer it led to", async () => {
  const { reported, served, session } = LIVE_ANSWER;
  const helper = startHelper({ lines: session.asked });
  const address = await addressOf(helper);
  const stopped = reported.findIndex((e) => e.type === "stop") + 1;
  report(address, reported.slice(0, stopped));
  const { rows, live } = get(address).body;
  assert.deepEqual([rows, live.rows], [served.thinking.rows, [served.writing.live.rows[0]]]);
  report(address, reported.slice(stopped));
  helper.write(session.written);
  assert.deepEqual(get(address), { status: 200, body: served.written });
});

test("the helper process refuses a report of more than 4 MiB, and one that asks with a key it does not know", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const big = JSON.stringify({ seq: 1, events: [{ type: "hello", state: "busy", pad: "x".repeat(4 * 1024 * 1024) }] });
  assert.deepEqual(postLarge(address, big.length), { status: 413, body: { error: "report too large" } });
  assert.deepEqual(get(address, { path: `${SAVED_CONVERSATION.path}?since=1` }), { status: 404, body: { error: "not found" } });
  assert.deepEqual(get(address).body.live, SAVED_CONVERSATION.conversation.live);
});

test("a request whose target is no address gets 404, with its token or without, and the helper process serves on", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const head = (token) => ["GET http://[ HTTP/1.1", "Host: 127.0.0.1", ...(token ? [`${SAVED_CONVERSATION.tokenHeader}: ${token}`] : []), "Connection: close", "", ""].join("\r\n");
  assert.equal(raw(address, head(tokenOf(address))), "HTTP/1.1 404 Not Found");
  assert.equal(raw(address, head(null)), "HTTP/1.1 404 Not Found");
  assert.deepEqual(get(address), { status: 200, body: SAVED_CONVERSATION.conversation });
});

test("a slash command the person ran is served as its bubble, /<command> <arguments>, without arguments as /<command> alone", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const ran = (uuid, content) => ({ ...first, uuid, message: { role: "user", content } });
  const helper = startHelper({
    lines: [
      ran("k1", "<command-message>status</command-message>\n<command-name>/status</command-name>"),
      ran("k2", "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>  </command-args>"),
      ran("k3", "<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>src/time.js\nsrc/cart.js</command-args>"),
    ],
  });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows.map((r) => r.text), ["/status", "/review", "/review src/time.js\nsrc/cart.js"]);
});

test("a built-in command saved as the person's row without an origin is served as its bubble and its output, colors taken out; an empty output, and a command a plugin ran, are not served", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const { origin: _, promptSource: __, turnOrigin: ___, ...local } = first;
  const ran = (uuid, parentUuid, content, more = {}) => ({ ...local, uuid, parentUuid, rowSource: "local", promptId: `prompt_${uuid}`, ...more, message: { role: "user", content } });
  const command = (name) => `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args></command-args>`;
  const helper = startHelper({
    lines: [
      ran("l1", null, command("clear")),
      { ...local, uuid: "l2", parentUuid: "l1", type: "system", subtype: "local_command", level: "info", isMeta: false, commandRun: { command: "clear", args: "" }, content: "<local-command-stdout></local-command-stdout>" },
      ran("l3", "l2", command("compact")),
      ran("l4", "l3", "<local-command-stdout>\x1b[2mCompacted (ctrl+o to see full summary)\x1b[22m</local-command-stdout>"),
      ran("l5", "l4", command("model"), { origin: { kind: "plugin", name: "sample-plugin" } }),
      ran("l6", "l5", "<local-command-stdout>Set model to Sample</local-command-stdout>", { origin: { kind: "plugin", name: "sample-plugin" } }),
    ],
  });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows, [
    { id: "l1", kind: "user", text: "/clear", command: true },
    { id: "l3", kind: "user", text: "/compact", command: true },
    { id: "l4", kind: "output", text: "Compacted (ctrl+o to see full summary)" },
  ]);
});

test("a built-in command's output keeps its line breaks, as Markdown hard breaks, and its blank lines; Markdown a command wrote for the chat is served as it is", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const { origin: _, promptSource: __, turnOrigin: ___, ...local } = first;
  const ran = (uuid, parentUuid, content) => ({ ...local, uuid, parentUuid, rowSource: "local", promptId: `prompt_${uuid}`, message: { role: "user", content } });
  const helper = startHelper({
    lines: [
      ran("l1", null, "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>"),
      ran("l2", "l1", "<local-command-stdout>\x1b[2mCompacted (ctrl+o to see full summary)\x1b[22m\n\x1b[2mPreCompact [command hook] completed successfully\x1b[22m\n\nDone.</local-command-stdout>"),
      ...SAVED_CONVERSATION.session.filter((line) => ["k1", "k2", "k3"].includes(line.uuid)),
    ],
  });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows, [
    { id: "l1", kind: "user", text: "/compact", command: true },
    { id: "l2", kind: "output", text: "Compacted (ctrl+o to see full summary)  \nPreCompact [command hook] completed successfully\n\nDone." },
    ...SAVED_CONVERSATION.conversation.rows.filter((row) => ["k1", "k3"].includes(row.id)),
  ]);
});

test("a shell command the person ran with ! is served as its bubble, ! <command>, and what it wrote as a code block, stdout then stderr, escape codes taken out, its fence longer than any run of backticks in it; what Claude Code saves for a command that printed nothing is served as saved; a blank command, or an output with both streams empty, is not served", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const { origin: _, promptSource: __, turnOrigin: ___, ...local } = first;
  const ran = (uuid, parentUuid, content) => ({ ...local, uuid, parentUuid, rowSource: "local", promptId: `prompt_${uuid}`, message: { role: "user", content } });
  const helper = startHelper({
    lines: [
      ran("s1", null, "<bash-input>git status --short\n  && git diff --stat </bash-input>"),
      ran("s2", "s1", "<bash-stdout></bash-stdout><bash-stderr>fatal: not a git repository</bash-stderr>"),
      ran("s3", "s2", "<bash-input>touch notes.md</bash-input>"),
      ran("s4", "s3", "<bash-stdout>(Bash completed with no output)</bash-stdout><bash-stderr></bash-stderr>"),
      ran("s5", "s4", "<bash-input>cat README.md</bash-input>"),
      ran("s6", "s5", "<bash-stdout>\n\x1b]8;;https://example.com\x07Example\x1b]8;;\x07\x1b[K\n```js\n  run()\n```\n</bash-stdout><bash-stderr>\x1b[33mwarning\x1b[0m: ``` in a quote\n</bash-stderr>"),
      ran("s7", "s6", "<bash-stderr>Command timed out</bash-stderr>"),
      ran("s8", "s7", "<bash-input>  </bash-input>"),
      ran("s9", "s8", "<bash-stdout></bash-stdout><bash-stderr></bash-stderr>"),
    ],
  });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows, [
    { id: "s1", kind: "user", text: "! git status --short\n  && git diff --stat", command: true },
    { id: "s2", kind: "output", text: "```\nfatal: not a git repository\n```" },
    { id: "s3", kind: "user", text: "! touch notes.md", command: true },
    { id: "s4", kind: "output", text: "```\n(Bash completed with no output)\n```" },
    { id: "s5", kind: "user", text: "! cat README.md", command: true },
    { id: "s6", kind: "output", text: "````\nExample\n```js\n  run()\n```\nwarning: ``` in a quote\n````" },
    { id: "s7", kind: "output", text: "```\nCommand timed out\n```" },
  ]);
});

test("what a ! command wrote is served as a terminal shows it: every escape sequence taken out, of each line only the text after its last carriage return, the first line's indentation kept", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const { origin: _, promptSource: __, turnOrigin: ___, ...local } = first;
  const wrote = (uuid, stdout) => ({ ...local, uuid, parentUuid: null, rowSource: "local", promptId: `prompt_${uuid}`, message: { role: "user", content: `<bash-stdout>${stdout}</bash-stdout><bash-stderr></bash-stderr>` } });
  const helper = startHelper({
    lines: [
      wrote("w1", "\x1b[1mbold\x1b[m\x1b(B plain"),
      wrote("w2", "\x1bMup \x1b7saved\x1b8 \x1bcreset"),
      wrote("w3", "\x1bP+q544e\x1b\\asked \x1bPtmux;\x1b\x1b]0;title\x07\x1b\\passed"),
      wrote("w4", "\x9b31mred\x9b0m"),
      wrote("w5", "Downloading  10%\rDownloading 100%\r\ndone\r\n"),
      wrote("w6", "50%\r100%\r"),
      wrote("w7", "\n M src/time.js\n?? notes.md\n"),
      wrote("w8", "\x1bP\x9cx"),
      wrote("w9", "\x1bXa\x9cb"),
      wrote("w10", "\x1b]0;t\x1b[1mx\x07"),
      wrote("w11", "\x1b[2 qx"),
      wrote("w12", "a\r\r"),
      wrote("w13", "\t\nx"),
    ],
  });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows, [
    { id: "w1", kind: "output", text: "```\nbold plain\n```" },
    { id: "w2", kind: "output", text: "```\nup saved reset\n```" },
    { id: "w3", kind: "output", text: "```\nasked passed\n```" },
    { id: "w4", kind: "output", text: "```\nred\n```" },
    { id: "w5", kind: "output", text: "```\nDownloading 100%\ndone\n```" },
    { id: "w6", kind: "output", text: "```\n100%\n```" },
    { id: "w7", kind: "output", text: "```\n M src/time.js\n?? notes.md\n```" },
    { id: "w8", kind: "output", text: "```\nx\n```" },
    { id: "w9", kind: "output", text: "```\nb\n```" },
    { id: "w10", kind: "output", text: "```\n0;tx\x07\n```" },
    { id: "w11", kind: "output", text: "```\nx\n```" },
    { id: "w12", kind: "output", text: "```\na\n```" },
    { id: "w13", kind: "output", text: "```\nx\n```" },
  ]);
});

test("what a ! command wrote is served in time however long its runs of unended escape sequences, of carriage returns and of blanks", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const { origin: _, promptSource: __, turnOrigin: ___, ...local } = first;
  const wrote = (uuid, stdout) => ({ ...local, uuid, parentUuid: null, rowSource: "local", promptId: `prompt_${uuid}`, message: { role: "user", content: `<bash-stdout>${stdout}</bash-stdout><bash-stderr></bash-stderr>` } });
  const blanks = " ".repeat(150000);
  const helper = startHelper({
    lines: [
      wrote("r1", `${"\x1bP".repeat(50000)}done`),
      wrote("r2", `${"\r".repeat(150000)}done`),
      wrote("r3", `done${blanks}!`),
    ],
  });
  const address = await addressOf(helper);
  assert.deepEqual(get(address), {
    status: 200,
    body: {
      version: 1,
      capabilities: SAVED_CONVERSATION.capabilities,
      rows: [
        { id: "r1", kind: "output", text: "```\ndone\n```" },
        { id: "r2", kind: "output", text: "```\ndone\n```" },
        { id: "r3", kind: "output", text: `\`\`\`\ndone${blanks}!\n\`\`\`` },
      ],
      live: SAVED_CONVERSATION.conversation.live,
    },
  });
});

test("the helper process answers nothing on its port without its token in the request's header", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const token = tokenOf(address);
  const asked = [
    { token: null }, { token: "0".repeat(32) }, { token: token.slice(1) }, { token: `${token}0` },
    { path: `/${token}${SAVED_CONVERSATION.path}`, token: null }, { path: `${SAVED_CONVERSATION.path}?token=${token}`, token: null },
    { path: `${SAVED_CONVERSATION.path}/other` }, { path: "/" },
  ];
  for (const ask of asked) assert.deepEqual(get(address, ask), { status: 404, body: { error: "not found" } }, JSON.stringify(ask));
});

test("the helper process serves no row without an id", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const { uuid: _, ...nameless } = first;
  const helper = startHelper({ lines: [...SAVED_CONVERSATION.session, { ...nameless, message: { role: "user", content: "Ohne Kennung." } }] });
  const address = await addressOf(helper);
  assert.deepEqual(get(address), { status: 200, body: SAVED_CONVERSATION.conversation });
});

test("before its session has written a session file, the helper process serves a conversation of no rows", async () => {
  const helper = startHelper({ lines: null });
  const address = await addressOf(helper);
  assert.deepEqual(get(address), { status: 200, body: { version: 1, capabilities: SAVED_CONVERSATION.capabilities, rows: [], live: SAVED_CONVERSATION.conversation.live } });
});

test("the helper process ends with its session's process and takes its label off the terminal", async () => {
  const session = spawn("sleep", ["60"]);
  after(() => session.kill("SIGKILL"));
  const helper = startHelper({ parent: session.pid });
  const address = await addressOf(helper);
  session.kill("SIGKILL");
  const { code } = await helper.exited;
  assert.equal(code, 0);
  assert.deepEqual(helper.calls().slice(1), [`get ${SAVED_CONVERSATION.terminal} --json`, `label ${SAVED_CONVERSATION.terminal} ${SAVED_CONVERSATION.label}=`]);
  assert.equal(helper.label(), "");
  assert.deepEqual(get(address), { failed: "ECONNREFUSED" }, "nothing listens there any more");
});

test("stopped by the Claude Code mod, the helper process takes its label off the terminal, but not one another helper of the terminal has set since", async () => {
  const own = startHelper();
  await addressOf(own);
  own.child.kill("SIGTERM");
  assert.equal((await own.exited).code, 0);
  assert.equal(own.label(), "");
  const replaced = startHelper();
  await addressOf(replaced);
  replaced.setLabel("http://127.0.0.1:1/other");
  replaced.child.kill("SIGTERM");
  assert.equal((await replaced.exited).code, 0);
  assert.equal(replaced.label(), "http://127.0.0.1:1/other");
  assert.deepEqual(replaced.calls().slice(1), [`get ${SAVED_CONVERSATION.terminal} --json`]);
});

test("without a terminal the helper process starts nothing and says what it needs", async () => {
  const helper = startHelper({ args: ["--transcript", join(work, "none.jsonl")] });
  const { code, stderr } = await helper.exited;
  assert.equal(code, 1);
  assert.equal(stderr, "campfire-helper: --terminal and --transcript are required\n");
  assert.deepEqual(helper.calls(), []);
});

test("the helper process refuses an option it does not know, and starts nothing", async () => {
  const helper = startHelper({ args: ["--terminal", SAVED_CONVERSATION.terminal, "--transcript", join(work, "none.jsonl"), "--port", "80"] });
  const { code, stderr } = await helper.exited;
  assert.equal(code, 1);
  assert.match(stderr, /^campfire-helper: Unknown option '--port'/);
  assert.deepEqual(helper.calls(), []);
});

test("the helper process refuses a terminal not shaped as herdr's terminal ids, and starts nothing; it labels one that is", async () => {
  for (const terminal of ["t0", "t1l", "t7 x", "T7", "sample-host:t7"]) {
    const helper = startHelper({ terminal });
    const { code, stderr } = await helper.exited;
    assert.equal(code, 1, terminal);
    assert.equal(stderr, `campfire-helper: --terminal ${JSON.stringify(terminal)} is no herdr terminal id\n`);
    assert.deepEqual(helper.calls(), []);
  }
  for (const terminal of ["t4k", "t1j", "t21"]) {
    const helper = startHelper({ terminal });
    const address = await addressOf(helper);
    assert.deepEqual(helper.calls(), [`label ${terminal} ${SAVED_CONVERSATION.label}=${address}`]);
  }
});

test("the helper process refuses a session file that is no .jsonl file in Claude Code's projects folder, CLAUDE_CONFIG_DIR's or else ~/.claude's, and starts nothing", async () => {
  const home = join(work, "home");
  const refused = [
    { transcript: join(work, "outside.jsonl"), projects: PROJECTS },
    { transcript: `${PROJECTS}/../outside.jsonl`, projects: PROJECTS },
    { transcript: join(CONFIG, "projects-other", "session.jsonl"), projects: PROJECTS },
    { transcript: join(PROJECTS, "sample", "session.txt"), projects: PROJECTS },
    { transcript: join(PROJECTS, "sample", "session.jsonl"), projects: join(home, ".claude", "projects"), more: { HOME: home, CLAUDE_CONFIG_DIR: undefined } },
  ];
  for (const { transcript, projects, more } of refused) {
    const helper = startHelper({ transcript, more });
    const { code, stderr } = await helper.exited;
    assert.equal(code, 1, transcript);
    assert.equal(stderr, `campfire-helper: --transcript must name a .jsonl file under ${projects}\n`);
    assert.deepEqual(helper.calls(), []);
  }
  const helper = startHelper({ transcript: join(home, ".claude", "projects", "sample", "session.jsonl"), more: { HOME: home, CLAUDE_CONFIG_DIR: undefined } });
  assert.deepEqual(get(await addressOf(helper)), { status: 200, body: SAVED_CONVERSATION.conversation });
});

test("where it cannot read the session file, the helper process answers its error, and writes it to stderr", async () => {
  const transcript = join(PROJECTS, "folder", "session.jsonl");
  mkdirSync(transcript, { recursive: true });
  const helper = startHelper({ lines: null, transcript });
  const address = await addressOf(helper);
  const { status, body } = get(address);
  assert.equal(status, 500);
  assert.match(body.error, /^EISDIR: /);
  await until("the error on stderr", () => helper.stderr().includes(`campfire-helper: ${body.error}\n`));
});

// The chat's request of a step of SENT_MESSAGES.
const ask = (address, { path, body }) => get(address, { path, body: JSON.stringify(body) });
const toQueue = (message) => ({ ...message, lane: "queue" });
// A request the helper answers only after a report the test sends meanwhile, through a node of its own as FETCH.
function askLater(address, { path, body }) {
  const url = `${address.split("#")[0]}${path}`;
  const child = spawn("env", ["-u", "NODE_OPTIONS", process.execPath, "-e", FETCH, url, SAVED_CONVERSATION.tokenHeader, tokenOf(address), JSON.stringify(body)], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  return new Promise((done) => child.on("close", () => done(JSON.parse(said))));
}
// A queued message of the mod's, as the helper serves it after the chat sent it to the queue lane.
function queuedAt(address, message) {
  report(address, [{ type: "hello", state: "busy" }]);
  ask(address, { path: "/send", body: toQueue(message) });
  report(address, [{ type: "queued", id: message.id }]);
}
const commandsOf = (helper) => helper.stdout().split("\n").filter((l) => l && !l.startsWith("campfire-helper: serving "));

test("a message the chat sends goes to the Claude Code mod as a line on stdout and shows as the person's row; one the mod holds shows as queued until it goes into the running answer, and leaves the live rows once the session file holds it; a stop goes to the mod too", async () => {
  const { steps, served, session, reportedBefore } = SENT_MESSAGES;
  const helper = startHelper({ lines: LIVE_ANSWER.session.asked });
  const address = await addressOf(helper);
  report(address, reportedBefore);
  assert.deepEqual(ask(address, steps.queue.asked), { status: 200, body: {} });
  assert.deepEqual(get(address), { status: 200, body: served.sending });
  report(address, steps.queue.reported);
  assert.deepEqual(get(address), { status: 200, body: served.queued });
  assert.deepEqual(ask(address, steps.steer.asked), { status: 200, body: {} });
  report(address, steps.steer.reported);
  assert.deepEqual(get(address), { status: 200, body: served.steered });
  helper.write(session.steered);
  assert.deepEqual(get(address), { status: 200, body: served.steeredSaved });
  assert.deepEqual(ask(address, steps.stop.asked), { status: 200, body: {} });
  report(address, steps.stop.reported);
  assert.deepEqual(get(address), { status: 200, body: served.stopped });
  assert.deepEqual(ask(address, steps.send.asked), { status: 200, body: {} });
  report(address, steps.send.reported);
  assert.deepEqual(get(address), { status: 200, body: served.sent });
  helper.write(session.sent);
  assert.deepEqual(get(address), { status: 200, body: served.sentSaved });
  await until("the commands on stdout", () => commandsOf(helper).length === 4, 10000, () => `; stdout: ${helper.stdout()}`);
  assert.deepEqual(commandsOf(helper), [steps.queue.command, steps.steer.command, steps.stop.command, steps.send.command]);
});

test("the helper process takes a message only with its token, an id, some text and a lane, and each id once; one the mod holds queued it takes again only to the steer lane", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  const sent = JSON.stringify(toQueue(waiting));
  assert.deepEqual(get(address, { path: "/send", body: sent, token: null }), { status: 404, body: { error: "not found" } });
  assert.deepEqual(get(address, { path: "/send", body: "{" }), { status: 400, body: { error: "no message id" } });
  assert.deepEqual(ask(address, { path: "/send", body: { id: "m 1", text: "Hallo", lane: "queue" } }), { status: 400, body: { error: "no message id" } });
  assert.deepEqual(ask(address, { path: "/send", body: { id: waiting.id, text: " \n ", lane: "queue" } }), { status: 400, body: { error: "no text in the message" } });
  for (const lane of [undefined, "now", "later"]) assert.deepEqual(ask(address, { path: "/send", body: { ...waiting, lane } }), { status: 400, body: { error: "no lane" } });
  assert.deepEqual(ask(address, { path: "/send", body: toQueue(waiting) }), { status: 200, body: {} });
  assert.deepEqual(ask(address, { path: "/send", body: toQueue(waiting) }), { status: 409, body: { error: "sie ist schon gesendet" } });
  assert.deepEqual(ask(address, { path: "/send", body: { ...waiting, lane: "steer" } }), { status: 409, body: { error: "sie ist schon gesendet" } });
  report(address, [{ type: "hello", state: "busy" }, { type: "queued", id: waiting.id }]);
  assert.deepEqual(ask(address, { path: "/send", body: toQueue(waiting) }), { status: 409, body: { error: "sie ist schon gesendet" } });
  assert.deepEqual(ask(address, { path: "/send", body: { ...waiting, lane: "steer" } }), { status: 200, body: {} });
  await until("the commands on stdout", () => commandsOf(helper).length === 2);
  assert.deepEqual(commandsOf(helper), [`campfire-helper: send ${JSON.stringify(toQueue(waiting))}`, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: "steer" })}`]);
});

test("the helper process names the verbs and lanes campfire-claude carries out in every answer, with the rows or without", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.capabilities, { verbs: ["send", "stop", "take-back", "discard", "reply"], lanes: ["steer", "queue"] });
  assert.deepEqual(get(address, { path: `${SAVED_CONVERSATION.path}?version=1` }).body.capabilities, SAVED_CONVERSATION.capabilities);
});

test("a queued message the chat takes back or discards goes to the mod to leave its queue, and leaves what the helper process serves, with the chat's answer, only once the mod reports it took it out; a hello that still names it does not bring it back", async () => {
  const { waiting, sent } = SENT_MESSAGES;
  const { takeBack } = SENT_MESSAGES.steps;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "busy" }]);
  for (const message of [waiting, sent]) ask(address, { path: "/send", body: toQueue(message) });
  report(address, [{ type: "queued", id: waiting.id }, { type: "queued", id: sent.id }]);
  const back = askLater(address, takeBack.asked);
  await until("the take-back on stdout", () => commandsOf(helper).length === 3);
  const out = askLater(address, { path: "/discard", body: { id: sent.id } });
  await until("the discard on stdout", () => commandsOf(helper).length === 4);
  assert.deepEqual(commandsOf(helper).slice(2), [takeBack.command, `campfire-helper: discard ${JSON.stringify({ id: sent.id })}`]);
  assert.deepEqual(get(address).body.live.messages, [{ ...waiting, state: "queued" }, { ...sent, state: "queued" }]);
  report(address, [...takeBack.reported, { type: "taken-out", id: sent.id }]);
  assert.deepEqual(await back, { status: 200, body: {} });
  assert.deepEqual(await out, { status: 200, body: {} });
  assert.equal(get(address).body.live.messages, undefined);
  report(address, [{ type: "hello", state: "busy", queued: [waiting, sent] }]);
  assert.equal(get(address).body.live.messages, undefined);
});

test("a take-back of a queued message the session took before the mod read it is answered as gone, the message served as sent and never as returned; asked again, it is answered so at once", async () => {
  const { waiting } = SENT_MESSAGES;
  const { takeBack } = SENT_MESSAGES.steps;
  const helper = startHelper();
  const address = await addressOf(helper);
  queuedAt(address, waiting);
  const back = askLater(address, takeBack.asked);
  await until("the take-back on stdout", () => commandsOf(helper).length === 2);
  report(address, takeBack.went);
  assert.deepEqual(await back, { status: 200, body: { went: true } });
  const { live } = get(address).body;
  assert.equal(live.messages, undefined);
  assert.deepEqual(live.rows, [{ id: waiting.id, kind: "user", text: waiting.text }]);
  assert.deepEqual(ask(address, { path: "/discard", body: { id: waiting.id } }), { status: 200, body: { went: true } });
});

test("a take-out the mod does not answer within 5 seconds is answered 504, a second one meanwhile refused; a take-back the mod reports later serves the message as returned, so its text still reaches the field", async () => {
  const { waiting } = SENT_MESSAGES;
  const { takeBack } = SENT_MESSAGES.steps;
  const helper = startHelper();
  const address = await addressOf(helper);
  queuedAt(address, waiting);
  const back = askLater(address, takeBack.asked);
  await until("the take-back on stdout", () => commandsOf(helper).length === 2);
  assert.deepEqual(ask(address, { path: "/discard", body: { id: waiting.id } }), { status: 409, body: { error: "campfire-claude nimmt sie gerade heraus" } });
  assert.deepEqual(await back, { status: 504, body: { error: "campfire-claude hat nicht geantwortet" } });
  assert.deepEqual(get(address).body.live.messages, [{ ...waiting, state: "queued" }]);
  report(address, takeBack.reported);
  assert.deepEqual(get(address).body.live.messages, [{ ...waiting, state: "returned" }]);
});

test("a take-out campfire-claude reports only after the hold serves the message as returned whatever the verb, also where a hello meanwhile said campfire-claude no longer holds it: its text is never lost", async () => {
  const { waiting } = SENT_MESSAGES;
  const { takeBack } = SENT_MESSAGES.steps;
  const discarded = await addressOf(startHelper());
  const helloFirst = await addressOf(startHelper());
  for (const address of [discarded, helloFirst]) queuedAt(address, waiting);
  const answers = await Promise.all([askLater(discarded, { path: "/discard", body: { id: waiting.id } }), askLater(helloFirst, takeBack.asked)]);
  assert.deepEqual(answers.map((a) => a.status), [504, 504]);
  report(discarded, [{ type: "taken-out", id: waiting.id }]);
  report(helloFirst, [{ type: "hello", state: "busy" }, ...takeBack.reported]);
  for (const address of [discarded, helloFirst]) assert.deepEqual(get(address).body.live.messages, [{ ...waiting, state: "returned" }]);
});

test("a take-out of a message the chat sent that the mod has not yet reported queued is answered as gone, and goes to no mod", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "busy" }]);
  ask(address, { path: "/send", body: toQueue(waiting) });
  assert.deepEqual(ask(address, SENT_MESSAGES.steps.takeBack.asked), { status: 200, body: { went: true } });
  await sleep(100);
  assert.deepEqual(commandsOf(helper).map((c) => c.split(" ")[1]), ["send"]);
});

test("a take-out campfire-claude reports in time after a hello that said it no longer holds the message settles it as any other: taken out, it leaves; gone, it shows as sent", async () => {
  const { waiting } = SENT_MESSAGES;
  const { takeBack } = SENT_MESSAGES.steps;
  const takenOut = startHelper();
  const went = startHelper();
  const addresses = await Promise.all([takenOut, went].map(addressOf));
  for (const address of addresses) queuedAt(address, waiting);
  const answers = addresses.map((address) => askLater(address, takeBack.asked));
  await until("the take-backs on stdout", () => [takenOut, went].every((helper) => commandsOf(helper).length === 2));
  report(addresses[0], [{ type: "hello", state: "busy" }, ...takeBack.reported]);
  report(addresses[1], [{ type: "hello", state: "busy" }, ...takeBack.went]);
  assert.deepEqual(await answers[0], { status: 200, body: {} });
  assert.deepEqual(await answers[1], { status: 200, body: { went: true } });
  assert.equal(get(addresses[0]).body.live.messages, undefined);
  const { live } = get(addresses[1]).body;
  assert.equal(live.messages, undefined);
  assert.deepEqual(live.rows, [{ id: waiting.id, kind: "user", text: waiting.text }]);
});

test('"Jetzt senden" for a message whose take-out is under way is refused, so nothing shows a message that never went', async () => {
  const { waiting } = SENT_MESSAGES;
  const { takeBack } = SENT_MESSAGES.steps;
  const helper = startHelper();
  const address = await addressOf(helper);
  queuedAt(address, waiting);
  const back = askLater(address, takeBack.asked);
  await until("the take-back on stdout", () => commandsOf(helper).length === 2);
  assert.deepEqual(ask(address, { path: "/send", body: { ...waiting, lane: "steer" } }), { status: 409, body: { error: "campfire-claude nimmt sie gerade heraus" } });
  report(address, takeBack.reported);
  assert.deepEqual(await back, { status: 200, body: {} });
  const { live } = get(address).body;
  assert.deepEqual([live.rows, live.messages], [[], undefined]);
  assert.equal(commandsOf(helper).length, 2);
});

test("a take-out of a message the helper process served as sent and has since let go, at a turn's end or once the session file holds it, is answered as gone", async () => {
  const { waiting, sent } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  queuedAt(address, waiting);
  ask(address, { path: "/send", body: toQueue(sent) });
  report(address, [{ type: "sent", id: sent.id }]);
  helper.write(SENT_MESSAGES.session.sent);
  assert.deepEqual(get(address).body.live.rows, [], "the session file holds it");
  report(address, [{ type: "sent", id: waiting.id }, { type: "end", turn: "t1", at: 1000 }]);
  assert.deepEqual(get(address).body.live.rows, []);
  for (const id of [waiting.id, sent.id]) {
    for (const path of ["/take-back", "/discard"]) assert.deepEqual(ask(address, { path, body: { id } }), { status: 200, body: { went: true } }, `${path} ${id}`);
  }
});

test("a failed message the chat takes back or discards leaves what the helper process serves, and nothing goes to the mod, which holds none; one the helper does not hold is refused", async () => {
  const { waiting, sent } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "idle" }]);
  for (const message of [waiting, sent]) ask(address, { path: "/send", body: toQueue(message) });
  report(address, [{ type: "unsent", id: waiting.id, reason: "a hook refused it" }, { type: "unsent", id: sent.id, reason: "a hook refused it" }]);
  assert.deepEqual(ask(address, { path: "/take-back", body: { id: waiting.id } }), { status: 200, body: {} });
  assert.deepEqual(ask(address, { path: "/discard", body: { id: sent.id } }), { status: 200, body: {} });
  assert.equal(get(address).body.live.messages, undefined);
  for (const path of ["/take-back", "/discard"]) {
    assert.deepEqual(ask(address, { path, body: { id: waiting.id } }), { status: 409, body: { error: "der Helper-Prozess hält sie nicht" } });
    assert.deepEqual(ask(address, { path, body: { id: "m 1" } }), { status: 400, body: { error: "no message id" } });
  }
  assert.deepEqual(ask(address, { path: "/send", body: toQueue(waiting) }), { status: 200, body: {} });
  await until("the commands on stdout", () => commandsOf(helper).length === 3);
  assert.deepEqual(commandsOf(helper).map((c) => c.split(" ")[1]), ["send", "send", "send"]);
});

test("messages the mod held when the terminal's conversation changed come with its hello as returned, served until the chat takes them back", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "idle", returned: [waiting] }]);
  assert.deepEqual(get(address).body.live.messages, [{ ...waiting, state: "returned" }]);
  assert.deepEqual(ask(address, { path: "/take-back", body: { id: waiting.id } }), { status: 200, body: {} });
  assert.equal(get(address).body.live.messages, undefined);
  report(address, [{ type: "hello", state: "idle", returned: [waiting] }]);
  assert.equal(get(address).body.live.messages, undefined);
  await sleep(100);
  assert.deepEqual(commandsOf(helper), []);
});

test("a message the mod could not send is served as failed with its reason, and may be sent again", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "idle" }]);
  ask(address, { path: "/send", body: toQueue(waiting) });
  report(address, [{ type: "unsent", id: waiting.id, reason: "a hook refused it" }]);
  assert.deepEqual(get(address).body.live, { connected: true, state: "idle", answering: false, rows: [], messages: [{ ...waiting, state: "failed", reason: "a hook refused it" }] });
  assert.deepEqual(ask(address, { path: "/send", body: toQueue(waiting) }), { status: 200, body: {} });
  assert.deepEqual(get(address).body.live, { connected: true, state: "idle", answering: false, rows: [{ id: waiting.id, kind: "user", text: waiting.text }] });
});

test("a message the mod has sent leaves the live rows when a turn ends, where the session file holds no row of its text", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "idle" }]);
  ask(address, { path: "/send", body: toQueue(waiting) });
  report(address, [{ type: "sent", id: waiting.id }, { type: "turn", turn: "t1", at: 0 }]);
  assert.deepEqual(get(address).body.live.rows, [{ id: waiting.id, kind: "user", text: waiting.text }]);
  report(address, [{ type: "end", turn: "t1", at: 1000 }]);
  assert.deepEqual(get(address).body.live.rows, []);
});

test("messages the mod holds when the helper process starts come with its hello, and are served as queued", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "busy", queued: [waiting] }]);
  assert.deepEqual(get(address).body.live, { connected: true, state: "busy", answering: false, rows: [], messages: [{ ...waiting, state: "queued" }] });
  assert.deepEqual(ask(address, { path: "/send", body: { ...waiting, lane: "steer" } }), { status: 200, body: {} });
});

test("a plugin's prompt the session saved as the person's own words, and one that went into a running answer, are served as the person's rows; a plugin's prompt in its own words is not", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const steered = SENT_MESSAGES.session.steered.at(-1);
  const byPlugin = { kind: "plugin", name: "sample-plugin" };
  const own = { ...first, uuid: "p1", origin: byPlugin, message: { role: "user", content: "Ein Plugin spricht." } };
  const ownIn = { ...steered, uuid: "p2", attachment: { ...steered.attachment, origin: byPlugin } };
  const helper = startHelper({ lines: [...SENT_MESSAGES.session.sent.slice(-3), own, ownIn] });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows, [
    { id: "q1", kind: "user", text: SENT_MESSAGES.waiting.text },
    { id: "u4", kind: "user", text: SENT_MESSAGES.sent.text },
  ]);
});

test("a message the person typed in the terminal while an answer ran, which went into that answer, is served as the person's row", async () => {
  const steered = SENT_MESSAGES.session.steered.at(-1);
  const typed = { ...steered, uuid: "q2", attachment: { ...steered.attachment, prompt: "Im Terminal getippt.", origin: { kind: "human" } } };
  const helper = startHelper({ lines: [typed] });
  const address = await addressOf(helper);
  assert.deepEqual(get(address).body.rows, [{ id: "q2", kind: "user", text: "Im Terminal getippt." }]);
});

test("a message whose text the session file already holds is served as the person's row until the file holds it again", async () => {
  const [, first] = SAVED_CONVERSATION.session;
  const again = { id: "m-again", text: first.message.content };
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "idle" }]);
  ask(address, { path: "/send", body: toQueue(again) });
  report(address, [{ type: "sent", id: again.id }]);
  assert.deepEqual(get(address).body.live.rows, [{ id: again.id, kind: "user", text: again.text }]);
});

test("a message with a line or paragraph separator reaches the mod as one line its pattern reads, the text unchanged", async () => {
  const text = `Erste${String.fromCodePoint(0x2028)}Zweite${String.fromCodePoint(0x2029)}Dritte`;
  const helper = startHelper();
  const address = await addressOf(helper);
  ask(address, { path: "/send", body: { id: "m-lines", text, lane: "steer" } });
  await until("the command on stdout", () => commandsOf(helper).length === 1);
  const [, verb, json] = /^campfire-helper: (send|stop|take-back|discard) (\{.*\})$/.exec(commandsOf(helper)[0]) ?? [];
  assert.equal(verb, "send");
  assert.deepEqual(JSON.parse(json), { id: "m-lines", text, lane: "steer" });
});

test("the mod's hello names the messages it holds: one the helper process served as sending is queued, and a queued one it no longer holds has failed unless a report after the hello says it went", async () => {
  const { waiting, sent } = SENT_MESSAGES;
  const gone = { id: "m-gone", text: "Weg." };
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "busy" }]);
  for (const message of [waiting, sent, gone]) ask(address, { path: "/send", body: toQueue(message) });
  report(address, [{ type: "queued", id: sent.id }, { type: "queued", id: gone.id }]);
  report(address, [{ type: "hello", state: "busy", queued: [waiting] }, { type: "sent", id: sent.id }]);
  assert.deepEqual(get(address).body.live, {
    connected: true,
    state: "busy",
    answering: false,
    rows: [{ id: sent.id, kind: "user", text: sent.text }],
    messages: [{ ...waiting, state: "queued" }, { ...gone, state: "failed", reason: "campfire-claude hält sie nicht mehr" }],
  });
});

test("the helper process serves whether an answer runs, waiting on the person too: from the start of a turn the mod reports, or the turn its hello names, until that turn's end; after a report went missing, not until a hello names one", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const answering = () => get(address).body.live.answering;
  report(address, [{ type: "hello", state: "idle" }]);
  assert.equal(answering(), false);
  report(address, [{ type: "state", state: "busy" }, { type: "turn", turn: "t1", at: 0 }, { type: "state", state: "waiting" }]);
  assert.equal(answering(), true);
  report(address, [{ type: "end", turn: "t0", at: 500 }]);
  assert.equal(answering(), true, "another turn's end");
  report(address, [{ type: "end", turn: "t1", at: 1000 }, { type: "state", state: "waiting" }]);
  assert.equal(answering(), false, "waiting with no answer running");
  report(address, [{ type: "turn", turn: "t2", at: 2000 }]);
  report(address, [{ type: "state", state: "busy" }], { seq: 9 });
  assert.equal(answering(), false);
  report(address, [{ type: "hello", state: "busy", turn: "t2" }]);
  assert.equal(answering(), true);
});

test("a stop the mod could not carry out is served with its reason until the next stop is asked for or a turn ends", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "busy" }, { type: "turn", turn: "t1", at: 0 }]);
  ask(address, { path: "/stop", body: {} });
  report(address, [{ type: "unstopped", reason: "campfire-claude kennt die laufende Antwort nicht" }]);
  assert.equal(get(address).body.live.unstopped, "campfire-claude kennt die laufende Antwort nicht");
  ask(address, { path: "/stop", body: {} });
  assert.equal(get(address).body.live.unstopped, undefined);
  report(address, [{ type: "unstopped", reason: "turn t1 is not running" }]);
  assert.equal(get(address).body.live.unstopped, "turn t1 is not running");
  report(address, [{ type: "end", turn: "t1", at: 1000 }]);
  assert.equal(get(address).body.live.unstopped, undefined);
});

test("a stop that stopped nothing is no longer served once the session is idle, nor one the mod reports while it is idle", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "busy" }]);
  ask(address, { path: "/stop", body: {} });
  report(address, [{ type: "unstopped", reason: "campfire-claude kennt die laufende Antwort nicht" }]);
  assert.equal(get(address).body.live.unstopped, "campfire-claude kennt die laufende Antwort nicht");
  report(address, [{ type: "state", state: "idle" }]);
  assert.equal(get(address).body.live.unstopped, undefined);
  ask(address, { path: "/stop", body: {} });
  report(address, [{ type: "unstopped", reason: "campfire-claude kennt die laufende Antwort nicht" }]);
  assert.equal(get(address).body.live.unstopped, undefined);
});

test("a message the mod has sent stays the person's row when a hello no longer names it among the ones it holds", async () => {
  const { waiting } = SENT_MESSAGES;
  const helper = startHelper();
  const address = await addressOf(helper);
  report(address, [{ type: "hello", state: "idle" }]);
  ask(address, { path: "/send", body: toQueue(waiting) });
  report(address, [{ type: "sent", id: waiting.id }]);
  report(address, [{ type: "hello", state: "busy" }]);
  const { live } = get(address).body;
  assert.deepEqual(live.rows, [{ id: waiting.id, kind: "user", text: waiting.text }]);
  assert.equal(live.messages, undefined);
});


// A request that waits for its answer, through a node of its own as FETCH, while the test goes on; `done` gives the answer.
function postLater(address, path, body) {
  const url = `${address.split("#")[0]}${path}`;
  const child = spawn("env", ["-u", "NODE_OPTIONS", process.execPath, "-e", FETCH, url, SAVED_CONVERSATION.tokenHeader, tokenOf(address), JSON.stringify(body)], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  const done = new Promise((resolve) => child.on("close", () => resolve(said ? JSON.parse(said) : null)));
  after(() => child.kill());
  return { child, done };
}
const readOnScreen = (address) => get(address, { more: { "x-campfire-on-screen": "1" } });
const approvalsOf = (address) => get(address).body.live.approvals ?? [];
const { command: COMMAND, folder: FOLDER, plain: PLAIN, replace: REPLACE, other: OTHER } = APPROVALS;
const helloWaiting = (address) => report(address, [{ type: "hello", state: "waiting", turn: LIVE_ANSWER.turn }]);

test("an approval the mod holds is served to the chat with its tool, command, description, rule, agent and choices, the open ones in the order they came; the chat's reply answers the mod with its choice, and the approval leaves", async () => {
  const helper = startHelper({ lines: LIVE_ANSWER.session.asked });
  const address = await addressOf(helper);
  helloWaiting(address);
  const command = postLater(address, "/ask", COMMAND.asked);
  await until("the command served", () => approvalsOf(address).length === 1);
  const folder = postLater(address, "/ask", FOLDER.asked);
  await until("the folder served", () => readOnScreen(address).body.live.approvals?.length === 2);
  assert.deepEqual(readOnScreen(address), { status: 200, body: APPROVALS.open });
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(COMMAND.replies.always) }), { status: 200, body: {} });
  assert.deepEqual(await command.done, { status: 200, body: { choice: "always" } });
  assert.deepEqual(readOnScreen(address).body.live.approvals, [FOLDER.served]);
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(FOLDER.replies.reject) }), { status: 200, body: {} });
  assert.deepEqual(await folder.done, { status: 200, body: { choice: "reject" } });
  assert.equal(get(address).body.live.approvals, undefined);
});

test("an approval is served with all the mod names of the call: the field the tool's dialog heads with and every other one below it in full, or another tool's whole input", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const replace = postLater(address, "/ask", REPLACE.asked);
  const other = postLater(address, "/ask", OTHER.asked);
  await until("both served", () => approvalsOf(address).length === 2);
  assert.deepEqual(approvalsOf(address).sort((a, b) => a.id.localeCompare(b.id)), [REPLACE.served, OTHER.served]);
  for (const [sequence, asked] of [[REPLACE, replace], [OTHER, other]]) {
    assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(sequence.replies.reject) }), { status: 200, body: {} });
    assert.deepEqual(await asked.done, { status: 200, body: { choice: "reject" } });
  }
});

test("a reply to an approval no longer open is refused, so the chat knows the terminal answered it; one with a choice the approval does not offer, or without its token, too", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(COMMAND.replies.once) }), { status: 409, body: { error: "die Anfrage ist nicht mehr offen" } });
  const plain = postLater(address, "/ask", PLAIN.asked);
  await until("the approval served", () => approvalsOf(address).length === 1);
  assert.deepEqual(approvalsOf(address), [PLAIN.served]);
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(PLAIN.replies.always) }), { status: 400, body: { error: "no such choice" } });
  assert.equal(get(address, { path: "/reply", body: JSON.stringify(PLAIN.replies.once), token: "0".repeat(32) }).status, 404);
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(PLAIN.replies.once) }), { status: 200, body: {} });
  assert.deepEqual(await plain.done, { status: 200, body: { choice: "once" } });
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(PLAIN.replies.once) }).status, 409);
});

test("an approval the mod reports answered in the terminal leaves the chat, and the mod's ask is answered as gone; one whose ask closes unanswered, as when the terminal refuses it, leaves too", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const command = postLater(address, "/ask", COMMAND.asked);
  await until("the approval served", () => approvalsOf(address).length === 1);
  report(address, [{ type: "answered", id: COMMAND.asked.id }]);
  assert.deepEqual(await command.done, { status: 200, body: { gone: true } });
  assert.deepEqual(approvalsOf(address), []);
  const plain = postLater(address, "/ask", PLAIN.asked);
  await until("the next approval served", () => approvalsOf(address).length === 1);
  plain.child.kill();
  await until("the closed approval gone", () => approvalsOf(address).length === 0);
});

test("a sub-agent's approval is held while a chat says with its reads that it is on screen, and goes to the terminal 3 seconds after the last such read, or after it came where none said so; the conversation's own stays held", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const command = postLater(address, "/ask", COMMAND.asked);
  await until("the command served", () => approvalsOf(address).length === 1);
  const unseen = postLater(address, "/ask", FOLDER.asked);
  await until("the sub-agent's served", () => approvalsOf(address).length === 2);
  let commandSaid = null;
  void command.done.then((said) => (commandSaid = said));
  assert.deepEqual(await unseen.done, { status: 200, body: { release: true } });
  await sleep(500);
  assert.equal(commandSaid, null, "the conversation's own request is held on");
  assert.deepEqual(approvalsOf(address), [COMMAND.served]);
  get(address, { path: "/reply", body: JSON.stringify(COMMAND.replies.once) });
  const seen = postLater(address, "/ask", FOLDER.asked);
  const until4s = Date.now() + 4000;
  let released = null;
  void seen.done.then((said) => (released = said));
  while (Date.now() < until4s) {
    readOnScreen(address);
    await sleep(500);
  }
  assert.equal(released, null, "held while a chat is on screen");
  const stopped = Date.now();
  assert.deepEqual(await seen.done, { status: 200, body: { release: true } });
  assert.ok(Date.now() - stopped > 2000, "let go only 3 s after the last read on screen");
});

test("a read that fails does not say a chat is on screen: the sub-agent's approval goes to the terminal 3 seconds after it came", async () => {
  const transcript = join(PROJECTS, "unreadable", "session.jsonl");
  mkdirSync(transcript, { recursive: true });
  const helper = startHelper({ lines: null, transcript });
  const address = await addressOf(helper);
  const came = Date.now();
  const folder = postLater(address, "/ask", FOLDER.asked);
  let released = null;
  void folder.done.then((said) => (released = said));
  while (released === null && Date.now() - came < 5000) {
    assert.equal(readOnScreen(address).status, 500);
    await sleep(300);
  }
  assert.deepEqual(released, { status: 200, body: { release: true } });
});

test("a hello naming the approvals the mod still holds answers every other one as gone, so the chat no longer shows it", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  const command = postLater(address, "/ask", COMMAND.asked);
  const plain = postLater(address, "/ask", PLAIN.asked);
  await until("both served", () => approvalsOf(address).length === 2);
  report(address, [{ type: "hello", state: "busy", held: [COMMAND.asked.id] }]);
  assert.deepEqual(await plain.done, { status: 200, body: { gone: true } });
  assert.deepEqual(approvalsOf(address), [COMMAND.served]);
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(COMMAND.replies.once) }), { status: 200, body: {} });
  assert.deepEqual(await command.done, { status: 200, body: { choice: "once" } });
});

test("an ask waits 9 minutes, then the mod asks again with the same id: a reply between two asks goes to the next one, a second reply is refused; an approval not asked again within 5 seconds leaves", async () => {
  const helper = startHelper({ more: { CAMPFIRE_ASK_WAIT_MS: "300" } });
  const address = await addressOf(helper);
  const first = postLater(address, "/ask", COMMAND.asked);
  assert.deepEqual(await first.done, { status: 200, body: { wait: true } });
  assert.deepEqual(approvalsOf(address), [COMMAND.served], "still open between two asks");
  assert.deepEqual(get(address, { path: "/reply", body: JSON.stringify(COMMAND.replies.always) }), { status: 200, body: {} });
  assert.equal(get(address, { path: "/reply", body: JSON.stringify(COMMAND.replies.once) }).status, 409);
  assert.deepEqual(approvalsOf(address), []);
  assert.deepEqual(await postLater(address, "/ask", COMMAND.asked).done, { status: 200, body: { choice: "always" } });
  const plain = postLater(address, "/ask", PLAIN.asked);
  assert.deepEqual(await plain.done, { status: 200, body: { wait: true } });
  await sleep(4000);
  assert.deepEqual(approvalsOf(address), [PLAIN.served]);
  await until("the approval not asked again gone", () => approvalsOf(address).length === 0, 3000);
});

test("the helper process holds an approval only with its token, as JSON naming its id, tool and command, the rest of the call as fields of a name and a text each", async () => {
  const helper = startHelper();
  const address = await addressOf(helper);
  for (const body of [
    { id: "a1", tool: "Bash" },
    { ...COMMAND.asked, tool: "" },
    { ...COMMAND.asked, onScreenOnly: "yes" },
    { ...COMMAND.asked, fields: { name: "content", text: "x" } },
    { ...COMMAND.asked, fields: [{ name: "content", text: 1 }] },
  ]) {
    assert.deepEqual(get(address, { path: "/ask", body: JSON.stringify(body) }), { status: 400, body: { error: "no approval" } }, JSON.stringify(body));
  }
  for (const body of ["{", JSON.stringify({ ...COMMAND.asked, id: "a 1" })]) {
    assert.deepEqual(get(address, { path: "/ask", body }), { status: 400, body: { error: "no message id" } }, body);
  }
  assert.equal(get(address, { path: "/ask", body: JSON.stringify(COMMAND.asked), token: "0".repeat(32) }).status, 404);
  assert.deepEqual(approvalsOf(address), []);
});
