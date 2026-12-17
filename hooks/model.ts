import type { AgentInfo, SessionMessage } from 'claude-code'

import type { Group, Said, Steps, Thread } from '../types'

export const COORDINATOR = `You coordinate this chat and a set of background threads. You can answer and act here yourself, start a thread with the Agent tool, or message a thread already on a task with SendMessage. Threads suit longer or parallel work that would otherwise tie up the chat. How to handle each message is your call.

- Follow up with the thread already on a task rather than starting a duplicate.
- Don't put two threads on the same files.
- When a thread reports back, relay its report to the user in a line or two.`

export const STRICT = '- This chat can only read: anything that changes files or state goes to a thread.'

export function groupOf(t: Thread): Group {
  if (t.status === 'running' || t.status === 'pending') return 'working'
  return t.isResolved ? 'resolved' : 'idle'
}

export const isUnread = (t: Thread) => t.outAt !== undefined && t.outAt > (t.seenAt ?? 0)

export function statusLine(text: string, max = 80): string {
  const line = text.split('\n').map(l => l.trim()).find(l => l) ?? ''
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}

// The latest TodoWrite in these messages, or undefined when they hold none. Its input is the whole list, so one is enough.
export function stepsOf(rows: readonly SessionMessage[]): Steps | undefined {
  const todos = rows.flatMap(m => m.toolUses ?? []).findLast(u => u.tool === 'TodoWrite')?.input.todos
  if (!Array.isArray(todos)) return undefined
  return { done: todos.filter(x => x?.status === 'completed').length, total: todos.length }
}

// The messages with text, each run of tool calls between them folded into one count.
// A user row holding only tool results has neither, so it doesn't split a run.
export function fold(rows: readonly SessionMessage[]): Said[] {
  const out: Said[] = []
  for (const m of rows) {
    if (m.text) out.push({ role: m.role, text: m.text })
    for (const u of m.toolUses ?? []) {
      const run = out.at(-1)
      if (run?.role !== 'tools') out.push({ role: 'tools', count: 1, tool: u.tool })
      else {
        run.count++
        if (run.tool !== u.tool) delete run.tool
      }
    }
  }
  return out
}

export const foldLine = (r: { count: number; tool?: string }) =>
  r.tool ? `· ${r.count} × ${r.tool}` : `· ${r.count} tool call${r.count === 1 ? '' : 's'}`

// `●●○○ 2/4`, or '' with no todos.
export const pips = (s: Steps | undefined) => (s?.total ? `${'●'.repeat(s.done)}${'○'.repeat(s.total - s.done)} ${s.done}/${s.total}` : '')

export function age(ms: number): string {
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  return `${Math.floor(m / 1440)}d`
}

export function merge(known: Thread[], live: AgentInfo[], now: number): Thread[] {
  const out = known.map(t => ({ ...t }))
  for (const a of live) {
    if (a.parentId) continue
    const t = out.find(k => k.id === a.id)
    if (!t) {
      out.push({ id: a.id, title: a.description || 'Thread', name: a.name, status: a.status, isResolved: false, line: '', at: now })
      continue
    }
    t.name = a.name
    if (t.status !== a.status) {
      t.status = a.status
      t.at = now
    }
  }
  return out
}
