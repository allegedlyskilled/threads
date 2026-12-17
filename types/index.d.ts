export type Group = 'working' | 'idle' | 'resolved'

export type Thread = {
  id: string
  title: string
  name?: string
  status: 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'
  isResolved: boolean
  line: string
  at: number
  // When the poll last saw the status line change, and when the person last had the thread open.
  // Threads stored before 0.3.0 have neither, and read as seen.
  outAt?: number
  seenAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    threads: {
      isOn: boolean
      threads: Thread[]
      picked: string | null
      transcript: { role: 'user' | 'assistant'; text: string }[]
      draft: string
      showResolved: boolean
    }
  }
}
