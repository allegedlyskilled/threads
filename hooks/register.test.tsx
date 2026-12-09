import { expect, test } from 'claude-code/testing'

import { COORDINATOR } from './model'

// Stubs the engine under the mod's hooks; `reached` collects the tool calls that got past them.
async function start($: any, on: any, reached: any[] = []) {
  on('command.register', () => ({ value: { command: 'threads' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: unknown, e: { text: string; context?: string[] }) => ({ text: e.text, context: e.context }))
  on('tool.call', (_: unknown, e: unknown) => {
    reached.push(e)
    return { result: {} }
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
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

test('main-loop writes are denied', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  for (const call of [
    { tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' },
    { tool: 'Write', file_path: '/w/a.ts', content: 'x' },
    { tool: 'NotebookEdit', notebook_path: '/w/a.ipynb', new_source: 'x' },
    { tool: 'Bash', command: 'ls' },
    { tool: 'PowerShell', command: 'Get-ChildItem' },
  ]) {
    const r: any = await $.tool.call(call as any)
    expect(r.deny).toMatch(/^threads:/)
  }
  expect(reached).toHaveLength(0)
})

test('threads and read-only tools pass', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' } as any)
  await $.tool.call({ tool: 'Grep', pattern: 'x' } as any)
  await $.tool.call({ tool: 'Agent', description: 'Fix the login form', prompt: 'Fix it', run_in_background: true } as any)
  await $.tool.call({ tool: 'SendMessage', to: 'a', message: 'Also the signup form' } as any)

  expect(reached.map(c => c.tool)).toEqual(['Bash', 'Read', 'Grep', 'Agent', 'SendMessage'])
})

test('off lifts the block', async ($, on) => {
  const reached: any[] = []
  await start($, on, reached)
  await off($)
  const r: any = await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } as any)

  expect(r.deny).toBeUndefined()
  expect(reached.map(c => c.tool)).toEqual(['Edit'])
})
