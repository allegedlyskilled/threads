import { expect, mock, test } from 'claude-code/testing'

import type { Thread } from '../types'
import { COORDINATOR, STRICT } from './model'
import { orderBands } from './register'

// Stubs the engine under the mod's hooks; `reached` collects the tool calls that got past them.
// `live` is what agent.list answers; `said` maps an agent id to its last assistant text.
// `tick()` runs one 2 s poll; `saved()` is the threads atom as last written; `sent` collects session.send calls.
// `transcripts()` counts transcript writes; `spawned` collects agent.spawn calls as they reach the engine.
// `more` is read after each thread's stock rows.
async function start($: any, on: any, reached: any[] = [], live: any[] = [], said: Record<string, string> = {}, sent: any[] = [], spawned: any[] = [], more: any[] = []) {
  const clock = mock.clock(on)
  let threads: Thread[] = []
  let transcripts = 0
  on('state.set', (_: unknown, e: { key: string; value: unknown }, next: any) => {
    if (e.key === 'threads') threads = e.value as Thread[]
    if (e.key === 'transcript') transcripts++
    return next(e)
  })
  on('command.register', () => ({ value: { command: 'threads' } }))
  on('agent.list', () => ({ value: live }))
  on('session.messages', (_: unknown, e: { agentId: string }) => ({
    value: [
      { role: 'user', text: 'Start on it', toolUses: [] },
      { role: 'assistant', text: said[e.agentId] ?? '', toolUses: [] },
      { role: 'assistant', text: '', toolUses: [{ tool_use_id: 't0', tool: 'Read', input: { file_path: '/w/a.ts' } }] },
      ...more,
    ],
  }))
  on('session.send', (_: unknown, e: unknown) => {
    sent.push(e)
    return { isDelivered: true }
  })
  const opened: string[] = []
  on('ui.open', (_: unknown, e: { id: string }) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('ui.focus', () => ({ value: undefined }))
  on('ui.scroll', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: unknown, e: { text: string; context?: string[] }) => ({ text: e.text, context: e.context }))
  on('tool.call', (_: unknown, e: unknown) => {
    reached.push(e)
    return { result: {} }
  })
  on('agent.report', (_: unknown, e: { text: string }) => ({ text: e.text }))
  on('tool.check', () => ({ decision: 'allow' }))
  on('agent.spawn', (_: unknown, e: unknown) => {
    spawned.push(e)
    return { model: 'm', agentId: 'a9' }
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  return { tick: () => clock.advance(2000), saved: () => threads, transcripts: () => transcripts, opened }
}

const typed = (text: string, more: object = {}) => ({ text, wait: false, origin: { kind: 'composer' }, ...more })
const off = ($: any) => $.command.run({ command: 'threads', args: 'off' })

test('prompt context is added when on', async ($, on) => {
  await start($, on)
  const r: any = await $.prompt.submit(typed('Fix the login form') as any)

  expect(r.context).toContain(COORDINATOR)
})

test('no context for slash commands or when off', async ($, on) => {
  await start($, on)
  const cmd: any = await $.prompt.submit(typed('/compact', { command: { name: 'compact', args: '' } }) as any)
  expect(cmd.context ?? []).not.toContain(COORDINATOR)

  const meta: any = await $.prompt.submit(typed('Background note', { isMeta: true }) as any)
  expect(meta.context ?? []).not.toContain(COORDINATOR)

  expect((await off($)).text).toBe('Threads off: this chat works on its own again.')
  const plain: any = await $.prompt.submit(typed('Add a dark theme') as any)
  expect(plain.context ?? []).not.toContain(COORDINATOR)

  expect((await $.command.run({ command: 'threads', args: 'on' } as any)).text).toBe('Threads on.')
  const back: any = await $.prompt.submit(typed('Add a dark theme') as any)
  expect(back.context).toContain(COORDINATOR)
})

const strict = { options: { strict: true } }

test('without strict the main chat edits and runs commands, and is told nothing about a block', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } as any)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as any)
  const r: any = await $.prompt.submit(typed('Fix the typo') as any)

  expect(reached.map(c => c.tool)).toEqual(['Edit', 'Bash'])
  expect(r.context.join('\n')).not.toContain(STRICT)
})

