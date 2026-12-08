import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine as Kit, MockClock } from 'claude-code/testing'
import { APPROVALS, LIVE_ANSWER, SAVED_CONVERSATION, SENT_MESSAGES } from './sequences/conversation'
import { hold, submitArgs } from '../hooks/register'
import type { Asked } from '../hooks/register'

const TRANSCRIPT = '/home/sample-user/.claude/projects/-home-sample-user-Repos-tender/0b6c1f2e.jsonl'
const SESSION_ENV = { CLAUDE_PID: '4242', CLAUDE_CODE_SESSION_ID: '0b6c1f2e' }

type Spawned = { argv: readonly string[]; env: Readonly<Record<string, string>> | undefined; ended: boolean }
// How a spawned child goes: `refused`, node does not start; else it
// writes `stdout`, its pieces in turn, then what a test writes to `feed`
// while it runs, then with `exits` writes `stderr` and ends with `code`
// (and `signal`), or runs until ended, or until `ends` resolves, then
// with code 0.
type Child = { refused?: string; exits?: { stderr: string; code: number | null; signal?: string }; stdout?: string[]; feed?: Feed; ends?: Promise<void> }
type Ending = { aborted: boolean; addEventListener: (type: 'abort', listener: () => void) => void }
class Feed {
  private lines: string[] = []
  private wake: (() => void) | null = null
  private done = false
  write(line: string): void {
    this.lines.push(line)
    this.wake?.()
  }
  end(): void {
    this.done = true
    this.wake?.()
  }
  async *read(signal: Ending): AsyncGenerator<string> {
    signal.addEventListener('abort', () => this.end())
    for (;;) {
      const line = this.lines.shift()
      if (line !== undefined) yield line
      else if (this.done || signal.aborted) return
      else await new Promise<void>((resolve) => (this.wake = resolve))
    }
  }
}
// The test runner's own timer; the engine's types leave it out.
declare function setTimeout(handler: () => void, ms: number): unknown

type Posted = { url: string; headers: Record<string, string> | undefined; seq: unknown; events: Record<string, unknown>[] }
// An approval the mod asked the helper process to hold, answered as `answer` says, or never.
type Ask = { url: string; body: Record<string, unknown>; answered: boolean; answer: (said: unknown, status?: number) => void }
type Ran = { exitCode: number; stdout: string; stderr?: string }
type Engine = {
  spawned: Spawned[]
  submitted: unknown[]
  aborted: unknown[]
  ran: string[][]
  labels: Record<string, string>
  logged: { text: string; to: string }[]
  transcript: { path: string }
  posted: Posted[]
  asks: Ask[]
  settle: () => Promise<void>
  clock: MockClock | null
}

// The engine beneath the mod: a session in `variables`' environment, in
// the state `status.now` names (idle by default; each session.state the mod
// passes on sets it; `info` runs after its info has read that state, before
// it answers), its transcript at `transcript.path`, `hookEnv`
// answering for the environment of a hook's process, spawns that go as
// `child` says, and the requests the mod sends (`posted`, each answered as
// `fetched` says), and the prompts it is given and the turns it is asked to
// stop (`submitted`, each answered as `entered` says, and `aborted`, as
// `abort` says), and the session's agents as `agents` lists them. Its clock is the kit's mocked one, or with `time` that
// time, which the test moves (the kit settles a running child's session only
// after a second), and which refuses to answer while `time.fails`.
type Options = {
  child?: Child
  hookEnv?: () => unknown
  fetched?: (url: string) => unknown
  time?: { now: number; fails?: boolean }
  status?: { now: string }
  info?: () => unknown
  labels?: Record<string, string>
  runs?: (argv: readonly string[]) => Ran | undefined
  entered?: (text: string) => unknown
  abort?: () => unknown
  permission?: () => unknown
  agents?: () => unknown
}
function session(
  on: On,
  variables: Record<string, string>,
  {
    child = {},
    hookEnv = () => ({ value: SESSION_ENV }),
    fetched = () => ({ value: { status: 200, ok: true, headers: {}, text: '{}' } }),
    time,
    status = { now: 'idle' },
    info,
    labels = {},
    runs = () => undefined,
    entered = (text) => ({ text }),
    abort = () => ({ value: undefined }),
    permission = () => ({}),
    agents = () => ({ value: [] }),
  }: Options = {},
): Engine {
  const spawned: Spawned[] = []
  const submitted: unknown[] = []
  const aborted: unknown[] = []
  const ran: string[][] = []
  const logged: { text: string; to: string }[] = []
  const posted: Posted[] = []
  const asks: Ask[] = []
  const transcript = { path: TRANSCRIPT }
  let settle: () => Promise<void>
  let clock: MockClock | null = null
  if (time) {
    on('clock.now', () => (time.fails ? { deny: 'clock gone' } : { value: time.now }) as never)
    settle = async () => {
      for (let seen = -1; seen !== posted.length; ) {
        seen = posted.length
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 20))
      }
    }
  } else {
    clock = mock.clock(on)
    settle = clock.settle
  }
  mock.env(on, variables)
  on('session.info', (() => {
    const answer = { value: { transcriptPath: transcript.path, state: { status: status.now } } }
    return info ? Promise.resolve(info()).then(() => answer) : answer
  }) as never)
  on('http.fetch', (_$, e) => {
    if (e.url.endsWith('/ask')) {
      return new Promise((resolve) => {
        const ask: Ask = {
          url: e.url,
          body: JSON.parse(String(e.init?.body)),
          answered: false,
          answer: (said, status = 200) => {
            ask.answered = true
            resolve({ value: { status, ok: status === 200, headers: {}, text: JSON.stringify(said) } })
          },
        }
        asks.push(ask)
      }) as never
    }
    const { seq, events } = JSON.parse(String(e.init?.body))
    posted.push({ url: e.url, headers: e.init?.headers, seq, events })
    return fetched(e.url) as never
  })
  on('session.state', (_$, e) => {
    status.now = e.status
    return { status: e.status }
  })
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('prompt.submit', (_$, e) => {
    submitted.push(e)
    return entered(e.text) as never
  })
  on('turn.abort', (_$, e) => (aborted.push(e), abort()) as never)
  on('turn.complete', () => ({ text: '' }))
  on('process.hookEnv', () => hookEnv() as never)
  on('process.run', (_$, e) => {
    ran.push([...e.argv])
    const answer = runs(e.argv) ?? herdr(e.argv, variables.HC_TERMINAL_ID ?? '', labels)
    return { value: { stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...answer } } as never
  })
  on('ui.log', (_$, e) => (logged.push({ text: e.text, to: e.to }), { value: null }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('classic.SessionStart', () => ({}))
  on('classic.PermissionRequest', () => permission() as never)
  on('agent.list', () => agents() as never)
  on('ui.render', () => 'dialog' as never)
  on('process.spawn', async function* (_$, e, next) {
    const started: Spawned = { argv: e.argv, env: e.env, ended: false }
    spawned.push(started)
    try {
      if (child.refused) throw new Error(child.refused)
      for (const text of child.stdout ?? []) yield { stream: 'stdout', text }
      for await (const text of child.feed?.read(next.signal) ?? []) yield { stream: 'stdout', text }
      if (child.exits) {
        yield { stream: 'stderr', text: child.exits.stderr }
        return { value: { code: child.exits.code, signal: child.exits.signal ?? null } }
      }
      const ended = next.signal.aborted ? false : await new Promise<boolean>((resolve) => {
        next.signal.addEventListener('abort', () => resolve(false))
        void child.ends?.then(() => resolve(true))
      })
      if (ended) return { value: { code: 0, signal: null } }
    } finally {
      started.ended = true
    }
    return { value: { code: null, signal: 'SIGTERM' } }
  })
  return { spawned, submitted, aborted, ran, labels, logged, transcript, posted, asks, settle, clock }
}

// hc and herdr-app as a running herdr answers them: the terminal in a pane
// of its own, `labels` its labels, a split giving the chat pane CHAT_PANE.
const TERMINAL_PANE = 'p4f1a'
const CHAT_PANE = 'p9c2e'
function herdr(argv: readonly string[], terminal: string, labels: Record<string, string>): Ran {
  const [program, command, ...rest] = argv
  if (program === 'hc' && command === 'get') return { exitCode: 0, stdout: JSON.stringify({ address: terminal, labels }) }
  if (program === 'hc' && command === 'label') {
    const [key, value] = rest[1]!.split('=') as [string, string]
    if (value) labels[key] = value
    else delete labels[key]
    return { exitCode: 0, stdout: '' }
  }
  if (program === 'herdr-app' && command === 'ls') {
    return { exitCode: 0, stdout: JSON.stringify({ spaces: [{ id: 'w1', tabs: [{ id: 'c1', terminals: [{ terminal: 't9', pane: 'p1' }, { terminal, pane: TERMINAL_PANE }] }] }] }) }
  }
  if (program === 'herdr-app' && rest[0] === 'pane.split') return { exitCode: 0, stdout: JSON.stringify({ pane: CHAT_PANE, terminal: null }) }
  if (program === 'herdr-app' && rest[0] === 'pane.close') return { exitCode: 0, stdout: '{}' }
  return { exitCode: 127, stdout: '', stderr: `${program}: not found` }
}

// A helper process that names `address` on stdout, the line in two pieces.
const serving = (address: string): Child => {
  const line = `campfire-helper: serving ${address}\n`
  return { stdout: [line.slice(0, 20), line.slice(20)] }
}
const reported = (posted: Posted[]): Record<string, unknown>[] => {
  const events: Record<string, unknown>[] = []
  for (const e of posted.flatMap((p) => p.events)) {
    const last = events.at(-1)
    const same = last && typeof e.text === 'string' && ['type', 'turn', 'step', 'index'].every((k) => last[k] === e[k])
    if (same) last.text = String(last.text) + String(e.text)
    else events.push({ ...e })
  }
  return events
}

// The model's responses of LIVE_ANSWER beneath the mod, each chunk at its time.
function model(on: On, time: { now: number }): void {
  on('turn.step', async function* (_$, e) {
    const step = LIVE_ANSWER.steps[e.index]!
    for (const { at, chunk } of step.chunks) {
      time.now = at
      yield chunk as never
    }
    return { turnId: e.turnId, index: e.index, ...step.result } as never
  })
}

// LIVE_ANSWER's turn, through the mod: the session busy, the turn's start,
// its steps (each read to its end), its end and the session idle again;
// gives what each step's stream yielded and returned.
async function liveTurn($: Kit, engine: Engine, time: { now: number }, agentId?: string): Promise<{ chunks: unknown[]; result: unknown }[]> {
  const turn = LIVE_ANSWER.turn
  const agent = agentId === undefined ? {} : { agentId }
  time.now = LIVE_ANSWER.busyAt
  await $.session.state({ status: 'busy' })
  time.now = LIVE_ANSWER.startAt
  await $.turn.start({ text: 'Und für Minuten?', turnId: turn, ...agent })
  const steps: { chunks: unknown[]; result: unknown }[] = []
  for (const index of LIVE_ANSWER.steps.keys()) {
    const stream = $.turn.step({ turnId: turn, index, model: 'claude-opus-5-5', messageCount: 2, ...agent })
    const chunks: unknown[] = []
    for (;;) {
      const piece = await stream.next()
      if (piece.done) {
        steps.push({ chunks, result: piece.value })
        break
      }
      chunks.push(piece.value)
    }
  }
  time.now = LIVE_ANSWER.endAt
  await $.turn.complete({ answer: '', durationMs: LIVE_ANSWER.endAt - LIVE_ANSWER.startAt, isAborted: false, turnId: turn, reason: 'answer', ...agent } as never)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  return steps
}

const shown = (logged: Engine['logged']): string[] => logged.filter((l) => l.to === 'transcript').map((l) => l.text)

const start = { cwd: '/home/sample-user/Repos/tender', surface: 'terminal', isInteractive: true } as const
const end = { reason: 'prompt_input_exit', sessionId: '0b6c1f2e', resume: {} } as never
const NEXT_SESSION = '7d1e2f3a'
const NEXT_TRANSCRIPT = `/home/sample-user/.claude/projects/-home-sample-user-Repos-tender/${NEXT_SESSION}.jsonl`

test("in a herdr terminal the session's start starts its helper process, for that terminal and the session's transcript", async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  expect(spawned.length).toBe(1)
  const [program, script, ...args] = spawned[0]?.argv ?? []
  expect(program).toBe('node')
  expect(script?.endsWith('/helper/campfire-helper.mjs')).toBe(true)
  expect(args).toEqual(['--terminal', SAVED_CONVERSATION.terminal, '--transcript', TRANSCRIPT])
  expect(spawned[0]?.env).toEqual(SESSION_ENV)
})

