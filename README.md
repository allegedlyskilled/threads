# threads

A Claude Code mod that keeps the main chat free. The main chat hands each piece of work to a background thread, so you can ask for the next thing while the last one is still running. A `/threads` pane shows what is working, idle and resolved, and lets you open a thread and talk to it.

## Install

```
/plugin marketplace add allegedlyskilled/marketplace
/plugin install threads@allegedlyskilled
```

## How routing works

On each prompt you type, threads adds a short instruction for Claude: route the work to a background agent instead of doing it in the main chat. Ask for two unrelated things ("Fix the login form", "Add a dark theme") and you get two threads. A follow-up on something a thread already handles goes to that thread, not a new one.

Every agent the main chat starts runs in the background, whether or not Claude asked for that, so the chat is never held up waiting for one. A thread is resolved on its own once its report reaches the main chat. A run that failed or was stopped stays idle, so you can look at it. The pane's Resolve button resolves or reopens a thread by hand, and if you message a resolved thread again, by its id or name, it reopens. Slash commands and notes you don't see are left as they are.

## The write block

While threads is on, the main chat can't change anything itself. Edit, Write, NotebookEdit, Bash and PowerShell are denied there, and Claude is told to start a thread instead. Threads themselves are not blocked, and neither are read-only tools. If threads can't tell whether it is on, the block stays in place.

`/threads off` turns the routing and the block off, so the main chat works on its own again. `/threads on` turns them back on. The setting lasts for the session.

## The band

The band above the prompt shows a count of your threads, such as `⟳ 3 working · 5 idle`. A count of zero is left out, resolved threads aren't counted, and with no threads (or with threads off) the band is hidden. Press it to open the pane.

## The pane

`/threads` opens the pane. It docks beside the transcript when the terminal is at least 110 columns wide, and opens full screen when it's narrower.

- **List**: threads grouped as Working, Idle and Resolved, newest first, each with its latest status line and age.
- **Thread**: what you and the thread have said, a Resolve or Reopen button, and a box to send it a message. A message you send there goes straight to the thread, so you can steer work that is under way.

Docked, Escape goes back from a thread to the list, and closes the pane from the list. Full screen, Escape closes the pane; use Back to return to the list.

## Limits

- Threads share your working folder. Two threads editing the same file can collide, so give them separate pieces of work.
- Threads end with the session. They are not saved or restored.
- Permission prompts are shared. A thread that needs a permission asks in the main chat.
- The write block covers Edit, Write, NotebookEdit, Bash and PowerShell only. MCP tools that write are not blocked in the main chat.
- `/threads on` and `/threads off` last for the session. A new session starts with threads on.

## Tests

```
claude plugin test threads
```

## License

GPL-3.0, see LICENSE.