test('strict tells the main chat changes go to threads', strict, async ($, on) => {
  await start($, on)
  const r: any = await $.prompt.submit(typed('Fix the typo') as any)

  expect(r.context).toContain(`${COORDINATOR}\n${STRICT}`)
})

test('under strict, main-loop calls that change something are denied, MCP tools included', strict, async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  for (const call of [
    { tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' },
    { tool: 'Write', file_path: '/w/a.ts', content: 'x' },
    { tool: 'NotebookEdit', notebook_path: '/w/a.ipynb', new_source: 'x' },
    { tool: 'Bash', command: 'rm a.ts' },
    { tool: 'PowerShell', command: 'Remove-Item a.ts' },
    { tool: 'mcp__notes__save', text: 'x' },
  ]) {
    const r: any = await $.tool.call(call as any)
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/threads: strict mode/)
  }
  expect(reached).toHaveLength(0)
})

test('under strict, threads, routing tools and read-only calls pass', strict, async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await $.tool.call({ tool: 'Bash', command: 'rm a.ts', agentId: 'a' } as any)
  await $.tool.call({ tool: 'Agent', description: 'Fix the login form', prompt: 'Fix it' } as any)
  await $.tool.call({ tool: 'SendMessage', to: 'a', message: 'Also the signup form' } as any)
  await $.tool.call({ tool: 'TaskStop', task_id: 'a' } as any)
  await $.tool.call({ tool: 'ToolSearch', query: 'select:SendMessage' } as any)
  expect(reached.map(c => c.tool)).toEqual(['Bash', 'Agent', 'SendMessage', 'TaskStop', 'ToolSearch'])

  const read: any = await $.tool.check({ tool: 'Bash', input: { command: 'ls' }, isReadOnly: true } as any)
  const write: any = await $.tool.check({ tool: 'Bash', input: { command: 'rm a.ts' } } as any)
  expect(read.decision).toBe('allow')
  expect(write.decision).toBe('deny')
})

test('off lifts the block', strict, async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await off($)
  const r: any = await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } as any)

  expect(r.deny).toBeUndefined()
  expect(reached.map(c => c.tool)).toEqual(['Edit'])
})

const spawn = (more: object = {}) => ({
  tool_use_id: 't1',
  prompt: 'Fix the login form',
  description: 'Fix the login form',
  subagentType: 'general-purpose',
  provider: { plugin: 'engine', tier: 'core' },
  parentModel: 'm',
  background: false,
  fork: false,
  ...more,
})

test('the main chat starts every agent in the background', async ($, on) => {
  const spawned: any[] = []
  await start($, on, [], [], {}, [], spawned)
  await $.agent.spawn(spawn() as any)

  expect(spawned.map(s => s.background)).toEqual([true])
})

test('nested, forked, teammate, workflow and resumed spawns are left alone, and so is everything when off', async ($, on) => {
  const spawned: any[] = []
  await start($, on, [], [], {}, [], spawned)
  for (const more of [
    { parentAgentId: 'a1' },
    { fork: true },
    { isTeammate: true },
    { workflow: { runId: 'wf_1', agentIndex: 1 } },
    { resume: { agentId: 'a1' } },
  ])
    await $.agent.spawn(spawn(more) as any)
  await off($)
  await $.agent.spawn(spawn() as any)

  expect(spawned.map(s => s.background)).toEqual([false, false, false, false, false, false])
})

test('with worktree on, a main-chat agent gets a worktree; forks, threads and set isolation are kept', { options: { worktree: true } }, async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await $.tool.call({ tool: 'Agent', description: 'Fix the login form', prompt: 'Fix it' } as any)
  await $.tool.call({ tool: 'Agent', description: 'Look around', prompt: 'Look', subagent_type: 'fork' } as any)
  await $.tool.call({ tool: 'Agent', description: 'Deploy', prompt: 'Go', isolation: 'remote' } as any)
  await $.tool.call({ tool: 'Agent', description: 'Search', prompt: 'Find it', agentId: 'a1' } as any)

  expect(reached.map(c => c.isolation)).toEqual(['worktree', undefined, 'remote', undefined])
})

test('worktree is off by default', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await $.tool.call({ tool: 'Agent', description: 'Fix the login form', prompt: 'Fix it' } as any)

  expect(reached[0].isolation).toBeUndefined()
})

