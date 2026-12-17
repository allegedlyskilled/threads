import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Group, Said, Steps, Thread } from '../types'
import { age, COORDINATOR, fold, foldLine, groupOf, isUnread, merge, pips, STRICT, statusLine, stepsOf } from './model'

const isOn = atom({ plugin: 'threads', key: 'isOn' } as const, true)
export const threads = atom({ plugin: 'threads', key: 'threads' } as const, [] as Thread[])
// The thread open in the pane, its user and assistant text, and the steer box's text.
export const picked = atom({ plugin: 'threads', key: 'picked' } as const, null as string | null)
const transcript = atom({ plugin: 'threads', key: 'transcript' } as const, [] as Said[])
const draft = atom({ plugin: 'threads', key: 'draft' } as const, '')
const showResolved = atom({ plugin: 'threads', key: 'showResolved' } as const, false)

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
const GROUPS: [Group, string][] = [
  ['working', 'Working'],
  ['idle', 'Idle'],
  ['resolved', 'Resolved'],
]
// Each group's status mark and its color. Warning (amber) is kept for something that needs the person.
const MARKS = { working: ['●', 'suggestion'], idle: ['○', 'inactive'], resolved: ['✓', 'success'] } as const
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

// Display order: Working, Idle, Resolved, newest first in each.
function ordered(list: Thread[]): Thread[] {
  return GROUPS.flatMap(([g]) => list.filter(t => groupOf(t) === g).sort((a, b) => b.at - a.at))
}

export async function openThreads($: EngineInterface, isFull = false): Promise<boolean> {
  await update($, picked, () => null)
  seat = 'none'
  const { isPlaced } = await $.ui.open({
    id: PANE,
    title: 'Threads',
    focus: true,
    backgroundColor: 'transparent',
    rows: 30,
    ...(isFull ? { placement: 'full' as const } : {}),
  })
  await focusRow($, ordered(await read($, threads))[0])
  return isPlaced
}

// A resolved thread's row is only there while the Resolved group is open; otherwise its toggle takes the focus.
async function focusRow($: EngineInterface, t: Thread | undefined): Promise<void> {
  if (!t) return
  const key = groupOf(t) === 'resolved' && !(await read($, showResolved)) ? 'resolved' : `row:${t.id}`
  await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
}

