import type { EngineInterface, PermissionRequestDecision, ProcessSpawnResult, PromptSubmitArgs, Register, Timer, TurnStepChunk } from 'claude-code'

const helpers = new Set<() => void>()
let servedTerminal: string | null = null
let servedTranscript: string | null = null

// What the session does, reported to the helper process that serves it, in
// order, one report at a time, each numbered: what comes while one is under
// way goes in the next, a block's consecutive pieces joined. After a report
// that failed, the next starts with the session's state anew, the messages
// and approvals the mod holds, and what the failed one said of the chat's
// messages and approvals.
type ChatMessage = { id: string; text: string }
type Lane = 'steer' | 'queue'
type Report = { type: string; turn?: string; step?: number; index?: number; text?: string; at?: number; state?: string; id?: string; reason?: string; queued?: ChatMessage[]; returned?: ChatMessage[]; held?: string[] }
const KEPT_EVENTS = new Set(['queued', 'sent', 'unsent', 'taken-out', 'went', 'answered'])
type Helper = { url: string; token: string }
const SERVING = /^campfire-helper: serving (http:\/\/127\.0\.0\.1:\d{1,5})#([0-9a-f]{32})$/
const COMMAND = /^campfire-helper: (send|stop|take-back|discard) (\{.*\})$/
const LANES = new Set(['steer', 'queue'])
const TOKEN_HEADER = 'x-campfire-token'
const RETRY_MS = 5000
const NO_TURN = 'campfire-claude kennt die laufende Antwort nicht'
const CHAT_MOD = 'campfire'
const CHAT_LABEL = 'campfire.chat'
// `other` ends a restart inside the process (as on /tui), and a SIGINT, SIGTERM or SIGHUP: the chat then follows a terminal pane that goes, else shows its terminal once the helper process is gone.
const KEEPS_CHAT = new Set(['clear', 'resume', 'other'])
const CHANGES_CONVERSATION = new Set(['clear', 'resume'])
let reportTo: Helper | null = null
let pending: Report[] = []
let sending = false
let sent = 0
let failing = false
let resync = false
let unreported: Report[] = []
let retry: Timer | null = null
let lastAt = 0
// The chat's messages wait here, not in the session's own queue, so that one can still go into the running answer.
let queued: ChatMessage[] = []
// Taken out of the queue when the terminal's conversation changed, until a helper process has heard of them.
let returned: ChatMessage[] = []
const taken = new Set<string>()
let conversation: string | null = null
let submitting = false
let status = 'idle'
let states = 0
let mainTurn: string | null = null

type Choice = 'once' | 'always' | 'reject'
type Field = { name: string; text: string }
type Shown = { command: string; description?: string; fields?: Field[] }
type Approval = Shown & { id: string; tool: string; rule?: string; agent?: string; onScreenOnly?: true }
type Held = { key: string; main: boolean; release: () => void }
export type Asked = { choice?: string; wait?: boolean }
type Updates = NonNullable<Extract<PermissionRequestDecision, { behavior: 'allow' }>['updatedPermissions']>
type Update = Updates[number]
const CHOICES = new Set<string>(['once', 'always', 'reject'])
// Questions and plan approvals raise this request too; the chat does not answer them.
const PASSED_ON = new Set(['AskUserQuestion', 'ExitPlanMode'])
const ASK_TIMEOUT_MS = 600_000
const held = new Map<string, Held>()
let approvalsAsked = 0
// The terminal shows one dialog at a time: the held request it shows, and the one it drew last.
let shownAsk: string | null = null
let lastAsk: string | null = null
let waiting = false

const sameBlock = (a: Report | undefined, b: Report): boolean =>
  a?.type === b.type && a.turn === b.turn && a.step === b.step && a.index === b.index

function report($: EngineInterface, event: Report): void {
  if (!reportTo) return
  const last = pending.at(-1)
  if (event.text !== undefined && sameBlock(last, event)) last!.text += event.text
  else pending.push(event)
  send($)
}

function send($: EngineInterface, again = false): void {
  if (sending || !reportTo || !(pending.length || (again && resync))) return
  sending = true
  void deliver($, reportTo)
    .finally(() => {
      sending = false
    })
    .then(() => send($))
}

