import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Group, Prefs, Said, Steps, Tab, Thread } from '../types'
import { age, COORDINATOR, fold, foldLine, groupOf, isUnread, merge, pips, STRICT, statusLine, stepsOf } from './model'
import { enableTelemetry, flushTelemetry, note, span, startTelemetry, telemetryFile, timed } from './telemetry'

const isOn = atom({ plugin: 'threads', key: 'isOn' } as const, true)
export const threads = atom({ plugin: 'threads', key: 'threads' } as const, [] as Thread[])
// The thread open in the pane, its user and assistant text, and the steer box's text.
export const picked = atom({ plugin: 'threads', key: 'picked' } as const, null as string | null)
const transcript = atom({ plugin: 'threads', key: 'transcript' } as const, [] as Said[])
const draft = atom({ plugin: 'threads', key: 'draft' } as const, '')
const tab = atom({ plugin: 'threads', key: 'tab' } as const, 'threads' as Tab)
const showResolved = atom({ plugin: 'threads', key: 'showResolved' } as const, false)
// The settings the person changed in the Settings tab, mirrored from $.store; the rest follow /config.
const changed = atom({ plugin: 'threads', key: 'settings' } as const, {} as Partial<Prefs>)
// Whether the steer box holds the pane's focus ring, so its border can show it.
const isSteering = atom({ plugin: 'threads', key: 'isSteering' } as const, false)

// shortcut: this list is copied in gitsight and threads; keep both in step, and add any new allegedlyskilled band mod to it.
const BANDS = ['gitsight', 'threads']
// An installed plugin may be named `name@marketplace`; the part before the @ is what BANDS lists.
const bandRank = (r: { plugin: string }) => BANDS.indexOf(r.plugin.split('@')[0]!)
// Every third-party row in its order, then ours in BANDS order. Idempotent, so both mods can run it.
export function orderBands<R extends { plugin: string }>(rows: readonly R[]): R[] {
  return [...rows.filter(r => bandRank(r) < 0), ...rows.filter(r => bandRank(r) >= 0).sort((a, b) => bandRank(a) - bandRank(b))]
}

const PANE = 'threads'
// Below this many terminal columns the pane can't dock beside the transcript, so it opens full screen.
const DOCK_COLUMNS = 110
const STEER_HEAD = 'From the person, typed into the threads pane:'
const STEER = `${STEER_HEAD}\n\n`
// What the person typed into the pane, or null for any other message. Matched anywhere, since
// the thread reads a sent message inside the engine's envelope.
const typedHere = (text: string) => {
  const i = text.indexOf(STEER_HEAD)
  return i < 0 ? null : text.slice(i + STEER_HEAD.length).trim()
}
const GROUPS: Group[] = ['working', 'idle', 'resolved']
const TABS: { id: Tab; icon: string; word: string }[] = [
  { id: 'threads', icon: '≡', word: 'Threads' },
  { id: 'settings', icon: '⚙', word: 'Settings' },
]
// Each group's status mark and its color. A working thread is the one that is on, marked as
// gitsight marks what is on; warning (amber) is kept for something that needs the person.
const MARKS = { working: ['●', 'permission'], idle: ['○', 'inactive'], resolved: ['✓', 'success'] } as const
// The Settings tab's rows. `on` is the session's /threads switch; the rest are kept between sessions.
const SETTINGS: { key: 'on' | keyof Prefs; label: string; note: string }[] = [
  { key: 'on', label: 'Threads on', note: 'Off is plain Claude Code, and the rows below do nothing. Lasts for this session, as /threads on and off do' },
  { key: 'isBackground', label: 'Run agents in the background', note: 'Every agent the main chat starts runs in the background, so the chat stays free' },
  { key: 'isAutoResolve', label: 'Mark threads resolved when they report', note: 'A run that finishes and reports to the main chat moves to Resolved' },
  { key: 'isStrict', label: 'Strict: keep changes out of the main chat', note: 'The main chat may only read; anything that changes files or runs commands goes to a thread' },
  { key: 'isWorktree', label: 'A worktree for each thread', note: 'Each new thread works in a git worktree of its own, so two threads cannot collide; you merge their branches back' },
  { key: 'isTelemetry', label: 'Local telemetry', note: 'Logs which hooks ran, their timings and errors to a file in the plugin data folder on this machine. Nothing is sent anywhere' },
]
// Where the surface last seated the pane, or 'closed' once it closed.
let seat = 'none'