test('outside a herdr terminal the Claude Code mod starts no helper process', async ($, on) => {
  const { spawned, settle } = session(on, {})
  await $.session.start(start)
  await settle()
  expect(spawned).toEqual([])
})

test('a run with no person at the prompt starts no helper process, in a herdr terminal too', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start({ ...start, surface: null, isInteractive: false })
  await settle()
  expect(spawned).toEqual([])
})

test('/exit ends the helper process with the session, and says nothing of it in the terminal', async ($, on) => {
  const { spawned, logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([false])
  await $.session.end(end)
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([true])
  expect(shown(logged)).toEqual([])
})

test('after /clear a new helper process serves the new conversation, and the old one ends', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  await $.session.end({ reason: 'clear', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([true, false])
  expect(spawned[1]?.argv.slice(2)).toEqual(['--terminal', SAVED_CONVERSATION.terminal, '--transcript', NEXT_TRANSCRIPT])
})

test('/resume in a running process starts a new helper process for the resumed conversation, and the old one ends', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  await $.session.end({ reason: 'resume', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.classic.SessionStart({ source: 'resume', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([true, false])
  expect(spawned[1]?.argv.slice(2)).toEqual(['--terminal', SAVED_CONVERSATION.terminal, '--transcript', NEXT_TRANSCRIPT])
})

test('a branch of the conversation, a fork, starts a new helper process for it, and the old one ends', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  await $.classic.SessionStart({ source: 'fork', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([true, false])
  expect(spawned[1]?.argv.slice(2)).toEqual(['--terminal', SAVED_CONVERSATION.terminal, '--transcript', NEXT_TRANSCRIPT])
})

test('a restart of the session inside the process starts one new helper process for its conversation, whether the session starts again or only its SessionStart comes', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  await $.session.end({ reason: 'other', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.session.start(start)
  await $.classic.SessionStart({ source: 'startup', session_id: '0b6c1f2e', transcript_path: TRANSCRIPT })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([true, false])
  await $.session.end({ reason: 'other', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.classic.SessionStart({ source: 'resume', session_id: '0b6c1f2e', transcript_path: TRANSCRIPT })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([true, true, false])
  expect(spawned[2]?.argv.slice(2)).toEqual(['--terminal', SAVED_CONVERSATION.terminal, '--transcript', TRANSCRIPT])
})

test("the session's own start, heard again as its SessionStart, starts one helper process", async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await $.classic.SessionStart({ source: 'startup', session_id: '0b6c1f2e', transcript_path: TRANSCRIPT })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([false])
})

test('a compaction starts no further helper process', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start(start)
  await settle()
  await $.classic.SessionStart({ source: 'compact' })
  await settle()
  expect(spawned.map((c) => c.ended)).toEqual([false])
})

test('a compaction starts no helper process where the one before has ended either', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { exits: { stderr: 'campfire-helper: hc label: no terminal t7\n', code: 1 } } })
  await $.session.start(start)
  await settle()
  await $.classic.SessionStart({ source: 'compact', session_id: '0b6c1f2e', transcript_path: TRANSCRIPT })
  await settle()
  expect(spawned.length).toBe(1)
})

test('/resume of the conversation whose helper process ended with an error starts a new one for it', async ($, on) => {
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { exits: { stderr: 'campfire-helper: hc label: no terminal t7\n', code: 1 } } })
  await $.session.start(start)
  await settle()
  await $.classic.SessionStart({ source: 'resume', session_id: '0b6c1f2e', transcript_path: TRANSCRIPT })
  await settle()
  expect(spawned.length).toBe(2)
})

test('outside a herdr terminal /clear starts no helper process either', async ($, on) => {
  const { spawned, settle } = session(on, {})
  await $.session.start(start)
  await $.classic.SessionStart({ source: 'clear', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await settle()
  expect(spawned).toEqual([])
})

test('where node does not start, the terminal shows one line saying so', async ($, on) => {
  const { logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { refused: 'spawn node ENOENT' } })
  await $.session.start(start)
  await settle()
  const lines = shown(logged)
  expect(lines.length).toBe(1)
  expect(lines[0]?.startsWith('campfire-claude: Der Helper-Prozess startete nicht (node ausführen): ')).toBe(true)
})

test('where the session keeps no transcript, the terminal shows one line saying so, and no helper process starts', async ($, on) => {
  const { spawned, logged, transcript, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  transcript.path = ''
  await $.session.start(start)
  await settle()
  expect(spawned).toEqual([])
  expect(shown(logged)).toEqual(['campfire-claude: Der Helper-Prozess startete nicht (Sitzung lesen): die Sitzung führt keine Transkriptdatei'])
})

test('where the helper process ends with an error, the terminal shows one line with its exit code and its last words', async ($, on) => {
  const stderr = 'campfire-helper: hc label: no terminal t7\n'
  const { logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { exits: { stderr, code: 1 } } })
  await $.session.start(start)
  await settle()
  expect(shown(logged)).toEqual(['campfire-claude: Der Helper-Prozess endete mit Exit-Code 1: campfire-helper: hc label: no terminal t7'])
})

test('where the session gives no environment for the helper process, the terminal shows one line saying so, and no helper process starts', async ($, on) => {
  const { spawned, logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { hookEnv: () => ({ deny: 'x' }) })
  await $.session.start(start)
  await settle()
  expect(spawned).toEqual([])
  expect(shown(logged)).toEqual(['campfire-claude: Der Helper-Prozess startete nicht (Sitzung lesen): campfire-claude: $.process.hookEnv: x'])
})

test('where a signal ends the helper process, the terminal shows one line with the signal and its last words', async ($, on) => {
  const { logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { exits: { stderr: 'boom\n', code: null, signal: 'SIGKILL' } } })
  await $.session.start(start)
  await settle()
  expect(shown(logged)).toEqual(['campfire-claude: Der Helper-Prozess endete durch SIGKILL: boom'])
})

test('a new conversation while the helper process for the one before still waits for its environment starts only the new one', async ($, on) => {
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const { spawned, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { hookEnv: async () => (await held, { value: SESSION_ENV }) })
  await $.session.start(start)
  await $.classic.SessionStart({ source: 'fork', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  release()
  await settle()
  expect(spawned.map((c) => [c.ended, c.argv.at(-1)])).toEqual([[false, NEXT_TRANSCRIPT]])
})

test("the mod reports a turn as it comes to the helper process that named its address on stdout: the session's state, the turn's start and end, the thinking and the answer's text piece by piece, where a tool call starts and a response stops; the answer streams on unchanged", async ($, on) => {
  const time = { now: 0 }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), time })
  const { posted, settle } = engine
  model(on, time)
  await $.session.start(start)
  await settle()
  const steps = await liveTurn($, engine, time)
  const [url, token] = SAVED_CONVERSATION.address.split('#')
  expect(posted.length > 0).toBe(true)
  for (const p of posted) expect([p.url, p.headers]).toEqual([`${url}/live`, { [SAVED_CONVERSATION.tokenHeader]: token }])
  expect(reported(posted)).toEqual(LIVE_ANSWER.reported)
  expect(steps).toEqual(LIVE_ANSWER.steps.map((s, index) => ({ chunks: s.chunks.map((c) => c.chunk), result: { turnId: LIVE_ANSWER.turn, index, ...s.result } })))
})

test("the mod reports nothing of a sub-agent's turns, and their answers stream on unchanged", async ($, on) => {
  const time = { now: 0 }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), time })
  const { posted, settle } = engine
  model(on, time)
  await $.session.start(start)
  await settle()
  const steps = await liveTurn($, engine, time, 'agent-1')
  expect(reported(posted)).toEqual([{ type: 'hello', state: 'idle' }, { type: 'state', state: 'busy' }, { type: 'state', state: 'idle' }])
  expect(steps.map((s) => s.chunks)).toEqual(LIVE_ANSWER.steps.map((s) => s.chunks.map((c) => c.chunk)))
})