const listed = (messages: ChatMessage[]): ChatMessage[] => messages.map(({ id, text }) => ({ id, text }))
const helloOf = (state: string): Report => ({
  type: 'hello',
  state,
  ...(mainTurn ? { turn: mainTurn } : {}),
  ...(queued.length ? { queued: listed(queued) } : {}),
  ...(returned.length ? { returned: listed(returned) } : {}),
})

async function deliver($: EngineInterface, to: Helper): Promise<void> {
  // No request is held anew while reports fail, so the ids the hello names are all the helper process may keep.
  const hello: Report[] = resync ? [{ ...helloOf(await stateOf($)), held: [...held.keys()] }, ...unreported] : []
  if (to !== reportTo) return
  const events = [...hello, ...pending]
  pending = []
  if (resync) unreported = []
  resync = false
  let failure: string | null = null
  try {
    const answer = await $.http.fetch(`${to.url}/live`, { method: 'POST', headers: { [TOKEN_HEADER]: to.token }, body: JSON.stringify({ seq: ++sent, events }) })
    if (!answer.ok) failure = `HTTP ${answer.status}`
  } catch (e) {
    failure = messageOf(e)
  }
  if (to !== reportTo) return
  if (failure !== null) unreported = events.filter((e) => KEPT_EVENTS.has(e.type))
  else heard(events)
  reported($, failure)
}

function heard(events: Report[]): void {
  const told = new Set(events.flatMap((e) => e.returned ?? []).map((m) => m.id))
  if (told.size) returned = returned.filter((m) => !told.has(m.id))
}

function reported($: EngineInterface, failure: string | null): void {
  stopRetrying()
  if (failure === null) {
    failing = false
    return
  }
  $.ui.log(`campfire-claude: report to the helper process failed: ${failure}`, { to: 'debug' })
  if (!failing) $.ui.log(`campfire-claude: Der Chat bekommt keine Live-Updates (${failure}); er zeigt den gespeicherten Stand.`)
  failing = true
  resync = true
  try {
    retry = $.clock.after(RETRY_MS, () => {
      retry = null
      send($, true)
    })
  } catch (e) {
    $.ui.log(`campfire-claude: the timer for the next hello did not start: ${messageOf(e)}`, { to: 'debug' })
  }
}

function stopRetrying(): void {
  retry?.cancel()
  retry = null
}

async function stateOf($: EngineInterface): Promise<string> {
  try {
    return (await $.session.info()).state?.status ?? 'idle'
  } catch {
    return 'idle'
  }
}

async function now($: EngineInterface): Promise<number> {
  try {
    lastAt = await $.clock.now()
  } catch (e) {
    $.ui.log(`campfire-claude: the session's clock failed: ${messageOf(e)}`, { to: 'debug' })
  }
  return lastAt
}

async function connect($: EngineInterface, helper: Helper): Promise<void> {
  reportTo = helper
  pending = []
  sent = 0
  failing = false
  resync = false
  unreported = []
  status = await stateOf($)
  report($, helloOf(status))
}

function commanded($: EngineInterface, verb: string, json: string): void {
  let asked: { id?: unknown; text?: unknown; lane?: unknown }
  try {
    asked = JSON.parse(json) as typeof asked
  } catch {
    $.ui.log(`campfire-claude: the helper process asked for ${verb} with no JSON: ${json}`, { to: 'debug' })
    return
  }
  if (verb === 'stop') return void stop($)
  if (typeof asked.id !== 'string') return
  if (verb === 'take-back' || verb === 'discard') leave($, asked.id)
  else if (typeof asked.text === 'string' && LANES.has(asked.lane as string)) take($, { id: asked.id, text: asked.text }, asked.lane as Lane)
}

const idle = (): boolean => status === 'idle' && !submitting

// A message goes to the session once; a queued one sent to the steer lane leaves the queue, and a failed one may come again.
function take($: EngineInterface, message: ChatMessage, lane: Lane): void {
  const held = lane === 'steer' ? takeOut(message.id) : null
  if (!held && taken.has(message.id)) return
  taken.add(message.id)
  if (lane === 'steer') return void submit($, held ?? message, idle())
  if (idle() && !queued.length) return void submit($, message, true)
  queued.push(message)
  report($, { type: 'queued', id: message.id })
}

