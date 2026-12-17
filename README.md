# threads

A Claude Code mod that keeps the main chat free. The main chat hands longer work to background threads, so you can ask for the next thing while the last one is still running. A `/threads` pane shows what is working, idle and resolved, and lets you open a thread and talk to it.

## Install

```
/plugin marketplace add allegedlyskilled/marketplace
/plugin install threads@allegedlyskilled
```

## How routing works

On each prompt you type, threads adds a short note for Claude. It says the main chat can answer and act itself, start a background thread, or message a thread that is already on a task, and that threads suit longer or parallel work. Which one fits a given message is left to Claude: a question or a one-word fix usually gets done in the chat, and two unrelated features ("Fix the login form", "Add a dark theme") usually become two threads. A follow-up on something a thread already handles goes to that thread, not a new one.

Every agent the main chat starts runs in the background, whether or not Claude asked for that, so the chat is never held up waiting for one. A thread is resolved on its own once its report reaches the main chat. A run that failed or was stopped stays idle, so you can look at it. The pane's Resolve button resolves or reopens a thread by hand, and if you message a resolved thread again, by its id or name, it reopens. Slash commands and notes you don't see are left as they are.

## Strict mode

By default the main chat can edit files and run commands like it always does. Turn on the plugin's **Strict** setting in `/config` to keep all changes in threads. In strict mode the main chat can only make calls that its tool marks read-only, such as Read, Grep or a read-only shell command, plus the tools it needs to run threads and talk to you (Agent, SendMessage, TaskStop, ToolSearch, AskUserQuestion, its task list, Skill and plan mode). Anything else is denied there, MCP tools included, and Claude is told to start a thread instead. Threads themselves are not blocked. If threads can't tell whether it is on, the block stays in place.

`/threads off` turns the routing note, the background start, the worktree setting and the strict block off, so you get plain Claude Code. `/threads on` turns them back on. That switch lasts for the session, and the prompt box suggests `on` and `off` as you type the command.

## A worktree per thread

Turn on the **Worktree per thread** setting in `/config` and each agent the main chat starts runs in a git worktree of its own, so two threads can't collide on a file. The catch is that their edits land in separate worktrees on separate branches, and you merge them back yourself. It needs a git repository and is off by default. Forks, and agents that already ask for an isolation of their own, are left as they are.

## The band

The band above the prompt shows a count of your threads, such as `⟳ 3 working · 5 idle`. A count of zero is left out and resolved threads aren't counted. While threads is on the band stays up, reading `⟳ no open threads` when nothing is working or idle; with threads off it is hidden. Press it to open the pane. When other plugins draw bands too, theirs keep their order at the top, and the bands from this marketplace sit below them with gitsight first and threads last, nearest the prompt.

## The pane

`/threads` opens the pane. It docks beside the transcript when the terminal is at least 110 columns wide, and opens full screen when it's narrower.

- **List**: threads grouped as Working and Idle, newest first, each with its latest status line and age. A thread that keeps a todo list shows its progress before the status line, such as `●●○○ 2/4`, taken from its latest TodoWrite. A working thread's `●` is in the accent color. A thread with new output since you last opened it shows a `•` in place of its age. Resolved threads fold into one `RESOLVED 3 ›` row; press it to show them, one dim line each.
- **Thread**: the todo progress under its title, what you and the thread have said, with each run of tool calls between messages folded into one dim line (`· 6 tool calls`, or `· 3 × Edit` when they were all one tool), a Resolve or Reopen button, and a box to send it a message. A message you send there goes straight to the thread, so you can steer work that is under way, and it shows as your own words. Messaging a resolved thread from there reopens it.

Docked, Escape goes back from a thread to the list, and closes the pane from the list. Full screen, Escape closes the pane; use Back to return to the list.

## Reports in the main chat

When a thread reports back, its report in the main chat gets a dim line on top naming the thread, such as `╰ Fix the login form ✓`, or `✗` when the run failed or was stopped. Press it to open that thread in the pane. The report itself is left as it is, and so is what Claude reads.

## Limits

- Unless the worktree setting is on, threads share your working folder. Two threads editing the same file can collide, so give them separate pieces of work.
- Threads end with the session. They are not saved or restored.
- Permission prompts are shared. A thread that needs a permission asks in the main chat.
- Strict mode trusts each tool's own word on being read-only. A tool that doesn't say, such as one another plugin registers, is blocked in the main chat even if it only reads.
- `/threads on` and `/threads off` last for the session. A new session starts with threads on.

## Tests

```
claude plugin test threads
```

## License

GPL-3.0, see LICENSE.
