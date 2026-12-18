import { expect, mock, test } from 'claude-code/testing'

import type { Thread } from '../types'
import { COORDINATOR, STRICT } from './model'
import { orderBands, stepTab } from './register'

// Stubs the engine under the mod's hooks; `reached` collects the tool calls that got past them.
// `live` is what agent.list answers; `said` maps an agent id to its last assistant text.
// `tick()` runs one 2 s poll; `saved()` is the threads atom as last written; `sent` collects session.send calls.
// `transcripts()` counts transcript writes; `spawned` collects agent.spawn calls as they reach the engine.
// `opened` and `placements` record ui.open calls; `focused` the keys ui.focus was asked for.
// `more` is read after each thread's stock rows; `stored` is the plugin's $.store.
async function start($: any, on: any, reached: any[] = [], live: any[] = [], said: Record<string, string> = {}, sent: any[] = [], spawned: any[] = [], more: any[] = [], stored: Record<string, unknown> = {}) {
  const clock = mock.clock(on)
  on('store.get', (_: unknown, e: { key: string }) => ({ value: stored[e.key] }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => {
    stored[e.key] = e.value
    return { value: undefined }
  })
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
  const placements: (string | undefined)[] = []
  on('ui.open', (_: unknown, e: { id: string; placement?: string }) => {
    opened.push(e.id)
    placements.push(e.placement)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  const focused: string[] = []
  // `plugin: '*'`: a hook that names no plugin doesn't hear the focus land on another plugin's element.
  on('ui.focus', { plugin: '*' }, (_: unknown, e: { element?: string }) => {
    if (e.element) focused.push(e.element)
    return {}
  })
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
  return { tick: () => clock.advance(2000), saved: () => threads, transcripts: () => transcripts, opened, placements, focused }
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

// Opens the pane as /threads does, on the Threads tab, then draws it.
async function pane($: any, props: object = {}) {
  await $.command.run({ command: 'threads', args: '', presentation: { columns: 120 } } as any)
  return $.ui.mount({ ...PANE, props: { ...PANE.props, ...props } } as any)
}
const tabTexts = async (ui: any) => (await ui.findAll({ type: 'Text', text: /^ .+ $/ })).map((t: any) => t.text.trim())

test('the pane has two tabs, Threads with the open count and Settings; the open one is marked', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }, { ...login, id: 'a2', description: 'Add a dark theme' }, { ...login, id: 'a3', description: 'Tidy the CSS' }])
  await tick()
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await pane($)

  expect(await tabTexts(ui)).toEqual(['≡ Threads 2', '⚙ Settings'])
  const open = await ui.find({ type: 'Text', text: ' ≡ Threads 2 ' })
  expect(open?.props.backgroundColor).toBe('permission')
  expect(open?.props.bold).toBe(true)
  expect(await ui.find({ type: 'Text', text: '←→ tabs · ↑↓ move · enter open · esc close' })).toBeDefined()
})

test('the Threads tab groups every thread under a dim title ruled to the edge', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }, { ...login, id: 'a2', description: 'Add a dark theme' }])
  await tick()
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await pane($)

  const working = await ui.find({ type: 'Text', text: /^WORKING 1 ─+$/ })
  expect(working?.props.dimColor).toBe(true)
  // bodyColumns 80: the title and its rule fill 76 columns, as gitsight's sections do.
  expect(working?.text).toHaveLength(76)
  // Resolved ends its rule with the toggle, leaving it a column and a gap.
  expect((await ui.find({ type: 'Text', text: /^RESOLVED 1 ─+$/ }))?.text).toHaveLength(74)
  expect((await ui.find({ key: 'resolved' }))?.text).toMatch(/^RESOLVED 1 ─+ ›$/)
  expect(await ui.find({ text: /^IDLE/ })).toBeUndefined()
})

test('the tab row drops icons, then words but the open one, as the pane narrows', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }])
  await tick()
  const ui = await pane($, { bodyColumns: 26 })
  expect(await tabTexts(ui)).toEqual(['Threads 1', 'Settings'])
  await ui.unmount()
  expect(await tabTexts(await pane($, { bodyColumns: 20 }))).toEqual(['Threads 1', '⚙'])
})