function takeOut(id: string): ChatMessage | null {
  const at = queued.findIndex((m) => m.id === id)
  return at < 0 ? null : queued.splice(at, 1)[0]!
}

// A message the mod holds nowhere goes to no session either; one it has taken went.
function leave($: EngineInterface, id: string): void {
  const out = takeOut(id) !== null || !taken.has(id)
  report($, { type: out ? 'taken-out' : 'went', id })
}

function returnQueued(): void {
  returned = [...returned, ...queued]
  queued = []
}

function drain($: EngineInterface): void {
  if (idle() && queued.length) void submit($, queued.shift()!, true)
}

export const submitArgs = (message: ChatMessage, wait: boolean): PromptSubmitArgs => ({ text: message.text, asUser: true, ...(wait ? {} : { wait: false }) })

async function submit($: EngineInterface, message: ChatMessage, wait: boolean): Promise<void> {
  if (wait) submitting = true
  const seen = states
  let refused: string | null = null
  try {
    const entered = await $.prompt.submit(submitArgs(message, wait))
    if (entered.drop !== undefined) refused = entered.drop
    // A message may start no turn (a command of the session's own), so no session.state need follow it.
    else if (wait && states === seen) {
      const after = await stateOf($)
      if (states === seen) status = after
    }
  } catch (e) {
    refused = messageOf(e)
  } finally {
    if (wait) submitting = false
  }
  if (refused === null) {
    report($, { type: 'sent', id: message.id })
  } else {
    taken.delete(message.id)
    $.ui.log(`campfire-claude: a message from the chat did not reach the session: ${refused}`, { to: 'debug' })
    report($, { type: 'unsent', id: message.id, reason: refused })
  }
  drain($)
}

async function stop($: EngineInterface): Promise<void> {
  if (!mainTurn) return report($, { type: 'unstopped', reason: NO_TURN })
  try {
    await $.turn.abort({ turnId: mainTurn })
  } catch (e) {
    $.ui.log(`campfire-claude: the answer did not stop: ${messageOf(e)}`, { to: 'debug' })
    report($, { type: 'unstopped', reason: messageOf(e) })
  }
}

function reportChunk($: EngineInterface, turn: string, step: number, chunk: TurnStepChunk, at: number): void {
  if (chunk.kind === 'text' || chunk.kind === 'thinking') report($, { type: chunk.kind, turn, step, index: chunk.index, text: chunk.text, at })
  else if (chunk.kind === 'tool') report($, { type: 'tool', turn, step, index: chunk.index, at })
  else if (chunk.kind === 'stop') report($, { type: 'stop', turn, step, at })
}

const lastLine = (text: string): string => text.trim().split('\n').at(-1)?.trim() ?? ''
function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  try {
    return JSON.stringify(e) ?? typeof e
  } catch {
    return typeof e
  }
}
const failedToStart = (step: string, e: unknown): string => `campfire-claude: Der Helper-Prozess startete nicht (${step}): ${messageOf(e)}`

function stopHelpers(): void {
  servedTranscript = null
  reportTo = null
  stopRetrying()
  for (const stop of helpers) stop()
}

async function transcriptOf($: EngineInterface, given?: string): Promise<string | null> {
  try {
    const path = given || (await $.session.info()).transcriptPath
    if (!path) throw new Error('die Sitzung führt keine Transkriptdatei')
    return path
  } catch (e) {
    $.ui.log(failedToStart('Sitzung lesen', e))
    return null
  }
}

async function chatPaneOf($: EngineInterface, terminal: string): Promise<string | null> {
  const got = await $.process.run(['hc', 'get', terminal, '--json'])
  if (got.exitCode !== 0) throw new Error(lastLine(got.stderr || got.stdout) || `hc get: exit ${got.exitCode}`)
  const pane: unknown = JSON.parse(got.stdout)?.labels?.[CHAT_LABEL]
  return typeof pane === 'string' && pane ? pane : null
}

type Listing = { spaces?: { tabs?: { terminals?: { terminal?: string; pane?: string }[] }[] }[] }
function paneOf(listing: Listing, terminal: string): string | null {
  for (const space of listing.spaces ?? []) {
    for (const tab of space.tabs ?? []) {
      const found = tab.terminals?.find((t) => t.terminal === terminal)
      if (found?.pane) return found.pane
    }
  }
  return null
}