const typing = (text: string) => {
  const start = text.search(/\S*$/)
  return { text, cursor: text.length, token: text.slice(start), start }
}

test('typing /threads suggests on and off', async ($, on) => {
  on('prompt.autocomplete', () => ({ suggestions: [] }))
  await start($, on)
  const all: any = await ($ as any).prompt.autocomplete(typing('/threads o') as any)
  const one: any = await ($ as any).prompt.autocomplete(typing('/threads of') as any)

  expect(all.suggestions).toEqual([
    { text: 'on', description: 'route work to threads' },
    { text: 'off', description: 'plain Claude Code' },
  ])
  expect(one.suggestions.map((s: any) => s.text)).toEqual(['off'])
  const taken: any = await ($ as any).prompt.autocomplete(typing('/threads on') as any)
  expect(taken.suggestions).toEqual([])
})

test('other tokens pass through untouched', async ($, on) => {
  const theirs = [{ text: '#123' }]
  on('prompt.autocomplete', () => ({ suggestions: theirs }))
  await start($, on)
  for (const text of ['/threadsx o', '/compact o', 'turn it o', '/threads on o'])
    expect(((await ($ as any).prompt.autocomplete(typing(text) as any)) as any).suggestions).toEqual(theirs)
})

const login = { id: 'a1', description: 'Fix the login form', type: 'general-purpose', status: 'completed' }

test('a main-loop background agent becomes a thread', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login], { a1: '\nFixed the login form.\nDetails' })
  await tick()

  expect(saved()).toEqual([
    { id: 'a1', title: 'Fix the login form', status: 'completed', isResolved: false, line: 'Fixed the login form.', at: 2000, outAt: 2000 },
  ])
})

test('a thread survives leaving the list', async ($, on) => {
  const live = [login]
  const { tick, saved } = await start($, on, [], live)
  await tick()
  live.length = 0
  await tick()

  expect(saved().map(t => [t.id, t.status, t.at])).toEqual([['a1', 'completed', 2000]])
})

test('nested agents are not threads', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login, { ...login, id: 'n1', parentId: 'a1' }])
  await tick()

  expect(saved().map(t => t.id)).toEqual(['a1'])
})

const report = (more: object = {}) => ({
  agentId: 'a1',
  subagentType: 'general-purpose',
  provider: { plugin: 'engine', tier: 'core' },
  status: 'completed',
  text: 'Fixed the login form.',
  ...more,
})

test('a finished report to the main chat resolves its thread and is still delivered', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login])
  await tick()
  const r: any = await $.agent.report(report() as any)

  expect(r.text).toBe('Fixed the login form.')
  expect(r.consumed).toBeUndefined()
  expect(saved()[0]!.isResolved).toBe(true)
})

test('a report that lands before the poll still resolves its thread', async ($, on) => {
  const { saved } = await start($, on, [], [login])
  await $.agent.report(report() as any)

  expect(saved().map(t => [t.id, t.isResolved])).toEqual([['a1', true]])
})

test('a failed or stopped run stays unresolved', async ($, on) => {
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'failed' }])
  await tick()
  await $.agent.report(report({ status: 'failed' }) as any)
  await $.agent.report(report({ status: 'stopped' }) as any)

  expect(saved()[0]!.isResolved).toBe(false)
})

test('a report to a parent agent resolves nothing', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login])
  await tick()
  const r: any = await $.agent.report(report({ parentAgentId: 'p1' }) as any)

  expect(r.text).toBe('Fixed the login form.')
  expect(saved()[0]!.isResolved).toBe(false)
})

test('a running thread keeps its status line current', async ($, on) => {
  const said = { a1: 'Reading the form.' }
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'running' }], said)
  await tick()
  expect(saved()[0]!.line).toBe('Reading the form.')

  said.a1 = 'Fixing the submit button.'
  await tick()
  expect(saved()[0]!.line).toBe('Fixing the submit button.')
})

test('messaging a resolved thread reopens it', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login])
  await tick()
  await $.agent.report(report() as any)
  expect(saved()[0]!.isResolved).toBe(true)

  await $.session.send({ to: 'a1', text: 'Also the signup form' } as any)
  expect(saved()[0]!.isResolved).toBe(false)
})