// A test can't raise ui.key for a Pane, so the step ←→ take is tested on its own.
test('←→ step to the other tab, either way', () => {
  expect(stepTab('threads', 1)).toBe('settings')
  expect(stepTab('settings', 1)).toBe('threads')
  expect(stepTab('threads', -1)).toBe('settings')
})

test('Settings takes the focus to its first row; Threads to its first thread, or its own button with none', async ($, on) => {
  const { tick, focused } = await start($, on, [], [{ ...login, status: 'running' }])
  await tick()
  const ui = await pane($)
  expect(focused.at(-1)).toBe('row:a1')

  await ui.press({ key: 'tab-settings' })
  expect(focused.at(-1)).toBe('set:on')
  expect(await ui.find({ type: 'Text', text: '←→ tabs · ↑↓ move · enter toggle · esc close' })).toBeDefined()
  await ui.press({ key: 'tab-threads' })
  expect(focused.at(-1)).toBe('row:a1')
})

test('with no threads the Threads tab says how one starts', async ($, on) => {
  const { focused } = await start($, on)
  const ui = await pane($)
  expect(await ui.find({ type: 'Text', text: 'No threads yet. Work you ask for starts one.' })).toBeDefined()
  expect(focused.at(-1)).toBe('tab-threads')
})

for (const old of ['working', 'idle', 'resolved', 'changes'])
  test(`a tab name stored by an older version (${old}) falls back to Threads`, async ($, on) => {
    on('state.get', (_: unknown, e: { key: string }, next: any) => (e.key === 'tab' ? { value: { value: old, version: 1 } } : next(e)))
    const { tick } = await start($, on, [], [{ ...login, status: 'running' }])
    await tick()
    const ui = await $.ui.mount(PANE as any)
    expect(await ui.find({ type: 'Text', text: ' ≡ Threads 1 ' })).toBeDefined()
    expect(await ui.find({ key: 'row:a1' })).toBeDefined()
  })

test('/threads opens on the Threads tab, whatever tab was open last', async ($, on) => {
  const { tick } = await start($, on, [], [login])
  await tick()
  let ui = await pane($)
  await ui.press({ key: 'tab-settings' })
  await ui.unmount()
  ui = await pane($)
  expect(await ui.find({ type: 'Text', text: ' ≡ Threads 1 ' })).toMatchObject({ props: { backgroundColor: 'permission' } })
  expect(await ui.find({ key: 'row:a1' })).toBeDefined()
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
    await ui.press({ key: 'tab-settings' })
    await ui.drawn()
    await ui.press({ key: 'tab-threads' })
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
  const ui = await pane($)
  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: /Start on it/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Fixed the login form\./ })).toBeDefined()

  await ui.input({ key: 'steer', text: 'Use the blue one' })
  expect(sent).toHaveLength(1)
  // The engine hands session.send hooks `{ agentId }` spelled as the id string.
  expect(sent[0].to).toBe('a1')
  expect(sent[0].text).toMatch(/Use the blue one$/)
})

test('the thread view resolves and reopens, and Back returns to the row it came from', async ($, on) => {
  const { tick, saved, focused } = await start($, on, [], [login])
  await tick()
  const ui = await pane($)
  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: '[‹ Back]' })).toMatchObject({ props: { bold: true, color: 'permission' } })
  expect((await ui.find({ key: 'resolve' }))?.text).toBe('[✓ Resolve]')
  await ui.press({ key: 'resolve' })
  expect(saved()[0]!.isResolved).toBe(true)
  expect((await ui.find({ key: 'resolve' }))?.text).toBe('[↺ Reopen]')

  // Resolved meanwhile, and the group is folded: its toggle takes the focus.
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /^RESOLVED 1 ─+$/ })).toBeDefined()
  expect(focused.at(-1)).toBe('resolved')

  await ui.press({ key: 'resolved' })
  await ui.press({ key: 'row:a1' })
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: ' ≡ Threads 0 ' })).toMatchObject({ props: { backgroundColor: 'permission' } })
  expect(focused.at(-1)).toBe('row:a1')
})