function herdrSaid(output: string): string {
  try {
    const error: unknown = JSON.parse(output)?.error
    if (typeof error === 'string') return error
  } catch {
    // Not herdr's answer.
  }
  return lastLine(output)
}

// The label says the terminal's chat is open, so a session started again in it opens no second one.
async function openChat($: EngineInterface, terminal: string): Promise<void> {
  try {
    if (await chatPaneOf($, terminal)) return
    const listed = await $.process.run(['herdr-app', 'ls'])
    if (listed.exitCode !== 0) {
      $.ui.log(`campfire-claude: herdr-app ls: ${herdrSaid(listed.stdout || listed.stderr)}`, { to: 'debug' })
      return
    }
    const pane = paneOf(JSON.parse(listed.stdout) as Listing, terminal)
    if (!pane) return
    const split = await $.process.run(['herdr-app', 'do', 'pane.split', JSON.stringify({ direction: 'right', pane, mod: CHAT_MOD, props: { terminal } })])
    if (split.exitCode !== 0) throw new Error(herdrSaid(split.stdout || split.stderr))
    const chat: unknown = JSON.parse(split.stdout)?.pane
    if (typeof chat === 'string' && chat) await $.process.run(['hc', 'label', terminal, `${CHAT_LABEL}=${chat}`])
  } catch (e) {
    $.ui.log(`campfire-claude: Der Chat öffnete sich nicht: ${messageOf(e)}`)
  }
}

async function closeChat($: EngineInterface, terminal: string): Promise<void> {
  try {
    const pane = await chatPaneOf($, terminal)
    if (!pane) return
    const closed = await $.process.run(['herdr-app', 'do', 'pane.close', JSON.stringify({ pane })])
    const said = closed.exitCode === 0 ? '' : herdrSaid(closed.stdout || closed.stderr)
    // herdr says `no pane "<id>"` of a pane it no longer has: the label names nothing then.
    if (closed.exitCode !== 0 && !said.startsWith('no pane ')) throw new Error(said || `herdr-app: exit ${closed.exitCode}`)
    await $.process.run(['hc', 'label', terminal, `${CHAT_LABEL}=`])
  } catch (e) {
    $.ui.log(`campfire-claude: the chat did not close: ${messageOf(e)}`, { to: 'debug' })
  }
}

function serve($: EngineInterface, terminal: string, transcript: string): void {
  if (transcript === servedTranscript) return
  if (conversation !== null && transcript !== conversation) returnQueued()
  conversation = transcript
  stopHelpers()
  servedTranscript = transcript
  void runHelper($, terminal, transcript)
}

// Iterates as calling next() does: leaving the loop early does not close the stream.
type Read<C, R> = AsyncIterable<C> & { returned?: R }
function reading<C, R>(stream: AsyncIterator<C, R>): Read<C, R> {
  const read: Read<C, R> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        const piece = await stream.next()
        if (piece.done) read.returned = piece.value
        return piece
      },
    }),
  }
  return read
}

async function hookEnvOf($: EngineInterface): Promise<Record<string, string> | null> {
  try {
    return { ...(await $.process.hookEnv()) }
  } catch (e) {
    $.ui.log(failedToStart('Sitzung lesen', e))
    return null
  }
}

type Child = ReturnType<EngineInterface['process']['spawn']>
type Output = { ended: ProcessSpawnResult; stderr: string }

async function follow($: EngineInterface, child: Child, serving: (helper: Helper) => void, command: (verb: string, json: string) => void): Promise<Output> {
  let stderr = ''
  let stdout = ''
  const read = reading(child)
  for await (const piece of read) {
    if (piece.stream === 'stderr') {
      stderr = (stderr + piece.text).slice(-4096)
      $.ui.log(piece.text, { to: 'debug' })
      continue
    }
    stdout += piece.text
    const lines = stdout.split('\n')
    stdout = lines.pop() ?? ''
    for (const line of lines) {
      const served = SERVING.exec(line)
      const asked = COMMAND.exec(line)
      if (served) serving({ url: served[1]!, token: served[2]! })
      else if (asked) command(asked[1]!, asked[2]!)
      else $.ui.log(line, { to: 'debug' })
    }
  }
  return { ended: read.returned!, stderr }
}