test('before a helper process names its address the mod reports nothing, and the answer streams on unchanged', async ($, on) => {
  const time = { now: 0 }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { time })
  const { posted, settle } = engine
  model(on, time)
  await $.session.start(start)
  await settle()
  const steps = await liveTurn($, engine, time)
  expect(posted).toEqual([])
  expect(steps.map((s) => s.chunks)).toEqual(LIVE_ANSWER.steps.map((s) => s.chunks.map((c) => c.chunk)))
})

test("a report the helper process refuses or that does not reach it goes to the debug log, and one line in the terminal says so for the whole outage; the next report starts with the session's state anew, and the reports are numbered", async ($, on) => {
  let calls = 0
  const time = { now: 0 }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, {
    child: serving(SAVED_CONVERSATION.address),
    time,
    fetched: () => {
    calls++
    if (calls === 2) return { value: { status: 413, ok: false, headers: {}, text: '{"error":"report too large"}' } }
    if (calls === 3) return { deny: 'connection refused' }
    return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
    },
  })
  const { posted, logged, settle } = engine
  model(on, time)
  await $.session.start(start)
  await settle()
  await liveTurn($, engine, time)
  expect(shown(logged)).toEqual(['campfire-claude: Der Chat bekommt keine Live-Updates (HTTP 413); er zeigt den gespeicherten Stand.'])
  const failed = logged.filter((l) => l.to === 'debug' && l.text.startsWith('campfire-claude: report')).map((l) => l.text)
  expect(failed.length).toBe(2)
  expect(failed[0]).toBe('campfire-claude: report to the helper process failed: HTTP 413')
  expect(failed[1]?.endsWith('connection refused')).toBe(true)
  expect(posted.map((p) => p.seq)).toEqual(posted.map((_, i) => i + 1))
  expect(posted[2]?.events[0]).toEqual({ type: 'hello', state: 'busy', turn: LIVE_ANSWER.turn, held: [] })
  expect(posted[3]?.events[0]).toEqual({ type: 'hello', state: 'busy', turn: LIVE_ANSWER.turn, held: [] })
  expect(posted.slice(4).flatMap((p) => p.events).some((e) => e.type === 'hello')).toBe(false)
})

test("the mod's hello names the conversation's running answer, so the helper process can tell a stop has one to end; a sub-agent's turn is none", async ($, on) => {
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), time: { now: 0 }, status: { now: 'waiting' } })
  await $.turn.start({ text: 'Und für Minuten?', turnId: LIVE_ANSWER.turn })
  await $.turn.start({ text: 'Ein Sub-Agent.', turnId: 'turn-agent', agentId: 'agent-1' })
  await $.session.start(start)
  await engine.settle()
  expect(engine.posted.map((p) => p.events)).toEqual([[{ type: 'hello', state: 'waiting', turn: LIVE_ANSWER.turn }]])
})

test('a later outage, after the helper process took a report again, gets a line of its own in the terminal', async ($, on) => {
  let down = false
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, {
    child: serving(SAVED_CONVERSATION.address),
    time: { now: 0 },
    fetched: () => ({ value: down ? { status: 503, ok: false, headers: {}, text: '{}' } : { status: 200, ok: true, headers: {}, text: '{}' } }),
  })
  await $.session.start(start)
  await engine.settle()
  for (const [status, failing] of [['busy', true], ['idle', false], ['busy', true]] as const) {
    down = failing
    await $.session.state({ status })
    await engine.settle()
  }
  const line = 'campfire-claude: Der Chat bekommt keine Live-Updates (HTTP 503); er zeigt den gespeicherten Stand.'
  expect(shown(engine.logged)).toEqual([line, line])
})