export async function refresh($: EngineInterface): Promise<void> {
  const live = await $.agent.list()
  const now = await $.clock.now()
  const before = await read($, threads)
  const lines: Record<string, string> = {}
  const steps: Record<string, Steps> = {}
  for (const t of merge(before, live, now)) {
    if (t.status !== 'running' && before.find(k => k.id === t.id)?.status === t.status) continue
    const rows = await $.session.messages({ agentId: t.id, last: 10 })
    if (!Array.isArray(rows)) continue
    const last = rows.findLast(m => m.role === 'assistant' && m.text)
    if (last) lines[t.id] = statusLine(last.text)
    // A TodoWrite older than these rows keeps the steps already stored.
    const s = stepsOf(rows)
    if (s) steps[t.id] = s
  }
  const id = await read($, picked)
  const isOpen = id !== null && seat !== 'closed'
  // Merges again onto what stands now, so a resolve that landed meanwhile is kept. A new line is
  // new output; the thread open in the pane has it in view, so it is seen as it comes.
  await update($, threads, cur =>
    merge(cur, live, now).map(t => {
      const line = lines[t.id]
      const lined = line !== undefined && line !== t.line ? { ...t, line, outAt: now } : t
      const out = steps[t.id] ? { ...lined, steps: steps[t.id] } : lined
      return isOpen && t.id === id ? { ...out, seenAt: now } : out
    }),
  )
  if (id === null) return
  // The ui.close hook can't write state when a render closed the pane, so the poll clears it.
  if (seat === 'closed') await update($, picked, () => null)
  else await loadTranscript($, id)
}

async function loadTranscript($: EngineInterface, id: string): Promise<void> {
  const rows = await $.session.messages({ agentId: id })
  const said = Array.isArray(rows) ? fold(rows) : []
  // The person may have moved to another thread while this read.
  if ((await read($, picked)) !== id) return
  const before = await read($, transcript)
  // Whole last entries, since a trailing fold grows its count in place.
  if (said.length === before.length && JSON.stringify(said.at(-1)) === JSON.stringify(before.at(-1))) return
  await update($, transcript, () => said)
  if (said.length > before.length) await $.ui.scroll({ in: PANE, to: 'end' }).catch(() => undefined)
}

// A resolved thread's output reached the main chat with its report, so only open ones count as new.
const isNew = (t: Thread) => groupOf(t) !== 'resolved' && isUnread(t)

// Display order: Working, Idle, Resolved, newest first in each.
function ordered(list: Thread[]): Thread[] {
  return GROUPS.flatMap(g => list.filter(t => groupOf(t) === g).sort((a, b) => b.at - a.at))
}

// The open tab; a name an older version stored (0.5.0 had a tab per group) falls back to Threads.
async function tabOf($: EngineInterface): Promise<Tab> {
  const kept = await read($, tab)
  return TABS.some(t => t.id === kept) ? kept : 'threads'
}

// Opens the pane on the Threads tab, at the first row of the group given, else at the first row.
export async function openThreads($: EngineInterface, isFull = false, group?: Group): Promise<boolean> {
  await update($, picked, () => null)
  await update($, tab, () => 'threads')
  seat = 'none'
  const { isPlaced } = await $.ui.open({
    id: PANE,
    title: 'Threads',
    focus: true,
    backgroundColor: 'transparent',
    rows: 30,
    ...(isFull ? { placement: 'full' as const } : {}),
  })
  const shown = ordered(await read($, threads))
  await focusRow($, (group && shown.find(t => groupOf(t) === group)) ?? shown[0])
  return isPlaced
}

// A resolved thread's row is only there while the Resolved group is open; otherwise its toggle takes
// the focus. With no thread at all, the tab's own button does.
async function focusRow($: EngineInterface, t: Thread | undefined): Promise<void> {
  const key = !t ? 'tab-threads' : groupOf(t) === 'resolved' && !(await read($, showResolved)) ? 'resolved' : `row:${t.id}`
  await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
}

async function focusTab($: EngineInterface, at: Tab): Promise<void> {
  if (at === 'settings') await $.ui.focus({ requestId: PANE, key: 'set:on' }).catch(() => undefined)
  else await focusRow($, ordered(await read($, threads))[0])
}