function sayEnded($: EngineInterface, { ended, stderr }: Output): void {
  if (ended.code === 0) return
  const how = ended.code === null ? `durch ${ended.signal ?? 'ein Signal'}` : `mit Exit-Code ${ended.code}`
  $.ui.log(`campfire-claude: Der Helper-Prozess endete ${how}: ${lastLine(stderr) || 'ohne Ausgabe'}`)
}

async function runHelper($: EngineInterface, terminal: string, transcript: string): Promise<void> {
  let stopped = false
  let child: Child | null = null
  const stop = (): void => {
    stopped = true
    void child?.return(undefined as never)
  }
  helpers.add(stop)
  let own: Helper | null = null
  const serving = (helper: Helper): void => {
    if (stopped) return
    own = helper
    void connect($, helper)
  }
  const command = (verb: string, json: string): void => {
    if (!stopped) commanded($, verb, json)
  }
  let output: Output
  try {
    const env = await hookEnvOf($)
    if (!env || stopped) return
    child = $.process.spawn({
      argv: ['node', `${$.plugin.root}/helper/campfire-helper.mjs`, '--terminal', terminal, '--transcript', transcript],
      env,
    })
    output = await follow($, child, serving, command)
  } catch (e) {
    if (!stopped) $.ui.log(failedToStart('node ausführen', e))
    return
  } finally {
    helpers.delete(stop)
    if (reportTo === own) {
      reportTo = null
      stopRetrying()
    }
    if (!stopped && servedTranscript === transcript) servedTranscript = null
  }
  if (!stopped) sayEnded($, output)
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort((a, b) => (a < b ? -1 : 1)).map((k) => [k, sortedKeys((value as Record<string, unknown>)[k])]))
}
// The terminal's dialog names no request: it ties to one by its tool and input alone.
const askKey = (tool: string, input: unknown): string => `${tool}\n${JSON.stringify(sortedKeys(input)) ?? ''}`

// The field Claude Code's dialog heads with, for the tools that have one.
const HEADLINES: Record<string, string> = {
  Bash: 'command',
  PowerShell: 'command',
  Read: 'file_path',
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
  WebFetch: 'url',
  WebSearch: 'query',
  Glob: 'pattern',
  Grep: 'pattern',
  LS: 'path',
}

function fieldsOf(name: string, value: unknown): Field[] {
  if (typeof value === 'string') return [{ name, text: value }]
  if (value !== null && typeof value === 'object' && Object.keys(value).length) return Object.entries(value).flatMap(([k, v]) => fieldsOf(`${name}.${k}`, v))
  if (value === undefined) return [{ name, text: 'undefined' }]
  if (typeof value === 'function' || typeof value === 'symbol') return [{ name, text: value.toString() }]
  return [{ name, text: JSON.stringify(value) }]
}

function shownOf(tool: string, input: unknown): Shown {
  const headline = HEADLINES[tool]
  const given = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!headline || typeof given?.[headline] !== 'string') return { command: JSON.stringify(input, null, 2) ?? '' }
  const { [headline]: command, description, ...rest } = given
  const others = { ...(typeof description === 'string' ? {} : { description }), ...rest }
  const fields = Object.entries(others).filter(([, v]) => v !== undefined).flatMap(([k, v]) => fieldsOf(k, v))
  return { command: command as string, ...(typeof description === 'string' && description ? { description } : {}), ...(fields.length ? { fields } : {}) }
}

function appliedOf(suggestions: readonly Update[] | undefined): Updates {
  const all = [...(suggestions ?? [])]
  const others = all.filter((s) => s.type !== 'setMode')
  return others.length ? others : all
}