test("the mod's first report names the session's state as it is then, busy where the helper process names its address in a turn", async ($, on) => {
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), time: { now: 0 }, status: { now: 'busy' } })
  await $.session.start(start)
  await engine.settle()
  expect(engine.posted.map((p) => p.events)).toEqual([[{ type: 'hello', state: 'busy' }]])
})

test("where the session's clock fails, the turn and its answer go on unchanged, and the reports carry the time last read", async ($, on) => {
  const time = { now: 5000, fails: false }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), time })
  model(on, time)
  await $.session.start(start)
  await engine.settle()
  await $.turn.start({ text: 'Erst einmal.', turnId: 'turn-0' })
  time.fails = true
  const steps = await liveTurn($, engine, time)
  expect(steps).toEqual(LIVE_ANSWER.steps.map((s, index) => ({ chunks: s.chunks.map((c) => c.chunk), result: { turnId: LIVE_ANSWER.turn, index, ...s.result } })))
  const timed = reported(engine.posted).filter((e) => 'at' in e && e.turn === LIVE_ANSWER.turn)
  expect(timed.map((e) => e.type)).toEqual(LIVE_ANSWER.reported.filter((e) => 'at' in e).map((e) => e.type))
  expect([...new Set(timed.map((e) => e.at))]).toEqual([5000])
  expect(engine.logged.some((l) => l.to === 'debug' && l.text.includes('clock gone'))).toBe(true)
})

test('once the helper process has ended, the mod reports nothing more, and the answer streams on unchanged', async ($, on) => {
  const time = { now: 0 }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { ...serving(SAVED_CONVERSATION.address), exits: { stderr: 'campfire-helper: the session ended\n', code: 0 } }, time })
  model(on, time)
  await $.session.start(start)
  await engine.settle()
  const before = engine.posted.length
  const steps = await liveTurn($, engine, time)
  expect(engine.posted.length).toBe(before)
  expect(steps.map((s) => s.chunks)).toEqual(LIVE_ANSWER.steps.map((s) => s.chunks.map((c) => c.chunk)))
})

test('after /clear the reports go to the new helper process alone', async ($, on) => {
  const OTHER = 'http://127.0.0.1:43124#fedcba9876543210fedcba9876543210'
  let spawns = 0
  const time = { now: 0 }
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, {
    child: {
      get stdout() {
        return serving(++spawns === 1 ? SAVED_CONVERSATION.address : OTHER).stdout
      },
    },
    time,
  })
  const { posted, settle } = engine
  model(on, time)
  await $.session.start(start)
  await settle()
  await $.session.end({ reason: 'clear', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await settle()
  const before = posted.length
  await liveTurn($, engine, time)
  expect(posted.slice(before).every((p) => p.url === 'http://127.0.0.1:43124/live')).toBe(true)
  expect(reported(posted.slice(before))).toEqual(LIVE_ANSWER.reported.slice(1))
  const toNew = posted.filter((p) => p.url === 'http://127.0.0.1:43124/live')
  expect(toNew.map((p) => p.seq)).toEqual(toNew.map((_, i) => i + 1))
})

test('a report to the helper process before /clear that fails only after it says nothing in the terminal, and the reports to the new one start as they would', async ($, on) => {
  const OTHER = 'http://127.0.0.1:43124#fedcba9876543210fedcba9876543210'
  let spawns = 0
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, {
    child: {
      get stdout() {
        return serving(++spawns === 1 ? SAVED_CONVERSATION.address : OTHER).stdout
      },
    },
    time: { now: 0 },
    fetched: async (url) => {
      if (url.startsWith('http://127.0.0.1:43124/')) return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
      await held
      return { deny: 'connection refused' }
    },
  })
  const { posted, logged, settle } = engine
  await $.session.start(start)
  await settle()
  await $.session.end({ reason: 'clear', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await settle()
  release()
  await settle()
  expect(shown(logged)).toEqual([])
  expect(posted.filter((p) => p.url === 'http://127.0.0.1:43124/live').map((p) => [p.seq, p.events])).toEqual([[1, [{ type: 'hello', state: 'idle' }]]])
})

const DOWN = { value: { status: 503, ok: false, headers: {}, text: '{}' } }
const UP = { value: { status: 200, ok: true, headers: {}, text: '{}' } }
const LINE_503 = 'campfire-claude: Der Chat bekommt keine Live-Updates (HTTP 503); er zeigt den gespeicherten Stand.'

test("while reports to the helper process fail, the mod says hello again every 5 seconds with the session's state until one gets through, so the session's state reaches it; the terminal shows one line for it all", async ($, on) => {
  let down = false
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), fetched: () => (down ? DOWN : UP) })
  const { posted, settle } = engine
  const clock = engine.clock!
  await $.session.start(start)
  await settle()
  down = true
  await $.session.state({ status: 'busy' })
  await settle()
  await $.session.state({ status: 'idle' })
  await settle()
  const failed = posted.length
  await clock.advance(4999)
  expect(posted.length).toBe(failed)
  await clock.advance(1)
  expect(posted.slice(failed).map((p) => p.events)).toEqual([[{ type: 'hello', state: 'idle', held: [] }]])
  await clock.advance(5000)
  expect(posted.length).toBe(failed + 2)
  down = false
  await clock.advance(5000)
  expect(posted.slice(failed).map((p) => p.events)).toEqual(Array(3).fill([{ type: 'hello', state: 'idle', held: [] }]))
  await clock.advance(60000)
  expect(posted.length).toBe(failed + 3)
  expect(posted.map((p) => p.seq)).toEqual(posted.map((_, i) => i + 1))
  expect(shown(engine.logged)).toEqual([LINE_503])
})

test('a hello that is under way holds the next one back until it is answered', async ($, on) => {
  let down = false
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, {
    child: serving(SAVED_CONVERSATION.address),
    fetched: async () => {
      if (!down) return UP
      if (engine.posted.length === 3) await held
      return DOWN
    },
  })
  const { posted, settle } = engine
  const clock = engine.clock!
  await $.session.start(start)
  await settle()
  down = true
  await $.session.state({ status: 'busy' })
  await settle()
  await clock.advance(5000)
  expect(posted.length).toBe(3)
  await clock.advance(30000)
  expect(posted.length).toBe(3)
  release()
  await settle()
  await clock.advance(5000)
  expect(posted.length).toBe(4)
})

test('the hellos stop when the session ends', async ($, on) => {
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), fetched: () => DOWN })
  await $.session.start(start)
  await engine.settle()
  await $.session.end(end)
  await engine.settle()
  const before = engine.posted.length
  await engine.clock!.advance(30000)
  expect(before).toBe(1)
  expect(engine.posted.length).toBe(before)
})

test('the hellos stop when the helper process ends', async ($, on) => {
  let finish = (): void => {}
  const ends = new Promise<void>((resolve) => (finish = resolve))
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { ...serving(SAVED_CONVERSATION.address), ends }, fetched: () => DOWN })
  await $.session.start(start)
  await engine.settle()
  finish()
  await engine.settle()
  const before = engine.posted.length
  await engine.clock!.advance(30000)
  expect(before).toBe(1)
  expect(engine.posted.length).toBe(before)
})

const { chatMod: CHAT_MOD, chatLabel: CHAT_LABEL, chatProps: CHAT_PROPS } = SAVED_CONVERSATION
const SPLIT = (): string[] => ['herdr-app', 'do', 'pane.split', JSON.stringify({ direction: 'right', pane: TERMINAL_PANE, mod: CHAT_MOD, props: CHAT_PROPS })]

test("in a herdr terminal the session's start opens the chat beside it: herdr splits the terminal's pane with campfire, the terminal's address in its props, and the terminal's label names the chat's pane", async ($, on) => {
  const terminal = SAVED_CONVERSATION.terminal
  const { ran, labels, logged, settle } = session(on, { HC_TERMINAL_ID: terminal })
  await $.session.start(start)
  await settle()
  expect(ran).toEqual([['hc', 'get', terminal, '--json'], ['herdr-app', 'ls'], SPLIT(), ['hc', 'label', terminal, `${CHAT_LABEL}=${CHAT_PANE}`]])
  expect(labels).toEqual({ [CHAT_LABEL]: CHAT_PANE })
  expect(shown(logged)).toEqual([])
})