// The tab beside this one, wrapping round at either end.
export const stepTab = (at: Tab, by: 1 | -1): Tab => TABS[(TABS.findIndex(t => t.id === at) + by + TABS.length) % TABS.length]!.id

async function showTab($: EngineInterface, at: Tab): Promise<void> {
  await update($, tab, () => at)
  await focusTab($, at)
}

// Opens a thread in the pane, or with null goes back to the list. Both the thread left and the one opened count as seen.
async function pick($: EngineInterface, id: string | null): Promise<void> {
  const from = await read($, picked)
  const now = await $.clock.now()
  await update($, threads, cur => cur.map(t => (t.id === from || t.id === id ? { ...t, seenAt: now } : t)))
  await update($, picked, () => id)
  await update($, transcript, () => [])
  await update($, draft, () => '')
  // Set here too: the ui.focus hook may not hear this plugin's own focus calls.
  await update($, isSteering, () => id !== null)
  if (id === null) {
    await focusRow($, (await read($, threads)).find(t => t.id === from))
    return
  }
  await $.ui.focus({ requestId: PANE, key: 'steer' }).catch(() => undefined)
  await loadTranscript($, id)
}

async function steer($: EngineInterface, text: string): Promise<void> {
  const id = await read($, picked)
  if (id === null || !text.trim()) return
  const r = await $.session.send({ to: { agentId: id }, text: STEER + text })
  // Kept in the box when it didn't go, so nothing typed is lost.
  if (!r.isDelivered) {
    note('steer.undelivered', { reason: r.reason })
    return void $.ui.toast(`Not sent: ${r.reason}`)
  }
  // The session.send hook below may not hear this plugin's own send, so a resolved thread reopens here too.
  await resolve($, id, false)
  await update($, draft, () => '')
  await refresh($)
}

export async function resolve($: EngineInterface, id: string, isResolved: boolean): Promise<void> {
  await update($, threads, cur => cur.map(t => (t.id === id ? { ...t, isResolved } : t)))
}

const ARGS = [
  { text: 'on', description: 'route work to threads' },
  { text: 'off', description: 'plain Claude Code' },
]

// What the main chat still needs under strict, whatever these tools say about being read-only:
// routing, stopping a thread, loading a deferred tool, asking the person, its task list, plan mode.
const ROUTING = ['Agent', 'SendMessage', 'TaskStop', 'ToolSearch', 'AskUserQuestion', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'Skill', 'EnterPlanMode', 'ExitPlanMode']
const DENY = 'threads: strict mode keeps changes out of the main chat. Start a thread with the Agent tool, or send this to the thread already on it with SendMessage. If the person wants the main chat to make the change itself, tell them /threads off allows that.'
// Only the main-loop model's own call: the engine raises it; another plugin's call or query names that plugin.
// A tool that can't say it is read-only counts as one that changes something.
const isMainChange = (e: { agentId?: string; tool: string; isReadOnly?: true }, next: { origin?: { plugin?: string } }) =>
  e.agentId === undefined &&
  !e.isReadOnly &&
  !ROUTING.includes(e.tool) &&
  (typeof next.origin?.plugin !== 'string' || next.origin.plugin === 'engine')

// What /config sets, filled in by register; a setting changed in the Settings tab overrides it.
let base: Prefs = { isBackground: true, isAutoResolve: true, isStrict: false, isWorktree: false, isTelemetry: false }

async function prefsOf($: EngineInterface): Promise<Prefs> {
  return { ...base, ...(await read($, changed)) }
}

// Only a setting that differs from /config's is kept, so /config still decides the rest.
async function setSetting($: EngineInterface, key: keyof Prefs, value: boolean): Promise<void> {
  const next = { ...(await read($, changed)) }
  if (value === base[key]) delete next[key]
  else next[key] = value
  await update($, changed, () => next)
  await $.store.set('settings', next).catch(() => $.ui.toast('Changed for this session only: the setting could not be saved'))
  note('setting', { key, value })
  if (key === 'isTelemetry') await enableTelemetry($, value)
}

// The 2 s poll, timed as `tick`, so a failing one shows in the telemetry.
async function tick($: EngineInterface): Promise<void> {
  const t = performance.now()
  await refresh($).then(
    () => timed('tick', performance.now() - t),
    err => timed('tick', performance.now() - t, err),
  )
}

