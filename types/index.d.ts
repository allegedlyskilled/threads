export type Group = 'working' | 'idle' | 'resolved'

export type Thread = {
  id: string
  title: string
  name?: string
  status: 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'
  isResolved: boolean
  line: string
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    threads: {
      isOn: boolean
      threads: Thread[]
      picked: string | null
      transcript: { role: 'user' | 'assistant'; text: string }[]
      draft: string
    }
  }
}