test('messaging a resolved thread by name reopens it', async ($, on) => {
  const { tick, saved } = await start($, on, [], [{ ...login, name: 'login-fixer' }])
  await tick()
  await $.agent.report(report() as any)
  expect(saved()[0]!.isResolved).toBe(true)

  await $.session.send({ to: 'login-fixer', text: 'Also the signup form' } as any)
  expect(saved()[0]!.isResolved).toBe(false)
})

const PANE = {
  plugin: 'threads',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'threads',
  props: { title: 'Threads', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('pane groups threads', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }, { ...login, id: 'a2', description: 'Add a dark theme' }])
  await tick()
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await $.ui.mount(PANE as any)

  expect(await ui.find({ type: 'Text', text: /^WORKING 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^RESOLVED 1 ›$/ })).toBeDefined()
  expect(await ui.find({ text: /^IDLE/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /↑↓ move · enter open · esc close/ })).toBeDefined()
})

test('a row is two lines: mark, title and age, then the status line on its own', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }], { a1: 'Reading the form.' })
  await tick()
  const ui = await $.ui.mount(PANE as any)
  const row = await ui.find({ key: 'row:a1' })
  expect(row?.props.label).toBe('Fix the login form')

  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  // New output, not yet opened: the dot stands where the age goes.
  expect(texts).toEqual(expect.arrayContaining(['●', 'Fix the login form', '•', 'Reading the form.']))
  // The title and the status line are separate Texts, so neither runs into the other.
  expect(texts.some(t => t.includes('Fix the login form') && t.includes('Reading'))).toBe(false)
})

test('the list and the thread view draw on every surface', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }, { ...login, id: 'a2', description: 'Add a dark theme' }], { a1: 'Reading the form.' })
  await tick()
  await $.agent.report(report({ agentId: 'a2' }) as any)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile']) {
    const ui = await $.ui.mount({ ...PANE, surface } as any)
    await ui.drawn()
    await ui.press({ key: 'resolved' })
    await ui.drawn()
    expect(await ui.find({ key: 'row:a2' })).toBeDefined()
    await ui.press({ key: 'resolved' })
    await ui.press({ key: 'row:a1' })
    await ui.drawn()
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('steer sends to the open thread', async ($, on) => {
  const sent: any[] = []
  const { tick } = await start($, on, [], [login], { a1: 'Fixed the login form.' }, sent)
  await tick()
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: /Start on it/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Fixed the login form\./ })).toBeDefined()

  await ui.input({ key: 'steer', text: 'Use the blue one' })
  expect(sent).toHaveLength(1)
  // The engine hands session.send hooks `{ agentId }` spelled as the id string.
  expect(sent[0].to).toBe('a1')
  expect(sent[0].text).toMatch(/Use the blue one$/)
})

test('the thread view resolves and reopens', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login])
  await tick()
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  await ui.press({ key: 'resolve' })
  expect(saved()[0]!.isResolved).toBe(true)
  expect((await ui.find({ key: 'resolve' }))?.text).toBe('Reopen')

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /^RESOLVED 1 ›$/ })).toBeDefined()
})

test('working is drawn in the accent color; amber is kept for what needs the person', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }])
  await tick()
  const ui = await $.ui.mount(PANE as any)
  const mark = await ui.find({ type: 'Text', text: '●' })
  expect(mark?.props.color).toBe('suggestion')
})

test('new output shows a dot in place of the age until the thread is opened', async ($, on) => {
  const said = { a1: 'Reading the form.' }
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'running' }], said)
  await tick()
  const ui = await $.ui.mount(PANE as any)
  expect(await ui.find({ type: 'Text', text: '•' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'now' })).toBeUndefined()

  await ui.press({ key: 'row:a1' })
  // Output that arrives while the thread is open is seen as it comes.
  said.a1 = 'Fixing the submit button.'
  await tick()
  await ui.press({ key: 'back' })
  expect(saved()[0]!.seenAt).toBeGreaterThanOrEqual(saved()[0]!.outAt!)
  expect(await ui.find({ type: 'Text', text: '•' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'now' })).toBeDefined()

  said.a1 = 'Done.'
  await tick()
  expect(await ui.find({ type: 'Text', text: '•' })).toBeDefined()
})

