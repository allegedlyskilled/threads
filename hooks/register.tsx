import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Thread } from '../types'
import { COORDINATOR, merge, statusLine } from './model'

const isOn = atom({ plugin: 'threads', key: 'isOn' } as const, true)
export const threads = atom({ plugin: 'threads', key: 'threads' } as const, [] as Thread[])

const RESOLVE = 'mcp__threads__resolve_thread'
const RESOLVE_SPEC = {
  name: 'resolve_thread',
  description: 'Mark a background thread resolved once its work is done and you have reported it to the user. Before you send a resolved thread new work, reopen it with isResolved: false.',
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
    if (before.find(k => k.id === t.id)?.status === t.status) continue
    const rows = await $.session.messages({ agentId: t.id })
    const last = Array.isArray(rows) ? rows.findLast(m => m.role === 'assistant' && m.text) : undefined
    if (last) lines[t.id] = statusLine(last.text)
  }
  // Merges again onto what stands now, so a resolve that landed meanwhile is kept.
  await update($, threads, cur => merge(cur, live, now).map(t => (t.id in lines ? { ...t, line: lines[t.id]! } : t)))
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
const DENY = 'threads: the main chat routes work and does not change files. Start a thread with the Agent tool (run_in_background: true), or send this to the thread already on it with SendMessage.'
const isMainWrite = (e: { agentId?: string; tool: string }) => e.agentId === undefined && BLOCKED.includes(e.tool)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'threads', description: 'Route work to background threads: /threads on or off' })
    $.clock.every(2000, () => void refresh($).catch(() => undefined))
    await $.tool.register(RESOLVE_SPEC)
    return next(e)
  })

  on('tool.call', { tool: RESOLVE }, async ($, e) => {
    const { thread, isResolved = true } = e as unknown as { thread: string; isResolved?: boolean }
    const t = find(await read($, threads), String(thread ?? ''))
    if (typeof t === 'string') return { deny: t }
    await resolve($, t.id, isResolved)
    return { result: `${isResolved ? 'Resolved' : 'Reopened'} "${t.title}".` }
  })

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
    if (isMainWrite(e) && (await read($, isOn))) return { deny: DENY }
    return next(e)
  }).catch(($, e, next) => (next.called || !isMainWrite(e) ? next(e) : { deny: DENY }))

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
    // shortcut: no pane yet, Task 4 opens it here.
    if (arg === '') return { text: '' }
    return { text: 'Usage: /threads [on|off]' }
  })
}
