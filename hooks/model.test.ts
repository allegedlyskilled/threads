import { expect, test } from 'claude-code/testing'

import { age, groupOf, isUnread, merge, statusLine } from './model'

test('isUnread: output after the last look; a thread stored before 0.3.0 reads as seen', () => {
  const t = { id: 'a', title: 'T', status: 'idle', isResolved: false, line: '', at: 0 } as const
  expect(isUnread(t)).toBe(false)
  expect(isUnread({ ...t, outAt: 5 })).toBe(true)
  expect(isUnread({ ...t, outAt: 5, seenAt: 5 })).toBe(false)
  expect(isUnread({ ...t, outAt: 9, seenAt: 5 })).toBe(true)
})

test('age', () => {
  expect(age(59_000)).toBe('now')
  expect(age(4 * 60_000)).toBe('4m')
  expect(age(2 * 3_600_000 + 1)).toBe('2h')
  expect(age(30 * 3_600_000)).toBe('1d')
})

test('groupOf', () => {
  const t = { id: 'a', title: 'x', isResolved: false, line: '', at: 0 }
  expect(groupOf({ ...t, status: 'running' })).toBe('working')
  expect(groupOf({ ...t, status: 'completed' })).toBe('idle')
  expect(groupOf({ ...t, status: 'completed', isResolved: true })).toBe('resolved')
  expect(groupOf({ ...t, status: 'running', isResolved: true })).toBe('working')
})

test('statusLine skips blank lines and cuts long ones', () => {
  expect(statusLine('\n\n  Added the dark theme.\nMore')).toBe('Added the dark theme.')
  expect(statusLine('x'.repeat(100), 10)).toBe('xxxxxxxxx…')
})

test('merge keeps threads that left the live list and ignores nested agents', () => {
  const known = [{ id: 'a', title: 'Fix the login form', status: 'completed', isResolved: false, line: 'Done', at: 5 }]
  const live = [{ id: 'b', description: 'Add a dark theme', status: 'running' }, { id: 'c', parentId: 'b', status: 'running' }]
  const out = merge(known as any, live as any, 9)
  expect(out.map(t => t.id)).toEqual(['a', 'b'])
  expect(out[1]).toMatchObject({ title: 'Add a dark theme', status: 'running', at: 9 })
  expect(out[0]!.at).toBe(5)
})

test('merge keeps the time of an unchanged thread and names an untitled one', () => {
  const known = [{ id: 'a', title: 'Fix the login form', status: 'running', isResolved: false, line: '', at: 5 }]
  const out = merge(known as any, [{ id: 'a', status: 'running' }, { id: 'b', description: '', status: 'running' }] as any, 9)
  expect(out[0]!.at).toBe(5)
  expect(out[1]!.title).toBe('Thread')
})

test('merge carries the name SendMessage uses', () => {
  const known = [{ id: 'a', title: 'Fix the login form', status: 'running', isResolved: false, line: '', at: 5 }]
  const out = merge(known as any, [{ id: 'a', name: 'login', status: 'running' }, { id: 'b', name: 'theme', status: 'running' }] as any, 9)
  expect(out.map(t => t.name)).toEqual(['login', 'theme'])
})