test('working is drawn in the selection color, as gitsight marks what is on; amber is kept for what needs the person', async ($, on) => {
  const { tick } = await start($, on, [], [{ ...login, status: 'running' }], { a1: 'Reading the form.' })
  await tick()
  const ui = await pane($)
  const mark = await ui.find({ type: 'Text', text: /^●$/ })
  expect(mark?.props.color).toBe('permission')
  expect(await ui.find({ type: 'Text', text: '•' })).toMatchObject({ props: { color: 'suggestion' } })
})

test('new output shows a dot in place of the age until the thread is opened', async ($, on) => {
  const said = { a1: 'Reading the form.' }
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'running' }], said)
  await tick()
  const ui = await pane($)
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

test('resolved threads fold into one group that opens to a dim line each', async ($, on) => {
  const { tick } = await start($, on, [], [login, { ...login, id: 'a2', description: 'Add a dark theme' }, { ...login, id: 'a3', description: 'Tidy the CSS', status: 'running' }], { a2: 'Added it.' })
  await tick()
  await $.agent.report(report() as any)
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await pane($)
  expect(await ui.find({ key: 'row:a1' })).toBeUndefined()
  expect(await ui.find({ key: 'row:a3' })).toBeDefined()

  await ui.press({ key: 'resolved' })
  expect((await ui.find({ key: 'resolved' }))?.text).toMatch(/ ⌄$/)
  expect((await ui.find({ key: 'row:a2' }))?.props.label).toBe('Add a dark theme')
  expect(await ui.find({ type: 'Text', text: 'Add a dark theme' })).toMatchObject({ props: { dimColor: true } })
  // One line: no status line under a resolved thread, and its age rather than a dot.
  expect(await ui.find({ type: 'Text', text: 'Added it.' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^•$/ })).toBeUndefined()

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
  const ui = await pane($)
  expect(await ui.find({ type: 'Text', text: 'Fix the login form' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '•' })).toBeUndefined()
})

test('what the person typed in the pane shows as their own words, without the note', async ($, on) => {
  const typedRow = { role: 'user', text: 'From the person, typed into the threads pane:\n\nUse the blue one', toolUses: [] }
  const { tick } = await start($, on, [], [login], {}, [], [], [typedRow])
  await tick()
  const ui = await pane($)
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
  const ui = await pane($)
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
  const ui = await pane($)
  const texts = (await ui.findAll({ type: 'Text' })).map((t: { text: string }) => t.text)
  expect(texts.indexOf('●●○○ 2/4')).toBe(texts.indexOf('Reading the form.') - 1)

  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: '●●○○ 2/4' })).toBeDefined()
})

test('a thread with no todo list shows no pips', async ($, on) => {
  const { tick, saved } = await start($, on, [], [{ ...login, status: 'running' }], { a1: 'Reading the form.' })
  await tick()
  expect(saved()[0]!.steps).toBeUndefined()
  const ui = await pane($)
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
  const ui = await pane($)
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
  const ui = await pane($)
  await ui.press({ key: 'row:a1' })
  const lines = async () => (await ui.findAll({ type: 'Text' })).map((t: { text: string }) => t.text).filter((t: string) => /^· |\.$|Start on it/.test(t))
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
  const ui = await pane($)
  await ui.press({ key: 'row:a1' })
  expect(await ui.find({ type: 'Text', text: '· 1 × Read' })).toBeDefined()
})

test('blank steer is not sent', async ($, on) => {
  const sent: any[] = []
  const { tick } = await start($, on, [], [login], {}, sent)
  await tick()
  const ui = await pane($)
  await ui.press({ key: 'row:a1' })
  await ui.input({ key: 'steer', text: '   ' })

  expect(sent).toHaveLength(0)
})

const steerBox = async (ui: any) => (await ui.findAll({ type: 'Box' })).find((b: any) => b.props.borderStyle === 'round')

// Opening a thread puts the ring in the box. The ring leaving it by the person's keys reaches the
// ui.focus hook, which a test can't raise for a Pane.
test('the steer box has a round border in the selection color while it has the focus', async ($, on) => {
  const { tick } = await start($, on, [], [login])
  await tick()
  const ui = await pane($)
  await ui.press({ key: 'row:a1' })
  expect((await steerBox(ui))?.props).toMatchObject({ borderColor: 'permission', borderDimColor: false })

  await ui.press({ key: 'back' })
  await ui.press({ key: 'row:a1' })
  expect((await steerBox(ui))?.props.borderColor).toBe('permission')
})

