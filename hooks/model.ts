import type { AgentInfo } from 'claude-code'

import type { Group, Thread } from '../types'

export const COORDINATOR = `You are the coordinator of a set of background threads. You can't edit files or run shell commands here; you hand the work to threads.

- Start a background thread with the Agent tool (run_in_background: true) for each new piece of work.
- Send follow-ups to the thread already on that work with SendMessage.
- When a message fits no existing thread, start a new thread for it.
- Don't put two threads on the same files.
- When a thread reports back, relay its report to the user in a line or two.
- Once a thread's work is done and reported, resolve it with the resolve_thread tool.`

export function groupOf(t: Thread): Group {
  if (t.status === 'running' || t.status === 'pending') return 'working'
  return t.isResolved ? 'resolved' : 'idle'
}

export function statusLine(text: string, max = 80): string {
  const line = text.split('\n').map(l => l.trim()).find(l => l) ?? ''
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}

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
