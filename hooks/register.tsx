import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Group, Thread } from '../types'
import { age, COORDINATOR, groupOf, merge, statusLine } from './model'

const isOn = atom({ plugin: 'threads', key: 'isOn' } as const, true)
export const threads = atom({ plugin: 'threads', key: 'threads' } as const, [] as Thread[])
// The thread open in the pane, its user and assistant text, and the steer box's text.
export const picked = atom({ plugin: 'threads', key: 'picked' } as const, null as string | null)
const transcript = atom({ plugin: 'threads', key: 'transcript' } as const, [] as { role: 'user' | 'assistant'; text: string }[])
const draft = atom({ plugin: 'threads', key: 'draft' } as const, '')

const PANE = 'threads'
// Below this many terminal columns the pane can't dock beside the transcript, so it opens full screen.
const DOCK_COLUMNS = 110
const STEER = 'From the person, typed into the threads pane:\n\n'
const GROUPS: [Group, string][] = [
  ['working', 'Working'],
  ['idle', 'Idle'],
  ['resolved', 'Resolved'],
]
// Where the surface last seated the pane, or 'closed' once it closed.
let seat = 'none'

// The engine resolves the name as `mcp__threads__resolve_thread` or, where it leaves the name to plugins, bare.
const RESOLVE = /^(mcp__threads__)?resolve_thread$/
const RESOLVE_SPEC = {
  name: 'resolve_thread',
  description: 'Mark a background thread resolved once its work is done and you have reported it to the user.',
  isDeferred: false,
  inputSchema: {
    type: 'object',
    properties: {
      thread: { type: 'string', description: "The thread's agent id or its title." },
      isResolved: { type: 'boolean', description: 'false reopens the thread. Defaults to true.' },
    },
    required: ['thread'],
  },
} as const

export async function refresh($: EngineInterface): Promise<void> {
  const live = await $.agent.list()
  const now = await $.clock.now()
  const before = await read($, threads)
  const lines: Record<string, string> = {}
  for (const t of merge(before, live, now)) {
    if (t.status !== 'running' && before.find(k => k.id === t.id)?.status === t.status) continue
    const rows = await $.session.messages({ agentId: t.id, last: 10 })
    const last = Array.isArray(rows) ? rows.findLast(m => m.role === 'assistant' && m.text) : undefined
    if (last) lines[t.id] = statusLine(last.text)
  }
  // Merges again onto what stands now, so a resolve that landed meanwhile is kept.
  await update($, threads, cur => merge(cur, live, now).map(t => (t.id in lines ? { ...t, line: lines[t.id]! } : t)))
  const id = await read($, picked)
  if (id === null) return
  // The ui.close hook can't write state when a render closed the pane, so the poll clears it.
  if (seat === 'closed') await update($, picked, () => null)
  else await loadTranscript($, id)
}

async function loadTranscript($: EngineInterface, id: string): Promise<void> {
  const rows = await $.session.messages({ agentId: id })
  const said = Array.isArray(rows) ? rows.filter(m => m.text).map(m => ({ role: m.role, text: m.text })) : []
  // The person may have moved to another thread while this read.
  if ((await read($, picked)) !== id) return
  const before = await read($, transcript)
  if (said.length === before.length && said.at(-1)?.text === before.at(-1)?.text) return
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
  const first = ordered(await read($, threads))[0]
  if (first) await $.ui.focus({ requestId: PANE, key: `row:${first.id}` }).catch(() => undefined)
  return isPlaced
}