test('the thread view hints at its keys; full screen, Esc closes rather than going back', async ($, on) => {
  const { tick } = await start($, on, [], [login])
  await tick()
  const docked = await pane($)
  await docked.press({ key: 'row:a1' })
  expect(await docked.find({ type: 'Text', text: 'enter send · esc back' })).toBeDefined()
  await docked.unmount()

  const full = await pane($, { placement: 'full' })
  await full.press({ key: 'row:a1' })
  expect(await full.find({ type: 'Text', text: 'enter send · esc close' })).toBeDefined()
  expect(await full.find({ key: 'full' })).toBeUndefined()
})

test('inline, the footer offers full screen, which keeps the open thread and what was typed', async ($, on) => {
  const { tick, placements } = await start($, on, [], [login])
  await tick()
  const ui = await pane($, { placement: 'inline', isPromptCovered: false })
  expect(await ui.find({ type: 'Text', text: '[⤢ Full screen]' })).toMatchObject({ props: { bold: true, color: 'permission' } })
  await ui.press({ key: 'row:a1' })
  await ui.input({ key: 'steer', text: 'Use the blue', kind: 'change' })

  await ui.press({ key: 'full' })
  expect(placements.at(-1)).toBe('full')
  expect((await ui.find({ key: 'steer' }))?.props.value).toBe('Use the blue')
})

const settingsTab = async ($: any) => {
  const ui = await pane($)
  await ui.press({ key: 'tab-settings' })
  return ui
}

test('Settings lists each setting: what is on bold in the selection color, a dim line under each', async ($, on) => {
  await start($, on)
  const ui = await settingsTab($)
  expect(await ui.find({ type: 'Text', text: '● Threads on' })).toMatchObject({ props: { bold: true, color: 'permission' } })
  expect(await ui.find({ type: 'Text', text: '● Run agents in the background' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '● Mark threads resolved when they report' })).toBeDefined()
  expect((await ui.find({ key: 'set:isStrict' }))?.text).toBe('○ Strict: keep changes out of the main chat')
  expect((await ui.find({ key: 'set:isWorktree' }))?.props.dimColor).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^ {2}Each new thread works in a git worktree/ })).toMatchObject({ props: { dimColor: true } })
})

test('the Threads on row is the /threads switch', async ($, on) => {
  await start($, on)
  const ui = await settingsTab($)
  await ui.press({ key: 'set:on' })
  const r: any = await $.prompt.submit(typed('Add a dark theme') as any)
  expect(r.context ?? []).not.toContain(COORDINATOR)
  expect((await ui.find({ key: 'set:on' }))?.text).toBe('○ Threads on')
  await $.command.run({ command: 'threads', args: 'on' } as any)
  expect(await ui.find({ type: 'Text', text: '● Threads on' })).toBeDefined()
})

test('background off: agents the main chat starts run as asked', async ($, on) => {
  const spawned: any[] = []
  await start($, on, [], [], {}, [], spawned)
  const ui = await settingsTab($)
  await ui.press({ key: 'set:isBackground' })
  await $.agent.spawn(spawn() as any)
  expect(spawned.map(s => s.background)).toEqual([false])
})

test('auto-resolve off: a finished report leaves its thread idle', async ($, on) => {
  const { tick, saved } = await start($, on, [], [login])
  await tick()
  const ui = await settingsTab($)
  await ui.press({ key: 'set:isAutoResolve' })
  await $.agent.report(report() as any)
  expect(saved()[0]!.isResolved).toBe(false)
})

test('strict turned on in Settings denies main-loop changes and says so in the routing note', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  const ui = await settingsTab($)
  await ui.press({ key: 'set:isStrict' })
  const r: any = await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } as any)
  expect(r.text).toMatch(/threads: strict mode/)
  expect(reached).toHaveLength(0)
  expect((await $.prompt.submit(typed('Fix the typo') as any) as any).context).toContain(`${COORDINATOR}\n${STRICT}`)

  await ui.press({ key: 'set:isStrict' })
  await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } as any)
  expect(reached.map(c => c.tool)).toEqual(['Edit'])
})