// Opens a thread in the pane, or with null goes back to the list. Both the thread left and the one opened count as seen.
async function pick($: EngineInterface, id: string | null): Promise<void> {
  const from = await read($, picked)
  const now = await $.clock.now()
  await update($, threads, cur => cur.map(t => (t.id === from || t.id === id ? { ...t, seenAt: now } : t)))
  await update($, picked, () => id)
  await update($, transcript, () => [])
  await update($, draft, () => '')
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
  if (!r.isDelivered) return void $.ui.toast(`Not sent: ${r.reason}`)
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

export const register: Register = (on, options) => {
  const isStrict = options?.strict === true
  const routing = isStrict ? `${COORDINATOR}\n${STRICT}` : COORDINATOR

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'threads',
      description: 'Show the background threads; /threads on or off routes work to them',
      argumentHint: '[on|off]',
    })
    $.clock.every(2000, () => void refresh($).catch(() => undefined))
    return next(e)
  })

  // The typeahead hears a token only once one is typed, so `/threads ` alone gets the hint above.
  on('prompt.autocomplete', async ($, e, next) => {
    if (!/^\s*\/threads\s+$/.test(e.text.slice(0, e.start))) return next(e)
    const r = await next(e)
    return { suggestions: [...r.suggestions, ...ARGS.filter(a => a.text.startsWith(e.token) && a.text !== e.token)] }
  })

  // Every agent the main chat starts runs in the background, so the chat stays free. Teammates,
  // workflow agents, forks and resumes take no `background` rewrite.
  on('agent.spawn', async ($, e, next) => {
    const isOurs = e.parentAgentId === undefined && !e.isTeammate && !e.workflow && !e.fork && !e.resume
    if (!isOurs || e.background || !(await read($, isOn))) return next(e)
    return next({ ...e, background: true })
  }).catch(($, e, next) => next(e))

  // Opt-in: each agent the main chat starts gets a git worktree of its own. Forks keep the parent's folder.
  if (options?.worktree === true)
    on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
      if (e.tool !== 'Agent' || e.agentId !== undefined || e.isolation || e.subagent_type === 'fork') return next(e)
      if (typeof next.origin?.plugin === 'string' && next.origin.plugin !== 'engine') return next(e)
      if (!(await read($, isOn))) return next(e)
      return next({ ...e, isolation: 'worktree' })
    }).catch(($, e, next) => next(e))

  // A run that finished and reported to the main chat is done; a failed or stopped one stays idle.
  // The refresh first, since a report can land before the poll has seen the agent.
  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    if (e.parentAgentId === undefined && e.status === 'completed') {
      await refresh($)
      await resolve($, e.agentId, true)
    }
    return r
  }).catch(($, e, next) => next(e))

  // A SendMessage to a resolved thread puts it back to work, so it reopens.
  on('session.send', async ($, e, next) => {
    const hit = (await read($, threads)).filter(k => k.isResolved && (k.id === e.to || k.name === e.to))
    for (const t of hit) await resolve($, t.id, false)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Only the person's own prompts: slash commands and unseen (meta) prompts go through as they are.
  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta || !(await read($, isOn))) return next(e)
    return next({ ...e, context: [...(e.context ?? []), routing] })
  }).catch(($, e, next) => next(e))

  // Strict only. Fails closed: when isOn can't be read, the main loop still may not write.
  if (isStrict)
    on('tool.check', async ($, e, next) => {
      if (isMainChange(e, next) && (await read($, isOn))) return { decision: 'deny', reason: DENY }
      return next(e)
    }).catch(($, e, next) => (isMainChange(e, next) ? { decision: 'deny', reason: DENY } : next(e)))

  on('command.run', { command: 'threads' }, async ($, e) => {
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
  })

  // Escape steps back from a thread to the list, and from the list closes the pane.
  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.key !== 'escape' || e.ctrl || e.meta) return next(e)
    if ((await read($, picked)) !== null) await pick($, null)
    else await $.ui.close({ id: PANE })
    return {}
  })

  // However the pane closes, the poll stops reading the open thread's transcript.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    seat = 'closed'
    return next(e)
  })

  // Third-party bands stay on top in their order; ours sit below them in BANDS order. gitsight runs the same function.
  // shortcut: a third-party list hook that sits inside ours in the chain still has the last say on order.
  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => {
    const rows = e.props.rows
    if (!rows.some(r => bandRank(r) === BANDS.indexOf('threads'))) return next(e)
    return next({ ...e, props: { ...e.props, rows: orderBands(rows) } })
  }).catch(($, e, next) => next(e))

  // One line of counts, shown whenever threads is on; resolved threads are done, so they aren't counted.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, isOn))) return next(e)
    const list = await read($, threads)
    // slice(0, 2) is working and idle only.
    const counts = GROUPS.slice(0, 2).map(([g]) => [g, list.filter(t => groupOf(t) === g).length] as const).filter(([, n]) => n > 0)
    const label = counts.length === 0 ? 'no open threads' : counts.map(([g, n]) => `${n} ${g}`).join(' · ')
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Button key="threads" plain onPress={() => openThreads($, e.props.bodyColumns < DOCK_COLUMNS)}>
          <Text>{`⟳ ${label}`}</Text>
        </Button>
      </Box>
    )
  })

  // A thread's report in the main chat gets a header naming the thread, which opens it in the pane.
  // The engine's row stays as it is: every other row, and the text, pass through untouched.
  on('ui.render', { component: 'UserMessage', props: { origin: { kind: 'task-notification' } } }, async ($, e, next) => {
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
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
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
    if (list.length === 0) return <Text dimColor>No threads yet. Work you ask for starts one.</Text>
    const now = await $.clock.now()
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
            {isUnread(k) ? <Text color="suggestion">•</Text> : <Text dimColor>{age(now - k.at)}</Text>}
          </Box>
        </Box>
      )
    }

    if (!t) {
      const shown = ordered(list)
      const isResolvedOpen = await read($, showResolved)
      return (
        <Box flexDirection="column" gap={1}>
          {GROUPS.flatMap(([g, name]) => {
            const rows = shown.filter(k => groupOf(k) === g)
            if (rows.length === 0) return []
            // Resolved is done work: one toggle row, and when open one dim line a thread with no status line.
            if (g === 'resolved')
              return [
                <Box key="group:resolved" flexDirection="column">
                  <Button key="resolved" plain label={`Resolved ${rows.length}`} onPress={() => update($, showResolved, v => !v)}>
                    <Text dimColor bold>{`${name.toUpperCase()} ${rows.length} ${isResolvedOpen ? '⌄' : '›'}`}</Text>
                  </Button>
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
              <Box key={g} flexDirection="column" gap={1}>
                <Text dimColor bold>{`${name.toUpperCase()} ${rows.length}`}</Text>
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
          <Text dimColor>↑↓ move · enter open · esc close</Text>
        </Box>
      )
    }

    const said = await read($, transcript)
    return (
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Button key="back" plain dimColor label="‹ Back" onPress={() => pick($, null)} />
          <Button key="resolve" plain dimColor label={t.isResolved ? 'Reopen' : 'Resolve'} onPress={() => resolve($, t.id, !t.isResolved)} />
        </Box>
        <Box marginTop={1}>{heading(t)}</Box>
        {pips(t.steps) && (
          <Box paddingLeft={2}>
            <Text>{pips(t.steps)}</Text>
          </Box>
        )}
        <Box overflowY="scroll" flexDirection="column">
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
        </Box>
        <Input
          key="steer"
          placeholder={t.isResolved ? 'Resolved · message it to reopen' : 'Message this thread'}
          value={await read($, draft)}
          submitLabel="send"
          onInput={text => void update($, draft, () => text)}
          onSubmit={text => steer($, text)}
        />
      </Box>
    )
  })
}