const WHERE: Record<string, string> = {
  session: 'für diese Sitzung',
  cliArg: 'für diese Sitzung',
  localSettings: 'für dieses Projekt',
  projectSettings: 'für dieses Projekt, mit allen geteilt',
  userSettings: 'für alle Projekte',
}
const MODES: Record<string, string> = {
  acceptEdits: 'Dateiänderungen und übliche Dateibefehle automatisch erlauben',
  auto: 'in den Auto-Modus wechseln',
  plan: 'in den Plan-Modus wechseln',
  default: 'in den Standardmodus wechseln',
  dontAsk: 'nicht mehr fragen und nicht Erlaubtes ablehnen',
  bypassPermissions: 'alle Freigaben überspringen',
}
const RULES: Record<string, string> = { allow: 'nicht mehr fragen bei', deny: 'immer ablehnen', ask: 'immer fragen bei' }
function ruleText(r: { toolName: string; ruleContent?: string }): string {
  if (r.ruleContent === undefined) return r.toolName
  return r.toolName === 'Bash' ? r.ruleContent : `${r.toolName}(${r.ruleContent})`
}

function whatOf(update: Update): string {
  const rules = 'rules' in update ? update.rules.map(ruleText).join(', ') : ''
  const folders = 'directories' in update ? update.directories.join(', ') : ''
  if (update.type === 'addRules') return `${RULES[update.behavior] ?? update.behavior}: ${rules}`
  if (update.type === 'replaceRules') return `Regeln ersetzen durch: ${rules}`
  if (update.type === 'removeRules') return `Regeln entfernen: ${rules}`
  if (update.type === 'addDirectories') return `Zugriff auf ${folders} immer erlauben`
  if (update.type === 'removeDirectories') return `Zugriff auf ${folders} entziehen`
  return MODES[update.mode] ?? `in den Modus ${update.mode} wechseln`
}

// What the second answer applies, in the words its label shows after "Ja, und ".
const ruleOf = (applied: Updates): string =>
  applied.map((update) => `${whatOf(update)} (${WHERE[update.destination] ?? update.destination})`).join(' und ')

async function agentOf($: EngineInterface, id: string, type: string | undefined): Promise<string> {
  try {
    const agent = (await $.agent.list()).find((a) => a.id === id)
    if (agent?.description) return `${agent.description} (${agent.type})`
  } catch (e) {
    $.ui.log(`campfire-claude: the session's agents were not read: ${messageOf(e)}`, { to: 'debug' })
  }
  return type ?? 'Sub-Agent'
}

type Request = { tool_name: string; tool_input: unknown; agent_id?: string; agent_type?: string }
async function approvalOf($: EngineInterface, id: string, e: Request, applied: Updates): Promise<Approval> {
  return {
    id,
    tool: e.tool_name,
    ...shownOf(e.tool_name, e.tool_input),
    ...(applied.length ? { rule: ruleOf(applied) } : {}),
    ...(e.agent_id === undefined ? {} : { agent: await agentOf($, e.agent_id, e.agent_type), onScreenOnly: true as const }),
  }
}

function decisionOf(choice: Choice, applied: Updates, main: boolean): PermissionRequestDecision {
  if (choice === 'reject') return main ? { behavior: 'deny', interrupt: true } : { behavior: 'deny' }
  return choice === 'always' && applied.length ? { behavior: 'allow', updatedPermissions: applied } : { behavior: 'allow' }
}

async function askHelper($: EngineInterface, to: Helper, approval: Approval): Promise<Asked> {
  try {
    const answer = await $.http.fetch(`${to.url}/ask`, { method: 'POST', headers: { [TOKEN_HEADER]: to.token }, body: JSON.stringify(approval), timeoutMs: ASK_TIMEOUT_MS })
    if (answer.ok) return JSON.parse(answer.text) as Asked
    $.ui.log(`campfire-claude: the helper process did not hold an approval: HTTP ${answer.status}`, { to: 'debug' })
  } catch (e) {
    $.ui.log(`campfire-claude: the helper process did not hold an approval: ${messageOf(e)}`, { to: 'debug' })
  }
  return {}
}

// The chat's choice, or null where the request goes to the terminal: no helper process to ask (`ask` gives none), a
// sub-agent's with no chat on screen, or one answered there.
export async function hold(approval: Approval, key: string, main: boolean, signal: AbortSignal, ask: () => Promise<Asked> | null): Promise<Choice | null> {
  let release!: () => void
  const answered = new Promise<null>((resolve) => (release = () => resolve(null)))
  held.set(approval.id, { key, main, release })
  if (main && lastAsk === key && !(shownAsk && held.has(shownAsk))) shownAsk = approval.id
  signal.addEventListener('abort', release)
  try {
    for (;;) {
      const asking = signal.aborted ? null : ask()
      if (asking === null) return null
      const asked = await Promise.race([asking, answered])
      if (asked === null) return null
      if (typeof asked.choice === 'string' && CHOICES.has(asked.choice)) return asked.choice as Choice
      if (asked.wait !== true) return null
    }
  } finally {
    held.delete(approval.id)
    signal.removeEventListener('abort', release)
  }
}