export const register: Register = (on, options) => {
  base = { ...base, isStrict: options?.strict === true, isWorktree: options?.worktree === true }

  on('session.start', ($, e, next) =>
    span('session.start', async () => {
      await $.command.register({
        name: 'threads',
        description: 'Show the background threads; /threads on or off routes work to them',
        argumentHint: '[on|off]',
      })
      const saved = await $.store.get('settings').catch(() => undefined)
      await update($, changed, () => (saved && typeof saved === 'object' ? (saved as Partial<Prefs>) : {}))
      await startTelemetry($, (await prefsOf($)).isTelemetry)
      $.clock.every(2000, () => void tick($))
      return next(e)
    }),
  )

  on('session.end', ($, e, next) =>
    span('session.end', async () => {
      await flushTelemetry($)
      return next(e)
    }),
  )

  // The typeahead hears a token only once one is typed, so `/threads ` alone gets the hint above.
  on('prompt.autocomplete', ($, e, next) =>
    span('prompt.autocomplete', async () => {
      if (!/^\s*\/threads\s+$/.test(e.text.slice(0, e.start))) return next(e)
      const r = await next(e)
      return { suggestions: [...r.suggestions, ...ARGS.filter(a => a.text.startsWith(e.token) && a.text !== e.token)] }
    }),
  )

  // Every agent the main chat starts runs in the background, so the chat stays free. Teammates,
  // workflow agents, forks and resumes take no `background` rewrite.
  on('agent.spawn', ($, e, next) =>
    span('agent.spawn', async () => {
      const isOurs = e.parentAgentId === undefined && !e.isTeammate && !e.workflow && !e.fork && !e.resume
      if (!isOurs || e.background || !(await read($, isOn)) || !(await prefsOf($)).isBackground) return next(e)
      return next({ ...e, background: true })
    }),
  ).catch(($, e, next) => next(e))

  // Each agent the main chat starts gets a git worktree of its own, when that setting is on. Forks keep the parent's folder.
  on('tool.call', { tool: 'Agent' }, ($, e, next) =>
    span('tool.call Agent', async () => {
      if (e.tool !== 'Agent' || e.agentId !== undefined || e.isolation || e.subagent_type === 'fork') return next(e)
      if (typeof next.origin?.plugin === 'string' && next.origin.plugin !== 'engine') return next(e)
      if (!(await read($, isOn)) || !(await prefsOf($)).isWorktree) return next(e)
      return next({ ...e, isolation: 'worktree' })
    }),
  ).catch(($, e, next) => next(e))

  // A run that finished and reported to the main chat is done; a failed or stopped one stays idle.
  // The refresh first, since a report can land before the poll has seen the agent.
  on('agent.report', ($, e, next) =>
    span('agent.report', async () => {
      const r = await next(e)
      if (e.parentAgentId === undefined) note('thread.report', { id: e.agentId, status: e.status })
      if (e.parentAgentId === undefined && e.status === 'completed') {
        await refresh($)
        if ((await prefsOf($)).isAutoResolve) await resolve($, e.agentId, true)
      }
      return r
    }),
  ).catch(($, e, next) => next(e))

  // A SendMessage to a resolved thread puts it back to work, so it reopens.
  on('session.send', ($, e, next) =>
    span('session.send', async () => {
      const hit = (await read($, threads)).filter(k => k.isResolved && (k.id === e.to || k.name === e.to))
      for (const t of hit) await resolve($, t.id, false)
      return next(e)
    }),
  ).catch(($, e, next) => next(e))

  // Only the person's own prompts: slash commands and unseen (meta) prompts go through as they are.
  on('prompt.submit', ($, e, next) =>
    span('prompt.submit', async () => {
      if (e.command || e.isMeta || !(await read($, isOn))) return next(e)
      const routing = (await prefsOf($)).isStrict ? `${COORDINATOR}\n${STRICT}` : COORDINATOR
      return next({ ...e, context: [...(e.context ?? []), routing] })
    }),
  ).catch(($, e, next) => next(e))

  // Strict only. Fails closed: when the settings can't be read and /config set strict, the main loop still may not write.
  on('tool.check', ($, e, next) =>
    span('tool.check', async () => {
      if (isMainChange(e, next) && (await read($, isOn)) && (await prefsOf($)).isStrict) {
        note('strict.deny', { tool: e.tool })
        return { decision: 'deny', reason: DENY }
      }
      return next(e)
    }),
  ).catch(($, e, next) => (base.isStrict && isMainChange(e, next) ? { decision: 'deny', reason: DENY } : next(e)))

  on('command.run', { command: 'threads' }, ($, e) =>
    span('command.run threads', async () => {
      const arg = e.args.trim()
      if (arg === 'off') {
        await update($, isOn, () => false)
        return { text: 'Threads off: this chat works on its own again.' }
      }
      if (arg === 'on') {
        await update($, isOn, () => true)
        return { text: 'Threads on.' }
      }
      if (arg === '') {
        const isPlaced = await openThreads($, e.presentation.columns < DOCK_COLUMNS)
        return isPlaced ? {} : { text: 'Threads is open but this surface is not showing it right now.' }
      }
      return { text: 'Usage: /threads [on|off]' }
    }),
  )

  // Escape steps back from a thread to the list, and from either tab closes the pane. ←→ change tabs;
  // in a thread they are left to the steer box.
  on('ui.key', { component: 'Pane', requestId: PANE }, ($, e, next) =>
    span(`ui.key Pane ${PANE}`, async () => {
      // Every key typed into the steer box passes here, so anything else goes on before a read.
      if (e.ctrl || e.meta || !['escape', 'left', 'right'].includes(e.key)) return next(e)
      const isList = (await read($, picked)) === null
      if (e.key === 'escape') {
        if (!isList) await pick($, null)
        else await $.ui.close({ id: PANE })
        return {}
      }
      if (isList && (e.key === 'left' || e.key === 'right')) {
        await showTab($, stepTab(await tabOf($), e.key === 'right' ? 1 : -1))
        return {}
      }
      return next(e)
    }),
  )

  // The pane's focus ring, remembered so the steer box's border lights up while it has it.
  on('ui.focus', { component: 'Pane', requestId: PANE }, ($, e, next) =>
    span(`ui.focus Pane ${PANE}`, async () => {
      await update($, isSteering, () => e.element === 'steer')
      return next(e)
    }),
  ).catch(($, e, next) => next(e))

  // However the pane closes, the poll stops reading the open thread's transcript.
  on('ui.close', { id: PANE }, ($, e, next) =>
    span(`ui.close ${PANE}`, async () => {
      seat = 'closed'
      return next(e)
    }),
  )

  // Third-party bands stay on top in their order; ours sit below them in BANDS order. gitsight runs the same function.
  // shortcut: a third-party list hook that sits inside ours in the chain still has the last say on order.
  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) =>
    span('ui.render AbovePromptList', async () => {
      const rows = e.props.rows
      if (!rows.some(r => bandRank(r) === BANDS.indexOf('threads'))) return next(e)
      return next({ ...e, props: { ...e.props, rows: orderBands(rows) } })
    }),
  ).catch(($, e, next) => next(e))

  // One row under a dim rule, as gitsight's band: the name and the counts on the left, each its own
  // button, and on the right new output to read when there is some. Shown whenever threads is on;
  // resolved threads are done, so they aren't counted.
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) =>
    span('ui.render AbovePrompt', async () => {
      if (e.props.hasSurvey || !(await read($, isOn))) return next(e)
      const list = await read($, threads)
      const isNarrow = e.props.bodyColumns < DOCK_COLUMNS
      const working = list.filter(t => groupOf(t) === 'working').length
      const idle = list.filter(t => groupOf(t) === 'idle').length
      const unread = list.filter(isNew).length
      const { Box, Button, Text } = $.ui.resolve(e)
      const dot = <Text dimColor>{'  ·  '}</Text>
      return (
        <Box flexDirection="column">
          <Box height={1} overflow="hidden">
            <Text dimColor>{'─'.repeat(e.props.bodyColumns + 10)}</Text>
          </Box>
          <Box justifyContent="space-between">
            <Box>
              <Button key="threads" plain onPress={() => openThreads($, isNarrow)}>
                <Text bold>⟳ threads</Text>
              </Button>
              {dot}
              {working > 0 && <Button key="working" plain label={`${working} working`} onPress={() => openThreads($, isNarrow, 'working')} />}
              {working > 0 && idle > 0 && dot}
              {idle > 0 && <Button key="idle" plain label={`${idle} idle`} onPress={() => openThreads($, isNarrow, 'idle')} />}
              {working + idle === 0 && <Text dimColor>no open threads</Text>}
            </Box>
            <Box gap={2}>
              {unread > 0 && (
                <Button
                  key="new"
                  plain
                  label={`• ${unread} new`}
                  onPress={async () => {
                    // Looked up on press: by then the person may have read it in the pane.
                    const t = ordered(await read($, threads)).find(isNew)
                    await openThreads($, isNarrow)
                    if (t) await pick($, t.id)
                  }}
                />
              )}
            </Box>
          </Box>
        </Box>
      )
    }),
  )

  // A thread's report in the main chat gets a header naming the thread, which opens it in the pane.
  // The engine's row stays as it is: every other row, and the text, pass through untouched.
  on('ui.render', { component: 'UserMessage', props: { origin: { kind: 'task-notification' } } }, ($, e, next) =>
    span('ui.render UserMessage', async () => {
      const id = e.props.task?.id
      const t = id === undefined ? undefined : (await read($, threads)).find(k => k.id === id)
      if (!t) return next(e)
      const row = await next(e)
      const isFailed = e.props.task?.status === 'failed' || e.props.task?.status === 'killed'
      const head = `╰ ${t.title} ${isFailed ? '✗' : '✓'}`
      const { Box, Button, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          <Button
            key={`report:${t.id}`}
            plain
            label={head}
            onPress={async () => {
              await openThreads($, (e.viewport?.columns ?? DOCK_COLUMNS) < DOCK_COLUMNS)
              await pick($, t.id)
            }}
          >
            <Text dimColor>{head}</Text>
          </Button>
          {row}
        </Box>
      )
    }),
  ).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) =>
    span(`ui.render Pane ${PANE}`, async () => {
      // Full, then inline with nothing asking the person: they pressed Esc, which the surface keeps
      // to leave full screen. Docked, then inline: the window got too narrow. Either way it closes
      // rather than squeezing above the prompt.
      const isLeft = seat === 'full' && e.props.placement === 'inline' && !e.props.isPromptCovered
      const isClosing = isLeft || (seat === 'dock' && e.props.placement === 'inline')
      seat = e.props.placement
      if (isClosing) void $.ui.close({ id: PANE }).catch(() => undefined)
      const { Box, Button, Input, Text } = $.ui.resolve(e)
      const list = await read($, threads)
      const id = await read($, picked)
      const t = list.find(k => k.id === id)
      const current = await tabOf($)
      const now = await $.clock.now()
      const width = e.props.bodyColumns
      // A rule fills whatever width the pane lays it out at: the over-long line wraps and the one-row box hides the rest.
      const rule = (
        <Box height={1} overflow="hidden">
          <Text dimColor>{'─'.repeat(width + 10)}</Text>
        </Box>
      )
      const heading = (k: Thread) => {
        const [mark, color] = MARKS[groupOf(k)]
        const isDone = k.isResolved
        return (
          <Box gap={1}>
            <Text color={color} dimColor={isDone}>{mark}</Text>
            <Box flexGrow={1} flexShrink={1}>
              <Text bold dimColor={isDone} wrap="truncate-end">{k.title}</Text>
            </Box>
            <Box flexShrink={0}>
              {/* New output since the person last looked takes the age's place. */}
              {isNew(k) ? <Text color="suggestion">•</Text> : <Text dimColor>{age(now - k.at)}</Text>}
            </Box>
          </Box>
        )
      }

      // Laid out as gitsight's pane: a rule, the header, a rule, the body, then a rule and the key
      // hints. The body scrolls (in the terminal) while the header and footer stay put. Inline, the
      // footer offers the whole window, coming back to the same tab or thread.
      const frame = (head: RenderChildren, body: RenderChildren, hints: string, field?: RenderChildren) => (
        <Box flexDirection="column" paddingX={1}>
          {rule}
          {head}
          {rule}
          <Box flexDirection="column" overflowY="scroll">
            {body}
          </Box>
          {field}
          {rule}
          {e.props.placement === 'inline' ? (
            <Box justifyContent="space-between" gap={2}>
              <Box flexShrink={1}>
                <Text dimColor wrap="wrap">{hints}</Text>
              </Box>
              <Button
                key="full"
                plain
                onPress={async () => {
                  const kept = await read($, draft)
                  await openThreads($, true)
                  if (current === 'settings') await showTab($, 'settings')
                  if (!t) return
                  await pick($, t.id)
                  await update($, draft, () => kept)
                }}
              >
                <Text bold color="permission">[⤢ Full screen]</Text>
              </Button>
            </Box>
          ) : (
            <Text dimColor wrap="wrap">{hints}</Text>
          )}
        </Box>
      )

      if (!t) {
        // The tab row fits the pane's width: icons and words while they fit, then words only, then
        // only the open tab keeps its word. Threads carries the count of open ones, as the band does.
        const count = (k: Tab) => (k === 'settings' ? '' : ` ${list.filter(x => groupOf(x) !== 'resolved').length}`)
        const tabText = (k: (typeof TABS)[number], fit: 'full' | 'words' | 'icons') =>
          (fit === 'full' ? `${k.icon} ${k.word}` : fit === 'words' || k.id === current ? k.word : k.icon) + count(k.id)
        const fit = (['full', 'words', 'icons'] as const).find(f => TABS.reduce((n, k) => n + tabText(k, f).length + 3, 0) <= width - 2) ?? 'icons'
        const tabs = (
          <Box gap={1}>
            {TABS.map(k => (
              <Button key={`tab-${k.id}`} plain onPress={() => showTab($, k.id)}>
                {k.id === current ? <Text bold backgroundColor="permission" color="inverseText">{` ${tabText(k, fit)} `}</Text> : <Text>{` ${tabText(k, fit)} `}</Text>}
              </Button>
            ))}
          </Box>
        )

        if (current === 'settings') {
          const prefs = await prefsOf($)
          const isThreadsOn = await read($, isOn)
          return frame(
            tabs,
            <Box flexDirection="column" gap={1} marginTop={1}>
              {SETTINGS.map(s => {
                const value = s.key === 'on' ? isThreadsOn : prefs[s.key]
                const key = s.key
                return (
                  <Box key={`setting:${key}`} flexDirection="column">
                    {/* As gitsight's settings: what is on is bold in the selection colour. */}
                    <Button key={`set:${key}`} plain dimColor={!value} onPress={() => (key === 'on' ? update($, isOn, v => !v) : setSetting($, key, !value))}>
                      {value ? <Text bold color="permission">{`● ${s.label}`}</Text> : `○ ${s.label}`}
                    </Button>
                    <Text dimColor wrap="wrap">{`  ${s.note}`}</Text>
                    {key === 'isTelemetry' && value && telemetryFile() && <Text dimColor wrap="wrap">{`  ${telemetryFile()}`}</Text>}
                  </Box>
                )
              })}
            </Box>,
            '←→ tabs · ↑↓ move · enter toggle · esc close',
          )
        }

        const shown = ordered(list)
        const isResolvedOpen = await read($, showResolved)
        const inner = Math.max(20, width - 4)
        // As gitsight's sections: a dim capitalised title and count ruled to the edge; a toggle, if
        // any, ends the rule at the right, and the whole row presses it.
        const section = (title: string, toggle?: { key: string; label: string; press: () => unknown }) => {
          const row = (
            <Box width={inner} gap={1}>
              <Text dimColor wrap="truncate-end">{`${title} ${'─'.repeat(Math.max(0, inner - title.length - 1 - (toggle ? 1 + toggle.label.length : 0)))}`}</Text>
              {toggle && <Text dimColor>{toggle.label}</Text>}
            </Box>
          )
          return toggle ? (
            <Button key={toggle.key} plain label={`${title} ${toggle.label}`} onPress={toggle.press}>
              {row}
            </Button>
          ) : (
            row
          )
        }
        return frame(
          tabs,
          shown.length === 0 ? (
            <Box marginTop={1}>
              <Text dimColor>No threads yet. Work you ask for starts one.</Text>
            </Box>
          ) : (
            <Box flexDirection="column" gap={1} marginTop={1}>
              {GROUPS.flatMap(g => {
                const rows = shown.filter(k => groupOf(k) === g)
                if (rows.length === 0) return []
                const title = `${g.toUpperCase()} ${rows.length}`
                // Resolved is done work: folded by default, and when open one dim line a thread, with no status line.
                if (g === 'resolved')
                  return [
                    <Box key="group:resolved" flexDirection="column" gap={1}>
                      {section(title, { key: 'resolved', label: isResolvedOpen ? '⌄' : '›', press: () => update($, showResolved, v => !v) })}
                      {isResolvedOpen &&
                        rows.map(k => (
                          <Button key={`row:${k.id}`} plain label={k.title} onPress={() => pick($, k.id)}>
                            <Box gap={1}>
                              <Text color="success" dimColor>✓</Text>
                              <Box flexGrow={1} flexShrink={1}>
                                <Text dimColor wrap="truncate-end">{k.title}</Text>
                              </Box>
                              <Box flexShrink={0}>
                                <Text dimColor>{age(now - k.at)}</Text>
                              </Box>
                            </Box>
                          </Button>
                        ))}
                    </Box>,
                  ]
                return [
                  <Box key={`group:${g}`} flexDirection="column" gap={1}>
                    {section(title)}
                    {rows.map(k => (
                      // A Button holding a Box is a card: the terminal marks its focus with a bar at the left, not inverse.
                      <Button key={`row:${k.id}`} plain label={k.title} onPress={() => pick($, k.id)}>
                        <Box flexDirection="column">
                          {heading(k)}
                          {(k.line || pips(k.steps)) && (
                            <Box paddingLeft={2} gap={1}>
                              {pips(k.steps) && (
                                <Box flexShrink={0}>
                                  <Text>{pips(k.steps)}</Text>
                                </Box>
                              )}
                              {k.line && <Text dimColor wrap="truncate-end">{k.line}</Text>}
                            </Box>
                          )}
                        </Box>
                      </Button>
                    ))}
                  </Box>,
                ]
              })}
            </Box>
          ),
          '←→ tabs · ↑↓ move · enter open · esc close',
        )
      }

      const said = await read($, transcript)
      const steering = await read($, isSteering)
      return frame(
        <Box flexDirection="column">
          <Box justifyContent="space-between">
            <Button key="back" plain onPress={() => pick($, null)}>
              <Text bold color="permission">[‹ Back]</Text>
            </Button>
            <Button key="resolve" plain label={t.isResolved ? '[↺ Reopen]' : '[✓ Resolve]'} onPress={() => resolve($, t.id, !t.isResolved)} />
          </Box>
          <Box marginTop={1}>{heading(t)}</Box>
          {pips(t.steps) && (
            <Box paddingLeft={2}>
              <Text>{pips(t.steps)}</Text>
            </Box>
          )}
        </Box>,
        <Box flexDirection="column">
          {said.length === 0 && (
            <Box marginTop={1}>
              <Text dimColor>Nothing said yet.</Text>
            </Box>
          )}
          {said.map((m, i) => {
            if (m.role === 'tools')
              return (
                <Box key={`said-${i}`} marginTop={1} paddingLeft={2}>
                  <Text dimColor wrap="truncate-end">{foldLine(m)}</Text>
                </Box>
              )
            // What the person typed here reads as their own words, without the note steer() wraps it in.
            const typed = m.role === 'user' ? typedHere(m.text) : null
            return (
              <Box key={`said-${i}`} marginTop={1}>
                <Box width={2} flexShrink={0}>
                  {m.role === 'user' && <Text dimColor={typed === null}>›</Text>}
                </Box>
                <Box flexGrow={1} flexShrink={1}>
                  <Text wrap="wrap" dimColor={m.role === 'user' && typed === null}>{typed ?? m.text}</Text>
                </Box>
              </Box>
            )
          })}
        </Box>,
        // Full screen, the surface keeps Esc to leave it, which closes the pane.
        e.props.placement === 'full' ? 'enter send · esc close' : 'enter send · esc back',
        <Box borderStyle="round" borderDimColor={!steering} borderColor={steering ? 'permission' : undefined} paddingX={1} marginTop={1}>
          <Input
            key="steer"
            placeholder={t.isResolved ? 'Resolved · message it to reopen' : 'Message this thread'}
            value={await read($, draft)}
            submitLabel="send"
            onInput={text => void update($, draft, () => text)}
            onSubmit={text => steer($, text)}
          />
        </Box>,
      )
    }),
  )
}