test('resolved threads fold into one row that opens to a dim line each', async ($, on) => {
  const { tick } = await start($, on, [], [login, { ...login, id: 'a2', description: 'Add a dark theme' }, { ...login, id: 'a3', description: 'Tidy the CSS', status: 'running' }], { a2: 'Added it.' })
  await tick()
  await $.agent.report(report() as any)
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await $.ui.mount(PANE as any)
  expect(await ui.find({ key: 'row:a1' })).toBeUndefined()

  await ui.press({ key: 'resolved' })
  expect(await ui.find({ type: 'Text', text: /^RESOLVED 2 ⌄$/ })).toBeDefined()
  expect((await ui.find({ key: 'row:a2' }))?.props.label).toBe('Add a dark theme')
  // One line: no status line under a resolved thread.
  expect(await ui.find({ type: 'Text', text: 'Added it.' })).toBeUndefined()

  await ui.press({ key: 'row:a2' })
  expect(await ui.find({ key: 'steer' })).toBeDefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: 'resolved' })
  expect(await ui.find({ key: 'row:a2' })).toBeUndefined()
})

test('a thread stored before 0.3.0, with no seen or output time, reads as seen', async ($, on) => {
  const old = { id: 'a1', title: 'Fix the login form', status: 'idle', isResolved: false, line: 'Fixed it.', at: 0 }
  on('state.get', (_: unknown, e: { key: string }, next: any) => (e.key === 'threads' ? { value: { value: [old], version: 1 } } : next(e)))
  await start($, on)
  const ui = await $.ui.mount(PANE as any)
  expect(await ui.find({ type: 'Text', text: 'Fix the login form' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '•' })).toBeUndefined()
})

test('what the person typed in the pane shows as their own words, without the note', async ($, on) => {
  const typedRow = { role: 'user', text: 'From the person, typed into the threads pane:\n\nUse the blue one', toolUses: [] }
  const { tick } = await start($, on, [], [login], {}, [], [], [typedRow])
  await tick()
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  const mine = await ui.find({ type: 'Text', text: 'Use the blue one' })
  expect(mine).toBeDefined()
  expect(mine?.props.dimColor).toBe(false)
  expect(await ui.find({ type: 'Text', text: /From the person/ })).toBeUndefined()
})

test('a resolved thread says how to reopen it, and a message from the pane reopens it', async ($, on) => {
  const sent: any[] = []
  const { tick, saved } = await start($, on, [], [login], {}, sent)
  await tick()
  await $.agent.report(report() as any)
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'resolved' })
  await ui.press({ key: 'row:a1' })
  expect((await ui.find({ key: 'steer' }))?.props.placeholder).toBe('Resolved · message it to reopen')

  await ui.input({ key: 'steer', text: 'Also the signup form' })
  expect(sent).toHaveLength(1)
  expect(saved()[0]!.isResolved).toBe(false)
  expect((await ui.find({ key: 'steer' }))?.props.placeholder).toBe('Message this thread')
})

const todoWrite = (...statuses: string[]) => ({
  role: 'assistant',
  text: '',
  toolUses: [{ tool_use_id: 'td', tool: 'TodoWrite', input: { todos: statuses.map((status, i) => ({ content: `Step ${i}`, status, activeForm: `Doing ${i}` })) } }],
})

test("a thread's latest todo list shows as pips before its status line and in the thread's header", async ($, on) => {
  const more = [todoWrite('pending', 'pending', 'pending', 'pending'), todoWrite('completed', 'completed', 'in_progress', 'pending')]
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'running' }], { a1: 'Reading the form.' }, [], [], more)
  await tick()
  expect(saved()[0]!.steps).toEqual({ done: 2, total: 4 })
  // Once the TodoWrite is older than the rows the poll reads, the pips stay.
  more.length = 0
  await tick()
  expect(saved()[0]!.steps).toEqual({ done: 2, total: 4 })
  const ui = await $.ui.mount(PANE as any)
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(texts.indexOf('●●○○ 2/4')).toBe(texts.indexOf('Reading the form.') - 1)

  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: '●●○○ 2/4' })).toBeDefined()
})

test('a thread with no todo list shows no pips', async ($, on) => {
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'running' }], { a1: 'Reading the form.' })
  await tick()
  expect(saved()[0]!.steps).toBeUndefined()
  const ui = await $.ui.mount(PANE as any)
  expect(await ui.find({ type: 'Text', text: /\d+\/\d+/ })).toBeUndefined()
  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: /\d+\/\d+/ })).toBeUndefined()
})