test('strict from /config can be turned off in Settings', strict, async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  const ui = await settingsTab($)
  expect(await ui.find({ type: 'Text', text: '● Strict: keep changes out of the main chat' })).toBeDefined()
  await ui.press({ key: 'set:isStrict' })
  await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } as any)
  expect(reached.map(c => c.tool)).toEqual(['Edit'])
})

// The plugin's data folder, its manifest and the files written there, by path.
function disk(on: any) {
  const files: Record<string, string> = {}
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', () => ({ value: '{"version":"9.9.9"}' }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files[e.path] = e.text
    return { value: undefined }
  })
  return files
}

test('local telemetry, once on, writes hook timings and outcomes to the data folder, and no prompt text', async ($, on) => {
  const files = disk(on)
  await start($, on)
  const ui = await settingsTab($)
  await ui.press({ key: 'set:isTelemetry' })
  await $.prompt.submit(typed('Fix the secret login form') as any)
  await ui.press({ key: 'set:isTelemetry' })

  const [path, text] = Object.entries(files)[0]!
  expect(path).toMatch(/^\/data\/telemetry\/.+\.jsonl$/)
  const lines = text.trim().split('\n').map(l => JSON.parse(l))
  expect(lines[0]).toMatchObject({ ev: 'telemetry.on', version: '9.9.9' })
  expect(lines.find(l => l.ev === 'prompt.submit')?.ms).toBeGreaterThanOrEqual(0)
  expect(lines.find(l => l.ev === 'setting')).toMatchObject({ key: 'isTelemetry', value: false })
  expect(lines.at(-1)).toMatchObject({ ev: 'totals' })
  expect(lines.at(-1).hooks['prompt.submit'].n).toBe(1)
  expect(text).not.toMatch(/secret/)
})

test('local telemetry is off by default and writes nothing', async ($, on) => {
  const files = disk(on)
  const { tick } = await start($, on)
  await $.prompt.submit(typed('Fix the login form') as any)
  await tick()
  await tick()
  await tick()
  expect(files).toEqual({})
})

const unreadable = (on: any) =>
  on('state.get', (_: unknown, e: { key: string }, next: any) => {
    if (e.key === 'settings') throw new Error('state unreadable')
    return next(e)
  })

test('when the settings cannot be read, strict from /config still denies', strict, async ($, on) => {
  unreadable(on)
  const reached: any[] = []
  await start($, on, reached)
  const r: any = await $.tool.check({ tool: 'Bash', input: { command: 'rm a.ts' } } as any)
  expect(r.decision).toBe('deny')
})

test('when the settings cannot be read and /config left strict off, changes pass', async ($, on) => {
  unreadable(on)
  await start($, on)
  const r: any = await $.tool.check({ tool: 'Bash', input: { command: 'rm a.ts' } } as any)
  expect(r.decision).toBe('allow')
})

test('worktree turned on in Settings gives a main-chat agent a worktree', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  const ui = await settingsTab($)
  await ui.press({ key: 'set:isWorktree' })
  await $.tool.call({ tool: 'Agent', description: 'Fix the login form', prompt: 'Fix it' } as any)
  expect(reached[0].isolation).toBe('worktree')
})