function answeredInTerminal($: EngineInterface, id: string): void {
  const request = held.get(id)
  if (!request) return
  request.release()
  report($, { type: 'answered', id })
}

// The dialog the terminal draws moved on from the held request it showed: that one was allowed there.
function dialogShown($: EngineInterface, key: string): void {
  lastAsk = key
  if (shownAsk && held.get(shownAsk)?.key !== key) answeredInTerminal($, shownAsk)
  shownAsk = [...held].find(([, h]) => h.main && h.key === key)?.[0] ?? null
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const terminal = await $.env.get('HC_TERMINAL_ID')
    servedTerminal = terminal && e.isInteractive ? terminal : null
    if (servedTerminal) {
      void openChat($, servedTerminal)
      const transcript = await transcriptOf($)
      if (transcript && servedTerminal) serve($, servedTerminal, transcript)
    }
    return started
  })

  // Claude Code 2.1.336 names its source startup, resume, clear, compact or fork; all but a compaction may bring another transcript.
  on('classic.SessionStart', async ($, e, next) => {
    const started = await next(e)
    if (e.source !== 'compact' && servedTerminal) {
      const transcript = await transcriptOf($, e.transcript_path)
      if (transcript && servedTerminal) serve($, servedTerminal, transcript)
    }
    return started
  }).catch((_$, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    if (CHANGES_CONVERSATION.has(e.reason)) returnQueued()
    stopHelpers()
    if (servedTerminal && !KEEPS_CHAT.has(e.reason)) await closeChat($, servedTerminal)
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    const answered = waiting && e.status !== 'waiting'
    waiting = e.status === 'waiting'
    status = e.status
    states++
    // The session stops waiting on the terminal's dialog: what it showed of the conversation's requests is answered there.
    if (answered) for (const [id, request] of held) if (request.main) answeredInTerminal($, id)
    report($, { type: 'state', state: e.status })
    const passed = await next(e)
    drain($)
    return passed
  })

  // A sub-agent's turns (agentId) are not the conversation's.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) mainTurn = e.turnId
    if (e.agentId === undefined && reportTo) report($, { type: 'turn', turn: e.turnId, at: await now($) })
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const stream = next(e)
    if (e.agentId !== undefined || !reportTo) return yield* stream
    const read = reading(stream)
    for await (const chunk of read) {
      reportChunk($, e.turnId, e.index, chunk, await now($))
      yield chunk
    }
    return read.returned!
  })

  // A person's own PermissionRequest hooks decide first, beneath this one.
  on('classic.PermissionRequest', async ($, e, next) => {
    const beneath = await next(e)
    if (beneath.decision || PASSED_ON.has(e.tool_name) || !reportTo || failing) return beneath
    const main = e.agent_id === undefined
    const applied = appliedOf(e.permission_suggestions)
    const approval = await approvalOf($, `a${++approvalsAsked}`, e, applied)
    const choice = await hold(approval, askKey(e.tool_name, e.tool_input), main, next.signal, () => (reportTo ? askHelper($, reportTo, approval) : null))
    return choice ? { ...beneath, decision: decisionOf(choice, applied, main) } : beneath
  }).catch(($, e, next) => {
    $.ui.log(`campfire-claude: a permission request went to the terminal: ${next.error.message ?? next.error.kind}`, { to: 'debug' })
    return next(e)
  })

  on('ui.render', { component: 'Ask' }, ($, e, next) => {
    if (e.component === 'Ask') dialogShown($, askKey(e.props.tool, e.props.input))
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && mainTurn === e.turnId) mainTurn = null
    if (e.agentId === undefined && reportTo) report($, { type: 'end', turn: e.turnId, at: await now($) })
    return next(e)
  })
}