test('/threads opens the pane with no output', async ($, on) => {
  await start($, on)
  const r: any = await $.command.run({ command: 'threads', args: '', presentation: { columns: 120 } } as any)

  expect(r.text).toBeUndefined()
})

test('an unchanged transcript is not rewritten, and a closed pane stops reading', async ($, on) => {
  const said = { a1: 'Fixed the login form.' }
  const { tick, transcripts } = await start($, on, [], [login], said)
  await tick()
  await $.command.run({ command: 'threads', args: '', presentation: { columns: 120 } } as any)
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  const written = transcripts()

  await tick()
  expect(transcripts()).toBe(written)

  // Docked, then drawn inline: the window got too narrow, so the pane closes itself.
  await ui.unmount()
  await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'inline', isPromptCovered: false } } as any)
  said.a1 = 'Also fixed the signup form.'
  await tick()
  expect(transcripts()).toBe(written)
})

const calls = (...tools: string[]) => ({ role: 'assistant', text: '', toolUses: tools.map((tool, i) => ({ tool_use_id: `c${i}`, tool, input: { file_path: '/w/a.ts' } })) })

test('the thread view folds each run of tool calls into one dim line', async ($, on) => {
  const results = { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'c0', text: 'ok' }] }
  const more: any[] = [results, calls('Grep', 'Edit'), { role: 'assistant', text: 'Fixed the button.', toolUses: [] }, calls('Edit'), results, calls('Edit', 'Edit')]
  const { tick, transcripts } = await start($, on, [], [{ ...login, status: 'running' }], { a1: 'Reading the form.' }, [], [], more)
  await tick()
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  const lines = async () => (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => /^· |\.$|Start on it/.test(t))
  // The stock Read, then a result row that doesn't split the run, then Grep and Edit.
  expect(await lines()).toEqual(['Start on it', 'Reading the form.', '· 3 tool calls', 'Fixed the button.', '· 3 × Edit'])

  // A call added to the last run changes its count, not the transcript's length, and is still redrawn.
  const written = transcripts()
  more.push(calls('Edit'))
  await tick()
  expect(transcripts()).toBe(written + 1)
  expect((await lines()).at(-1)).toBe('· 4 × Edit')

  more.push(calls('Bash'))
  await tick()
  expect((await lines()).at(-1)).toBe('· 5 tool calls')
})

test('a single tool call reads as one call of that tool', async ($, on) => {
  const { tick } = await start($, on, [], [login], { a1: 'Fixed the login form.' })
  await tick()
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: '· 1 × Read' })).toBeDefined()
})

test('blank steer is not sent', async ($, on) => {
  const sent: any[] = []
  const { tick } = await start($, on, [], [login], {}, sent)
  await tick()
  const ui = await $.ui.mount(PANE as any)
  await ui.press({ key: 'row:a1' })
  await ui.input({ key: 'steer', text: '   ' })

  expect(sent).toHaveLength(0)
})

const notice = (task: object | undefined, kind = 'task-notification') => ({
  plugin: 'threads',
  surface: 'terminal',
  component: 'UserMessage',
  props: { text: 'Agent "Fix the login form" completed', origin: { kind }, isExpanded: false, ...(task ? { task } : {}) },
})

test("a thread's report in the main chat gets a header that opens the thread, the row kept", async ($, on) => {
  const { tick, opened } = await start($, on, [], [login])
  await tick()
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile']) {
    const ui = await $.ui.mount({ ...notice({ id: 'a1', status: 'completed' }), surface } as any)
    expect(await ui.find({ type: 'Text', text: '╰ Fix the login form ✓' })).toBeDefined()
    // The engine's own row is drawn under the header.
    expect(((await ui.drawn()) as any).children[1]).toMatchObject({ type: 'engine' })
    await ui.unmount()
  }
  const failed = await $.ui.mount(notice({ id: 'a1', status: 'killed' }) as any)
  expect(await failed.find({ type: 'Text', text: '╰ Fix the login form ✗' })).toBeDefined()
  await failed.unmount()

  const ui = await $.ui.mount(notice({ id: 'a1', status: 'completed' }) as any)
  await ui.press({ key: 'report:a1' })
  expect(opened).toEqual(['threads'])
  const pane = await $.ui.mount(PANE as any)
  expect(await pane.find({ key: 'steer' })).toBeDefined()
})