test('a session started again in a terminal whose chat is open opens no second one, after a restart inside the process too', async ($, on) => {
  const terminal = SAVED_CONVERSATION.terminal
  const { ran, settle } = session(on, { HC_TERMINAL_ID: terminal })
  await $.session.start(start)
  await settle()
  await $.session.end({ reason: 'other', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.session.start(start)
  await settle()
  expect(ran.filter((argv) => argv[2] === 'pane.split')).toEqual([SPLIT()])
  expect(ran.filter((argv) => argv[2] === 'pane.close')).toEqual([])
})

test('outside a herdr terminal the session opens no chat', async ($, on) => {
  const outside = session(on, {})
  await $.session.start(start)
  await outside.settle()
  expect(outside.ran).toEqual([])
})

test('a run with no person at the prompt opens no chat, in a herdr terminal too', async ($, on) => {
  const { ran, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal })
  await $.session.start({ ...start, surface: null, isInteractive: false })
  await settle()
  expect(ran).toEqual([])
})

test('a split herdr refuses leaves one line in the terminal saying why', async ($, on) => {
  const terminal = SAVED_CONVERSATION.terminal
  const refusing = (argv: readonly string[]): Ran | undefined =>
    argv[2] === 'pane.split' ? { exitCode: 1, stdout: JSON.stringify({ error: 'no pane "p4f1a"' }) } : undefined
  const { ran, logged, settle } = session(on, { HC_TERMINAL_ID: terminal }, { runs: refusing })
  await $.session.start(start)
  await settle()
  expect(ran.at(-1)).toEqual(SPLIT())
  expect(shown(logged)).toEqual(['campfire-claude: Der Chat öffnete sich nicht: no pane "p4f1a"'])
})

test('where herdr is not running the session opens no chat, and the terminal says nothing', async ($, on) => {
  const down = (argv: readonly string[]): Ran | undefined => (argv[0] === 'herdr-app' ? { exitCode: 1, stdout: '', stderr: 'herdr-app: no Herdr is running' } : undefined)
  const { ran, logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { runs: down })
  await $.session.start(start)
  await settle()
  expect(ran.map((argv) => argv.slice(0, 2))).toEqual([['hc', 'get'], ['herdr-app', 'ls']])
  expect(shown(logged)).toEqual([])
})

test('a terminal herdr shows in no pane gets no chat', async ($, on) => {
  const elsewhere = (argv: readonly string[]): Ran | undefined =>
    argv[1] === 'ls' ? { exitCode: 0, stdout: JSON.stringify({ spaces: [{ id: 'w1', tabs: [{ id: 'c1', terminals: [{ terminal: 't9', pane: 'p1' }] }] }] }) } : undefined
  const { ran, logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { runs: elsewhere })
  await $.session.start(start)
  await settle()
  expect(ran.map((argv) => argv.slice(0, 2))).toEqual([['hc', 'get'], ['herdr-app', 'ls']])
  expect(shown(logged)).toEqual([])
})

test("ending the session closes its chat and frees the terminal's label; /clear and /resume keep it", async ($, on) => {
  const terminal = SAVED_CONVERSATION.terminal
  const { ran, labels, settle } = session(on, { HC_TERMINAL_ID: terminal })
  await $.session.start(start)
  await settle()
  for (const reason of ['clear', 'resume']) await $.session.end({ reason, sessionId: '0b6c1f2e', resume: {} } as never)
  await settle()
  expect(ran.filter((argv) => argv[2] === 'pane.close')).toEqual([])
  ran.length = 0
  await $.session.end(end)
  await settle()
  expect(ran).toEqual([['hc', 'get', terminal, '--json'], ['herdr-app', 'do', 'pane.close', JSON.stringify({ pane: CHAT_PANE })], ['hc', 'label', terminal, `${CHAT_LABEL}=`]])
  expect(labels).toEqual({})
})

test("where herdr cannot close the chat the terminal's label stays, so the chat that comes back with herdr serves the next session", async ($, on) => {
  const terminal = SAVED_CONVERSATION.terminal
  const down = (argv: readonly string[]): Ran | undefined => (argv[2] === 'pane.close' ? { exitCode: 1, stdout: '', stderr: 'herdr-app: no Herdr is running' } : undefined)
  const { labels, logged, settle } = session(on, { HC_TERMINAL_ID: terminal }, { runs: down, labels: { [CHAT_LABEL]: CHAT_PANE } })
  await $.session.start(start)
  await $.session.end(end)
  await settle()
  expect(labels).toEqual({ [CHAT_LABEL]: CHAT_PANE })
  expect(shown(logged)).toEqual([])
})

test("where herdr-app ends with an error and says nothing, the terminal's label stays", async ($, on) => {
  const crashed = (argv: readonly string[]): Ran | undefined => (argv[2] === 'pane.close' ? { exitCode: 134, stdout: '', stderr: '' } : undefined)
  const { labels, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { runs: crashed, labels: { [CHAT_LABEL]: CHAT_PANE } })
  await $.session.start(start)
  await $.session.end(end)
  await settle()
  expect(labels).toEqual({ [CHAT_LABEL]: CHAT_PANE })
})

test("a chat herdr no longer has frees the terminal's label at the session's end, so the next session opens a new one", async ($, on) => {
  const gone = (argv: readonly string[]): Ran | undefined =>
    argv[2] === 'pane.close' ? { exitCode: 1, stdout: JSON.stringify({ error: `no pane "${CHAT_PANE}"` }) } : undefined
  const { labels, logged, settle } = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { runs: gone, labels: { [CHAT_LABEL]: CHAT_PANE } })
  await $.session.start(start)
  await $.session.end(end)
  await settle()
  expect(labels).toEqual({})
  expect(shown(logged)).toEqual([])
})

// A session in a herdr terminal whose helper process names its address, then writes what a test writes to the feed.
async function chatting($: Kit, on: On, options: Options = {}): Promise<Engine & { feed: Feed }> {
  const feed = new Feed()
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: { ...serving(SAVED_CONVERSATION.address), feed }, time: { now: 0 }, ...options })
  await $.session.start(start)
  await engine.settle()
  return { ...engine, feed }
}
const told = (engine: Engine, line: string): Promise<void> => {
  ;(engine as Engine & { feed: Feed }).feed.write(`${line}\n`)
  return engine.settle()
}
const aboutMessages = (posted: Posted[]): Record<string, unknown>[] => reported(posted).filter((e) => ['queued', 'sent', 'unsent', 'taken-out', 'went'].includes(String(e.type)))
// A prompt.submit hook sees no `wait` of the mod's: the engine reads it once, and the hook's `wait` is the person's own flag.
const byChat = (text: string): Record<string, unknown> => ({ text, origin: { kind: 'plugin', name: 'campfire-claude', asUser: true } })

test("a message the chat sends while the session is idle goes to the session at once as the person's own words, unchanged, and the mod reports it sent", async ($, on) => {
  const { send } = SENT_MESSAGES.steps
  const engine = await chatting($, on)
  await told(engine, send.command)
  expect(engine.submitted.length).toBe(1)
  expect(engine.submitted[0]).toMatchObject(byChat(send.submitted.text))
  expect(aboutMessages(engine.posted)).toEqual(send.reported)
})

test('a message the chat sends while the session works waits in the mod, which reports it queued, and goes to the session as a turn of its own once the session is idle', async ($, on) => {
  const { queue, steer } = SENT_MESSAGES.steps
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await told(engine, queue.command)
  expect(engine.submitted).toEqual([])
  expect(aboutMessages(engine.posted)).toEqual(queue.reported)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted.length).toBe(1)
  expect(engine.submitted[0]).toMatchObject(byChat(steer.submitted.text))
  expect(aboutMessages(engine.posted)).toEqual([...queue.reported, ...steer.reported])
})