test('a setting is kept in the store only while it differs from /config, and read back next session', async ($, on) => {
  const stored: Record<string, unknown> = { settings: { isAutoResolve: false } }
  const { tick, saved } = await start($, on, [], [login], {}, [], [], [], stored)
  await tick()
  await $.agent.report(report() as any)
  expect(saved()[0]!.isResolved).toBe(false)

  const ui = await settingsTab($)
  await ui.press({ key: 'set:isWorktree' })
  expect(stored.settings).toEqual({ isAutoResolve: false, isWorktree: true })
  await ui.press({ key: 'set:isWorktree' })
  await ui.press({ key: 'set:isAutoResolve' })
  expect(stored.settings).toEqual({})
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

// The band as shown, in order: each Text, and each Button drawn from its label alone (one holding a
// Text is found again as that Text, so it is skipped).
async function bandText(ui: any) {
  const nodes = (await ui.findAll({})).filter((n: any) => n.type === 'Text' || n.type === 'Button')
  return nodes.filter((n: any, i: number) => n.type === 'Text' || nodes[i + 1]?.type !== 'Text' || nodes[i + 1].text !== n.text).map((n: any) => n.text)
}

test('band is a dim rule over one row: the name, then each count its own button', async ($, on) => {
  const work = (id: string, status: string) => ({ ...login, id, description: `Task ${id}`, status })
  const live = [work('w1', 'running'), work('w2', 'running'), work('w3', 'running'), ...['i1', 'i2', 'i3', 'i4', 'i5'].map(id => work(id, 'completed'))]
  const { tick } = await start($, on, [], live)
  await tick()
  const ui = await $.ui.mount(BAND as any)
  const texts = await bandText(ui)
  expect(texts[0]).toMatch(/^─{90}$/)
  expect(texts.slice(1)).toEqual(['⟳ threads', '  ·  ', '3 working', '  ·  ', '5 idle'])
  expect(await ui.find({ type: 'Text', text: '⟳ threads' })).toMatchObject({ props: { bold: true } })
  expect(await ui.find({ key: 'new' })).toBeUndefined()
  await ui.unmount()
})

test('each count opens the pane on its tab, at its first row', async ($, on) => {
  const live = [{ ...login, status: 'running' }, { ...login, id: 'a2', description: 'Add a dark theme' }]
  const { tick, focused, placements } = await start($, on, [], live)
  await tick()
  const ui = await $.ui.mount(BAND as any)
  await ui.press({ key: 'idle' })
  expect(focused.at(-1)).toBe('row:a2')
  await ui.press({ key: 'working' })
  expect(focused.at(-1)).toBe('row:a1')
  // Under 110 columns there's no room to dock, so the pane opens full screen.
  expect(placements).toEqual(['full', 'full'])
  const wide = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: 140 } } as any)
  await wide.press({ key: 'threads' })
  expect(placements.at(-1)).toBeUndefined()
  expect(focused.at(-1)).toBe('row:a1')
})

test('band leaves out a zero count and resolved threads', async ($, on) => {
  const { tick } = await start($, on, [], [login, { ...login, id: 'a2', description: 'Add a dark theme' }])
  await tick()
  await $.agent.report(report({ agentId: 'a2' }) as any)
  const ui = await $.ui.mount(BAND as any)
  expect((await bandText(ui)).slice(1)).toEqual(['⟳ threads', '  ·  ', '1 idle'])
  await ui.unmount()
})

test('band stays up without open threads', async ($, on) => {
  const { tick } = await start($, on, [], [])
  await tick()
  const ui = await $.ui.mount(BAND as any)
  expect((await bandText(ui)).slice(1)).toEqual(['⟳ threads', '  ·  ', 'no open threads'])
  expect(await ui.find({ type: 'Text', text: 'no open threads' })).toMatchObject({ props: { dimColor: true } })
  await ui.unmount()
})

test('new output in an open thread puts a button on the right that opens that thread; finished ones are not counted', async ($, on) => {
  const live = [{ ...login, status: 'running' }, { ...login, id: 'a2', description: 'Add a dark theme' }, { ...login, id: 'a3', description: 'Tidy the CSS' }]
  const { tick } = await start($, on, [], live, { a1: 'Reading the form.', a2: 'Added it.', a3: 'Tidied it.' })
  await tick()
  // a3 reports and resolves: its output reached the main chat, so it isn't new here.
  await $.agent.report(report({ agentId: 'a3' }) as any)
  const ui = await $.ui.mount(BAND as any)
  expect((await ui.find({ key: 'new' }))?.props.label).toBe('• 2 new')

  await ui.press({ key: 'new' })
  const p = await $.ui.mount(PANE as any)
  expect(await p.find({ key: 'steer' })).toBeDefined()
  expect(await p.find({ type: 'Text', text: 'Fix the login form' })).toBeDefined()
  expect((await ui.find({ key: 'new' }))?.props.label).toBe('• 1 new')
  await ui.press({ key: 'new' })
  expect(await ui.find({ key: 'new' })).toBeUndefined()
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