test('any other row is passed through untouched', async ($, on) => {
  const { tick } = await start($, on, [], [login])
  await tick()
  for (const row of [notice({ id: 'b7', status: 'completed' }), notice(undefined), notice({ id: 'a1' }, 'composer')]) {
    const ui = await $.ui.mount(row as any)
    expect(await ui.drawn()).toMatchObject({ type: 'engine' })
    await ui.unmount()
  }
})

const BAND = {
  plugin: 'threads',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 40, bodyColumns: 80, scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('band shows counts', async ($, on) => {
  const work = (id: string, status: string) => ({ ...login, id, description: `Task ${id}`, status })
  const live = [work('w1', 'running'), work('w2', 'running'), work('w3', 'running'), ...['i1', 'i2', 'i3', 'i4', 'i5'].map(id => work(id, 'completed'))]
  const { tick } = await start($, on, [], live)
  await tick()
  const ui = await $.ui.mount(BAND as any)
  expect(await ui.find({ type: 'Text', text: /⟳ 3 working · 5 idle/ })).toBeDefined()
  await ui.unmount()
})

test('band leaves out a zero count and resolved threads', async ($, on) => {
  const { tick } = await start($, on, [], [login, { ...login, id: 'a2', description: 'Add a dark theme' }])
  await tick()
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await $.ui.mount(BAND as any)
  expect(await ui.find({ type: 'Text', text: /⟳ 1 idle$/ })).toBeDefined()
  await ui.unmount()
})

test('band stays up without open threads', async ($, on) => {
  const { tick } = await start($, on, [], [])
  await tick()
  const ui = await $.ui.mount(BAND as any)
  expect(await ui.find({ type: 'Text', text: /⟳ no open threads$/ })).toBeDefined()
  await ui.unmount()
})

test('no band when off', async ($, on) => {
  const { tick } = await start($, on, [], [login])
  await tick()
  await off($)
  const ui = await $.ui.mount(BAND as any)
  expect(await ui.find({ text: /⟳/ })).toBeUndefined()
  await ui.unmount()
})

// Raises the band's list with rows from these plugins and returns what the engine was handed.
async function stack($: any, on: any, plugins: string[]) {
  let got: any[] = []
  on('ui.render', { component: 'AbovePromptList' }, (_: unknown, e: { props: { rows: any[] } }) => {
    got = e.props.rows
    return { type: 'Box' }
  })
  await start($, on)
  const rows = plugins.map(plugin => ({ plugin, tree: { type: 'Text', children: [plugin] } }))
  await $.ui.render({ ...BAND, component: 'AbovePromptList', requestId: 'band', props: { ...BAND.props, rows } })
  return got.map(r => r.plugin)
}

test('the threads row goes below every third-party band, the rest kept in order', async ($, on) => {
  expect(await stack($, on, ['threads', 'ponytail', 'other'])).toEqual(['ponytail', 'other', 'threads'])
})

test('our bands sit below third-party ones, gitsight then threads, whatever order they arrive in', async ($, on) => {
  expect(await stack($, on, ['threads', 'ponytail', 'gitsight@allegedlyskilled', 'other'])).toEqual(['ponytail', 'other', 'gitsight@allegedlyskilled', 'threads'])
})

test('without a threads row the band is left as it came', async ($, on) => {
  expect(await stack($, on, ['gitsight', 'ponytail'])).toEqual(['gitsight', 'ponytail'])
})

test('orderBands is idempotent, drops nothing, and leaves a list with none of ours alone', () => {
  const rows = (names: string[]) => names.map(plugin => ({ plugin }))
  const names = (rs: { plugin: string }[]) => rs.map(r => r.plugin)
  for (const input of [['threads', 'gitsight', 'ponytail'], ['gitsight', 'a', 'threads', 'b'], ['a', 'b']]) {
    const once = orderBands(rows(input))
    expect(names(once).slice().sort()).toEqual(input.slice().sort())
    expect(names(orderBands(once))).toEqual(names(once))
  }
  expect(names(orderBands(rows(['threads', 'gitsight', 'ponytail'])))).toEqual(['ponytail', 'gitsight', 'threads'])
  expect(names(orderBands(rows(['b', 'a'])))).toEqual(['b', 'a'])
})