test('a queued message the chat sends again to the steer lane goes into the running answer, and leaves the queue', async ($, on) => {
  const { queue, steer } = SENT_MESSAGES.steps
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await told(engine, queue.command)
  await told(engine, steer.command)
  expect(engine.submitted.length).toBe(1)
  expect(engine.submitted[0]).toMatchObject(byChat(steer.submitted.text))
  expect(aboutMessages(engine.posted)).toEqual([...queue.reported, ...steer.reported])
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted.length).toBe(1)
})

test('a message the chat sends to the steer lane while the session works goes into the running answer at once; while it is idle, as a turn of its own', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'steer' })}`)
  expect(engine.submitted.length).toBe(1)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'steer' })}`)
  expect(engine.submitted.length).toBe(2)
  expect(engine.submitted[0]).toMatchObject(byChat(waiting.text))
  expect(engine.submitted[1]).toMatchObject(byChat(sent.text))
  expect(aboutMessages(engine.posted)).toEqual([{ type: 'sent', id: waiting.id }, { type: 'sent', id: sent.id }])
})

test("a stop from the chat ends the conversation's running answer, not a sub-agent's turn", async ($, on) => {
  const { stop } = SENT_MESSAGES.steps
  const engine = await chatting($, on)
  await told(engine, stop.command)
  expect(engine.aborted).toEqual([])
  await $.turn.start({ text: 'Und für Minuten?', turnId: LIVE_ANSWER.turn })
  await $.turn.start({ text: 'Ein Sub-Agent.', turnId: 'turn-agent', agentId: 'agent-1' })
  await told(engine, stop.command)
  expect(engine.aborted).toEqual([stop.aborted])
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: LIVE_ANSWER.turn, reason: 'aborted' } as never)
  await told(engine, stop.command)
  expect(engine.aborted).toEqual([stop.aborted])
})

test('a message the session refuses is reported unsent with its reason, and the next held one goes on', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const engine = await chatting($, on, { status: { now: 'busy' }, entered: (text) => (text === waiting.text ? { drop: 'a hook refused it' } : { text }) })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'queue' })}`)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([waiting.text, sent.text])
  expect(aboutMessages(engine.posted)).toEqual([
    { type: 'queued', id: waiting.id },
    { type: 'queued', id: sent.id },
    { type: 'unsent', id: waiting.id, reason: 'a hook refused it' },
    { type: 'sent', id: sent.id },
  ])
})

test('messages the mod holds when the conversation changes go to no conversation: the new helper process hears of them as returned in its hello, once', async ($, on) => {
  const OTHER = 'http://127.0.0.1:43124#fedcba9876543210fedcba9876543210'
  const { waiting } = SENT_MESSAGES
  let spawns = 0
  const feed = new Feed()
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, {
    child: {
      get stdout() {
        return serving(++spawns === 1 ? SAVED_CONVERSATION.address : OTHER).stdout
      },
      feed,
    },
    time: { now: 0 },
    status: { now: 'busy' },
  })
  await $.session.start(start)
  await engine.settle()
  feed.write(`campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}\n`)
  await engine.settle()
  await $.session.end({ reason: 'clear', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.session.state({ status: 'idle' })
  await $.classic.SessionStart({ source: 'clear', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await engine.settle()
  const toNew = engine.posted.filter((p) => p.url === 'http://127.0.0.1:43124/live')
  expect(toNew[0]?.events[0]).toEqual({ type: 'hello', state: 'idle', returned: [waiting] })
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted).toEqual([])
  await $.session.end({ reason: 'other', sessionId: NEXT_SESSION, resume: {} } as never)
  await $.session.start(start)
  await engine.settle()
  const hellos = engine.posted.flatMap((p) => p.events).filter((e) => e.type === 'hello')
  expect(hellos.at(-1)).toEqual({ type: 'hello', state: 'idle' })
})

test('a restart of the session inside the process keeps its conversation, and the messages the mod holds stay queued', async ($, on) => {
  const { waiting } = SENT_MESSAGES
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  await $.session.end({ reason: 'other', sessionId: '0b6c1f2e', resume: {} } as never)
  await $.session.start(start)
  await engine.settle()
  const hellos = engine.posted.flatMap((p) => p.events).filter((e) => e.type === 'hello')
  expect(hellos.at(-1)).toEqual({ type: 'hello', state: 'busy', queued: [waiting] })
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([waiting.text])
})

test('a branch of the conversation takes the messages the mod holds out of its queue too', async ($, on) => {
  const { waiting } = SENT_MESSAGES
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  await $.classic.SessionStart({ source: 'fork', session_id: NEXT_SESSION, transcript_path: NEXT_TRANSCRIPT })
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted).toEqual([])
  const hellos = engine.posted.flatMap((p) => p.events).filter((e) => e.type === 'hello')
  expect(hellos.at(-1)).toEqual({ type: 'hello', state: 'idle', returned: [waiting] })
})

test('a queued message the chat takes back or discards leaves the queue, which the mod reports, and never goes to the session', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const { takeBack } = SENT_MESSAGES.steps
  const engine = await chatting($, on, { status: { now: 'busy' } })
  for (const message of [waiting, sent]) await told(engine, `campfire-helper: send ${JSON.stringify({ ...message, lane: 'queue' })}`)
  await told(engine, takeBack.command)
  await told(engine, `campfire-helper: discard ${JSON.stringify({ id: sent.id })}`)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted).toEqual([])
  expect(aboutMessages(engine.posted)).toEqual([{ type: 'queued', id: waiting.id }, { type: 'queued', id: sent.id }, ...takeBack.reported, { type: 'taken-out', id: sent.id }])
})

test('a take-back of a queued message the session took before the mod read it is reported as gone: the message goes to the session once and to no queue again', async ($, on) => {
  const { queue, steer, takeBack } = SENT_MESSAGES.steps
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await told(engine, queue.command)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  await told(engine, takeBack.command)
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([steer.submitted.text])
  expect(aboutMessages(engine.posted)).toEqual([...queue.reported, ...steer.reported, ...takeBack.went])
})

test('a take-back of a message the mod holds nowhere and never took is reported taken out: it goes to no session', async ($, on) => {
  const { takeBack } = SENT_MESSAGES.steps
  const engine = await chatting($, on)
  await told(engine, takeBack.command)
  expect(engine.submitted).toEqual([])
  expect(aboutMessages(engine.posted)).toEqual(takeBack.reported)
})

test('what a failed report said of a take-back the session had taken comes again after the next hello', async ($, on) => {
  const { queue, takeBack } = SENT_MESSAGES.steps
  let down = false
  const engine = await chatting($, on, { time: undefined, status: { now: 'busy' }, fetched: () => (down ? DOWN : UP) })
  await told(engine, queue.command)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  down = true
  await told(engine, takeBack.command)
  down = false
  await engine.clock!.advance(5000)
  expect(engine.posted.at(-1)?.events).toEqual([{ type: 'hello', state: 'idle', held: [] }, ...takeBack.went])
})

test('what a failed report said of a take-out comes again after the next hello', async ($, on) => {
  const { queue, takeBack } = SENT_MESSAGES.steps
  let down = false
  const engine = await chatting($, on, { time: undefined, status: { now: 'busy' }, fetched: () => (down ? DOWN : UP) })
  await told(engine, queue.command)
  down = true
  await told(engine, takeBack.command)
  down = false
  await engine.clock!.advance(5000)
  expect(engine.posted.at(-1)?.events).toEqual([{ type: 'hello', state: 'busy', held: [] }, ...takeBack.reported])
})

test('a message the mod has taken goes to the session once, however often the chat sends it; one the session refused may go again', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  let tries = 0
  const engine = await chatting($, on, { entered: (text) => (text === waiting.text && ++tries === 1 ? { drop: 'a hook refused it' } : { text }) })
  for (const lane of ['steer', 'queue', 'steer']) await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane })}`)
  for (const lane of ['steer', 'steer']) await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane })}`)
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([sent.text, waiting.text, waiting.text])
})

test('a stop from the chat while the session waits on the person, as on a permission prompt, ends the running answer', async ($, on) => {
  const { stop } = SENT_MESSAGES.steps
  const engine = await chatting($, on, { status: { now: 'busy' } })
  await $.turn.start({ text: 'Und für Minuten?', turnId: LIVE_ANSWER.turn })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  await told(engine, stop.command)
  expect(engine.aborted).toEqual([stop.aborted])
})

test('after a stop the messages the mod holds go to the session next, each as a turn of its own', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const { stop } = SENT_MESSAGES.steps
  const status = { now: 'busy' }
  // The session's info says busy once a message's turn started.
  const engine = await chatting($, on, { status, entered: (text) => ((status.now = 'busy'), { text }) })
  await $.turn.start({ text: 'Und für Minuten?', turnId: LIVE_ANSWER.turn })
  for (const message of [waiting, sent]) await told(engine, `campfire-helper: send ${JSON.stringify({ ...message, lane: 'queue' })}`)
  await told(engine, stop.command)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: LIVE_ANSWER.turn, reason: 'aborted' } as never)
  await $.session.state({ status: 'idle' })
  await engine.settle()
  const texts = (): unknown[] => engine.submitted.map((e) => (e as { text: string }).text)
  expect(texts()).toEqual([waiting.text])
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(texts()).toEqual([waiting.text, sent.text])
})

test('a message goes to the session to wait until it is idle, or, steered, into the running answer', () => {
  const { steps, waiting, sent } = SENT_MESSAGES
  expect(submitArgs(sent, true)).toEqual(steps.send.submitted)
  expect(submitArgs(waiting, false)).toEqual(steps.steer.submitted)
})

test("a message the chat sends after one went to the idle session waits in the mod until the session says it is idle again", async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const status = { now: 'idle' }
  // The session's info says busy once the message's turn started, before its session.state comes.
  const engine = await chatting($, on, { status, entered: (text) => ((status.now = 'busy'), { text }) })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'queue' })}`)
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  const texts = (): unknown[] => engine.submitted.map((e) => (e as { text: string }).text)
  expect(texts()).toEqual([sent.text])
  expect(aboutMessages(engine.posted)).toEqual([{ type: 'sent', id: sent.id }, { type: 'queued', id: waiting.id }])
  await $.session.state({ status: 'busy' })
  await engine.settle()
  expect(texts()).toEqual([sent.text])
  await $.session.state({ status: 'idle' })
  await engine.settle()
  expect(texts()).toEqual([sent.text, waiting.text])
})

