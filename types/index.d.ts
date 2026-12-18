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
  // From the thread's latest TodoWrite. Absent, or a total of 0, is no todos; threads stored before 0.4.0 have none.
  steps?: Steps
}

export type Steps = { done: number; total: number }

// One line of the open thread's transcript: something said, or a run of tool calls folded into a count
// (with the tool's name when they were all one tool). Transcripts stored before 0.4.0 hold only the first kind.
export type Said = { role: 'user' | 'assistant'; text: string } | { role: 'tools'; count: number; tool?: string }

// The pane's tabs: every thread, and Settings.
export type Tab = 'threads' | 'settings'

// What the Settings tab sets. Kept across sessions in $.store, only where it differs from /config.
export type Prefs = { isBackground: boolean; isAutoResolve: boolean; isStrict: boolean; isWorktree: boolean; isTelemetry: boolean }

declare module 'claude-code' {
  interface PluginState {
    threads: {
      isOn: boolean
      threads: Thread[]
      picked: string | null
      transcript: Said[]
      draft: string
      // A tab name stored by an older version (0.5.0 had one per group) reads as Threads.
      tab: Tab
      showResolved: boolean
      settings: Partial<Prefs>
      isSteering: boolean
    }
  }
}