// Opens a thread in the pane, or with null goes back to the list.
async function pick($: EngineInterface, id: string | null): Promise<void> {
  const from = await read($, picked)
  await update($, picked, () => id)
  await update($, transcript, () => [])
  await update($, draft, () => '')
  if (id === null) {
    if (from) await $.ui.focus({ requestId: PANE, key: `row:${from}` }).catch(() => undefined)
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
  await update($, draft, () => '')
  await refresh($)
}

export async function resolve($: EngineInterface, id: string, isResolved: boolean): Promise<void> {
  await update($, threads, cur => cur.map(t => (t.id === id ? { ...t, isResolved } : t)))
}

// Exact id first, then a case-insensitive title; a string is the error to give back.
function find(list: Thread[], key: string): Thread | string {
  const byId = list.find(t => t.id === key)
  if (byId) return byId
  const named = list.filter(t => t.title.toLowerCase() === key.trim().toLowerCase())
  if (named.length === 1) return named[0]!
  if (named.length > 1) return `More than one thread is titled "${key}": use its id (${named.map(t => t.id).join(', ')}).`
  const known = list.map(t => t.title).join(', ') || 'none yet'
  return `No thread "${key}". Known threads: ${known}.`
}

const BLOCKED = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell']
const DENY = 'threads: the main chat routes work and does not change files. Start a thread with the Agent tool (run_in_background: true), or send this to the thread already on it with SendMessage. If the person wants the main chat to make the change itself, tell them /threads off allows that.'
// Only the main-loop model's own call: the engine raises it; another plugin's `$.tool.call` names that plugin.
const isMainWrite = (e: { agentId?: string; tool: string }, next: { origin?: { plugin?: string } }) =>
  e.agentId === undefined && BLOCKED.includes(e.tool) && (typeof next.origin?.plugin !== 'string' || next.origin.plugin === 'engine')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'threads', description: 'Show the background threads; /threads on or off routes work to them' })
    $.clock.every(2000, () => void refresh($).catch(() => undefined))
    await $.tool.register(RESOLVE_SPEC)
    return next(e)
  })

  on('tool.call', { tool: RESOLVE }, async ($, e) => {
    const { thread, isResolved: raw } = e as unknown as { thread: string; isResolved?: boolean | string }
    const isResolved = !(raw === false || raw === 'false')
    const t = find(await read($, threads), String(thread ?? ''))
    if (typeof t === 'string') return { deny: t }
    await resolve($, t.id, isResolved)
    return { result: `${isResolved ? 'Resolved' : 'Reopened'} "${t.title}".` }
  })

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
    return next({ ...e, context: [...(e.context ?? []), COORDINATOR] })
  }).catch(($, e, next) => next(e))

  // Fails closed: when isOn can't be read, the main loop still may not write.
  on('tool.call', async ($, e, next) => {
    if (isMainWrite(e, next) && (await read($, isOn))) return { deny: DENY }
    return next(e)
  }).catch(($, e, next) => (next.called || !isMainWrite(e, next) ? next(e) : { deny: DENY }))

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

  // One line of counts; resolved threads are done, so they aren't counted.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, isOn))) return next(e)
    const list = await read($, threads)
    // slice(0, 2) is working and idle only.
    const counts = GROUPS.slice(0, 2).map(([g]) => [g, list.filter(t => groupOf(t) === g).length] as const).filter(([, n]) => n > 0)
    if (counts.length === 0) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Button key="threads" plain onPress={() => openThreads($, e.props.bodyColumns < DOCK_COLUMNS)}>
          <Text>{`⟳ ${counts.map(([g, n]) => `${n} ${g}`).join(' · ')}`}</Text>
        </Button>
      </Box>
    )
  })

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

    if (!t) {
      if (list.length === 0) return <Text dimColor>No threads yet. Work you ask for starts one.</Text>
      const now = await $.clock.now()
      const shown = ordered(list)
      return (
        <Box flexDirection="column">
          {GROUPS.flatMap(([g, name]) => {
            const rows = shown.filter(k => groupOf(k) === g)
            if (rows.length === 0) return []
            return [
              <Box key={g} flexDirection="column" marginBottom={1}>
                <Text bold>{`${name} · ${rows.length}`}</Text>
                {rows.map(k => (
                  <Button key={`row:${k.id}`} plain onPress={() => pick($, k.id)}>
                    <Text wrap="truncate-end">
                      {k.title}
                      <Text dimColor>{`  ${k.line ? `${k.line}  ` : ''}${age(now - k.at)}`}</Text>
                    </Text>
                  </Button>
                ))}
              </Box>,
            ]
          })}
        </Box>
      )
    }

    const said = await read($, transcript)
    return (
      <Box flexDirection="column">
        <Box gap={2}>
          <Button key="back" plain dimColor label="‹ Back" onPress={() => pick($, null)} />
          <Text bold wrap="truncate-end">{t.title}</Text>
          <Button key="resolve" label={t.isResolved ? 'Reopen' : 'Resolve'} onPress={() => resolve($, t.id, !t.isResolved)} />
        </Box>
        <Box overflowY="scroll" flexDirection="column">
          {said.length === 0 && <Text dimColor>Nothing said yet.</Text>}
          {said.map((m, i) => (
            <Box key={`said-${i}`} marginTop={1}>
              <Text wrap="wrap" dimColor={m.role === 'user'}>{m.role === 'user' ? `› ${m.text}` : m.text}</Text>
            </Box>
          ))}
        </Box>
        <Input
          key="steer"
          placeholder="Message this thread"
          value={await read($, draft)}
          submitLabel="send"
          onInput={text => void update($, draft, () => text)}
          onSubmit={text => steer($, text)}
        />
      </Box>
    )
  })
}