test('a message the chat sends after one went to the idle session goes to the session at once when the session says it is idle while the mod reads its state', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const status = { now: 'idle' }
  let racing = false
  const engine = await chatting($, on, {
    status,
    entered: (text) => ((status.now = 'busy'), (racing = true), { text }),
    info: async () => {
      if (!racing) return
      racing = false
      await $.session.state({ status: 'idle' })
    },
  })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'queue' })}`)
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([sent.text, waiting.text])
  expect(aboutMessages(engine.posted)).toEqual([{ type: 'sent', id: sent.id }, { type: 'sent', id: waiting.id }])
})

test('a message the chat sends after one that started no turn, the session still idle, goes to the session at once', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const engine = await chatting($, on)
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'queue' })}`)
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([sent.text, waiting.text])
  expect(aboutMessages(engine.posted)).toEqual([{ type: 'sent', id: sent.id }, { type: 'sent', id: waiting.id }])
})

test('a message the chat sends after one whose whole turn ran before the session had taken it in goes to the session at once', async ($, on) => {
  const { waiting, sent } = SENT_MESSAGES
  const engine = await chatting($, on, {
    entered: async (text) => {
      if (text === sent.text) {
        await $.session.state({ status: 'busy' })
        await $.session.state({ status: 'idle' })
      }
      return { text }
    },
  })
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'queue' })}`)
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...waiting, lane: 'queue' })}`)
  expect(engine.submitted.map((e) => (e as { text: string }).text)).toEqual([sent.text, waiting.text])
})

test('a stop from the chat that stops nothing is reported with its reason: where no answer of the conversation runs, and where the session refuses it', async ($, on) => {
  const { stop } = SENT_MESSAGES.steps
  const engine = await chatting($, on, { abort: () => ({ deny: 'the turn is not running' }) })
  await told(engine, stop.command)
  await $.turn.start({ text: 'Und für Minuten?', turnId: LIVE_ANSWER.turn })
  await told(engine, stop.command)
  const unstopped = reported(engine.posted).filter((e) => e.type === 'unstopped')
  expect(unstopped.length).toBe(2)
  expect(unstopped[0]).toEqual({ type: 'unstopped', reason: 'campfire-claude kennt die laufende Antwort nicht' })
  expect(String(unstopped[1]?.reason).endsWith('the turn is not running')).toBe(true)
})

test('what a report that failed said of the chat\'s messages comes again after the next hello', async ($, on) => {
  const { sent } = SENT_MESSAGES
  let down = false
  const engine = await chatting($, on, { time: undefined, fetched: () => (down ? DOWN : UP), entered: () => ({ drop: 'a hook refused it' }) })
  down = true
  await told(engine, `campfire-helper: send ${JSON.stringify({ ...sent, lane: 'queue' })}`)
  down = false
  await engine.clock!.advance(5000)
  expect(engine.posted.at(-1)?.events).toEqual([{ type: 'hello', state: 'idle', held: [] }, { type: 'unsent', id: sent.id, reason: 'a hook refused it' }])
})


// The approvals of APPROVALS through the mod: Claude Code raising each request, the helper process answering the mod's ask.
type Sequence = (typeof APPROVALS)['command' | 'folder' | 'edit' | 'replace' | 'plain' | 'other']
const withoutId = (body: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'id'))
async function requested($: Kit, engine: Engine, request: Sequence['request']): Promise<{ result: Promise<unknown>; ask: Ask | undefined }> {
  const before = engine.asks.length
  const result = $.classic.PermissionRequest(request as never)
  await engine.settle()
  return { result, ask: engine.asks[before] }
}
const answered = async (engine: Engine, ask: Ask | undefined, said: unknown): Promise<void> => {
  ask!.answer(said)
  await engine.settle()
}
const answers = (posted: Posted[]): Record<string, unknown>[] => reported(posted).filter((e) => e.type === 'answered')

test("a request of the conversation is held for the chat with its tool, command, description and suggested rule, and each of the chat's three answers reaches the session with its meaning: allow, allow with the rule, refuse and stop the answer", async ($, on) => {
  const { command } = APPROVALS
  const engine = await chatting($, on, { status: { now: 'waiting' } })
  for (const choice of ['once', 'always', 'reject'] as const) {
    const { result, ask } = await requested($, engine, command.request)
    expect(ask?.url).toBe(`${SAVED_CONVERSATION.address.split('#')[0]}/ask`)
    expect(withoutId(ask!.body)).toEqual(withoutId(command.asked))
    await answered(engine, ask, { choice })
    expect(await result).toEqual({ decision: command.decisions[choice] })
  }
})

test("the second answer applies the suggestion's rules and folders and leaves out its change of mode, which it applies only where the suggestion holds nothing else; its label names what it applies, and a request without a suggestion offers none", async ($, on) => {
  const { edit, folder, plain } = APPROVALS
  const engine = await chatting($, on, { status: { now: 'waiting' } })
  for (const sequence of [edit, folder] as const) {
    const { result, ask } = await requested($, engine, sequence.request)
    expect(ask!.body.rule).toBe(sequence.asked.rule)
    await answered(engine, ask, { choice: 'always' })
    expect(await result).toEqual({ decision: sequence.decisions.always })
  }
  const { result, ask } = await requested($, engine, plain.request)
  expect(withoutId(ask!.body)).toEqual(withoutId(plain.asked))
  await answered(engine, ask, { choice: 'once' })
  expect(await result).toEqual({ decision: plain.decisions.once })
})

test("a sub-agent's request names the agent by the description of the Agent call that started it, with its type, as the session lists it among its agents, by its type alone where the session does not list it, and is held only while a chat is on screen; refused, the agent goes on", async ($, on) => {
  const { folder } = APPROVALS
  const another = { id: 'agent-other', description: 'Andere Aufgabe', type: 'Explore', status: 'running' }
  const listed = { now: [] as unknown[] }
  const engine = await chatting($, on, { status: { now: 'busy' }, agents: () => ({ value: listed.now }) })
  for (const others of [[], [another]]) {
    listed.now = others
    const unseen = await requested($, engine, folder.request)
    expect(unseen.ask!.body.agent).toBe('general-purpose')
    await answered(engine, unseen.ask, { release: true })
    expect(await unseen.result).toEqual({})
  }
  listed.now = [another, folder.agent]
  const { result, ask } = await requested($, engine, folder.request)
  expect(withoutId(ask!.body)).toEqual(withoutId(folder.asked))
  await answered(engine, ask, { choice: 'reject' })
  expect(await result).toEqual({ decision: folder.decisions.reject })
})

test("a request of a tool whose dialog heads with a field is held with that field and every other field of its input below it, an edit's old and new text and a file's content in full; any other tool's with its whole input as JSON", async ($, on) => {
  const { edit, replace, other } = APPROVALS
  const engine = await chatting($, on, { status: { now: 'waiting' } })
  for (const sequence of [edit, replace, other] as const) {
    const { result, ask } = await requested($, engine, sequence.request)
    expect(withoutId(ask!.body)).toEqual(withoutId(sequence.asked))
    await answered(engine, ask, { choice: 'reject' })
    expect(await result).toEqual({ decision: sequence.decisions.reject })
  }
})

test('a request the mod cannot read goes to the terminal, and the debug log says why', async ($, on) => {
  const { command } = APPROVALS
  const engine = await chatting($, on, { status: { now: 'waiting' } })
  const unreadable = { ...command.request, permission_suggestions: [{ type: 'addRules', rules: null, behavior: 'allow', destination: 'session' }] }
  expect(await $.classic.PermissionRequest(unreadable as never)).toEqual({})
  expect(engine.asks).toEqual([])
  expect(engine.logged.some((l) => l.to === 'debug' && l.text.startsWith('campfire-claude: a permission request went to the terminal: '))).toBe(true)
})

test('a refusal in the terminal, which aborts the held request, lets it go to the terminal', async () => {
  const refusal = new AbortController()
  const held = hold({ id: 'a9', tool: 'Bash', command: 'rm -rf build' }, 'Bash', true, refusal.signal, () => new Promise<Asked>(() => {}))
  refusal.abort()
  expect(await held).toBe(null)
})

test('with no helper process the request passes to the terminal at once', async ($, on) => {
  const { command } = APPROVALS
  const alone = session(on, {})
  await $.session.start(start)
  expect(await $.classic.PermissionRequest(command.request as never)).toEqual({})
  expect(alone.asks).toEqual([])
})

test('while the reports to the helper process fail, a request passes to the terminal at once', async ($, on) => {
  const { command } = APPROVALS
  const engine = await chatting($, on, { fetched: () => ({ value: { status: 503, ok: false, headers: {}, text: '{}' } }) })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  await engine.settle()
  expect(await $.classic.PermissionRequest(command.request as never)).toEqual({})
  expect(engine.asks).toEqual([])
})

test("a person's own PermissionRequest hook decides before the mod holds a request; a question and a plan approval pass untouched", async ($, on) => {
  const { command } = APPROVALS
  const decided = { now: false }
  const engine = await chatting($, on, { status: { now: 'waiting' }, permission: () => (decided.now ? { decision: { behavior: 'allow' } } : {}) })
  for (const tool_name of ['AskUserQuestion', 'ExitPlanMode']) {
    expect(await $.classic.PermissionRequest({ tool_name, tool_input: {} } as never)).toEqual({})
  }
  decided.now = true
  expect(await $.classic.PermissionRequest(command.request as never)).toEqual({ decision: { behavior: 'allow' } })
  expect(engine.asks).toEqual([])
})

test("an answer given in the terminal clears the request: when the session stops waiting on its dialog, the mod lets the request go and tells the helper process it was answered; a sub-agent's request, which has no dialog there, stays held", async ($, on) => {
  const { command, folder } = APPROVALS
  const engine = await chatting($, on, { agents: () => ({ value: [folder.agent] }) })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  const { result, ask } = await requested($, engine, command.request)
  const sub = await requested($, engine, folder.request)
  await $.session.state({ status: 'busy' })
  expect(await result).toEqual({})
  await engine.settle()
  expect(answers(engine.posted)).toEqual([{ type: 'answered', id: ask!.body.id }])
  expect(sub.ask!.answered).toBe(false)
  await answered(engine, sub.ask, { choice: 'once' })
  expect(await sub.result).toEqual({ decision: folder.decisions.once })
})

test("an answer given in the terminal that the mod could not report comes again after the next hello, which names the requests the mod still holds", async ($, on) => {
  const { command, folder } = APPROVALS
  let down = false
  const engine = session(on, { HC_TERMINAL_ID: SAVED_CONVERSATION.terminal }, { child: serving(SAVED_CONVERSATION.address), fetched: () => (down ? DOWN : UP), agents: () => ({ value: [folder.agent] }) })
  await $.session.start(start)
  await engine.settle()
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  const main = await requested($, engine, command.request)
  const sub = await requested($, engine, folder.request)
  down = true
  await $.session.state({ status: 'busy' })
  await engine.settle()
  expect(await main.result).toEqual({})
  const failed = engine.posted.length
  down = false
  await engine.clock!.advance(5000)
  expect(engine.posted.slice(failed).map((p) => p.events)).toEqual([[{ type: 'hello', state: 'busy', held: [sub.ask!.body.id] }, { type: 'answered', id: main.ask!.body.id }]])
  await answered(engine, sub.ask, { choice: 'once' })
  expect(await sub.result).toEqual({ decision: folder.decisions.once })
})

test("an allow in the terminal shows when its dialog moves on to the next request: the one it showed is let go, the next stays held for the chat", async ($, on) => {
  const { command, plain } = APPROVALS
  const engine = await chatting($, on)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  const dialog = (request: Sequence['request'], id: string) =>
    $.ui.render({ component: 'Ask', surface: 'terminal', requestId: id, props: { tool: request.tool_name, input: request.tool_input, tool_use_id: id } } as never)
  await dialog(command.request, 'toolu_1')
  const first = await requested($, engine, command.request)
  const second = await requested($, engine, plain.request)
  await dialog(command.request, 'toolu_1')
  await engine.settle()
  expect(answers(engine.posted)).toEqual([])
  await dialog(plain.request, 'toolu_2')
  expect(await first.result).toEqual({})
  await engine.settle()
  expect(answers(engine.posted)).toEqual([{ type: 'answered', id: first.ask!.body.id }])
  await answered(engine, second.ask, { choice: 'once' })
  expect(await second.result).toEqual({ decision: plain.decisions.once })
})

test("an allow in the terminal shows when its dialog moves on to the next request, also where the dialog drew the request before the mod held it", async ($, on) => {
  const { command, plain } = APPROVALS
  const engine = await chatting($, on)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  const dialog = (request: Sequence['request'], id: string) =>
    $.ui.render({ component: 'Ask', surface: 'terminal', requestId: id, props: { tool: request.tool_name, input: request.tool_input, tool_use_id: id } } as never)
  await dialog(command.request, 'toolu_1')
  const first = await requested($, engine, command.request)
  const second = await requested($, engine, plain.request)
  await dialog(plain.request, 'toolu_2')
  expect(await first.result).toEqual({})
  await engine.settle()
  expect(answers(engine.posted)).toEqual([{ type: 'answered', id: first.ask!.body.id }])
  await answered(engine, second.ask, { choice: 'once' })
  expect(await second.result).toEqual({ decision: plain.decisions.once })
})

test('a request the helper process asks again for after its wait is asked again with the same id; one the helper process does not hold goes to the terminal', async ($, on) => {
  const { command } = APPROVALS
  const engine = await chatting($, on, { status: { now: 'waiting' } })
  const { result, ask } = await requested($, engine, command.request)
  await answered(engine, ask, { wait: true })
  const again = engine.asks[1]
  expect(again?.body).toEqual(ask!.body)
  await answered(engine, again, { choice: 'once' })
  expect(await result).toEqual({ decision: command.decisions.once })
  const refused = await requested($, engine, command.request)
  refused.ask!.answer({ error: 'no approval' }, 400)
  expect(await refused.result).toEqual({})
})
