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

By default the main chat can edit files and run commands like it always does. Turn on the plugin's **Strict** setting in `/config`, or in the pane's Settings tab, to keep all changes in threads. In strict mode the main chat can only make calls that its tool marks read-only, such as Read, Grep or a read-only shell command, plus the tools it needs to run threads and talk to you (Agent, SendMessage, TaskStop, ToolSearch, AskUserQuestion, its task list, Skill and plan mode). Anything else is denied there, MCP tools included, and Claude is told to start a thread instead. Threads themselves are not blocked. If threads can't read its settings and `/config` has Strict on, the block stays in place.

`/threads off` turns the routing note, the background start, the worktree setting and the strict block off, so you get plain Claude Code. `/threads on` turns them back on. That switch lasts for the session, and the prompt box suggests `on` and `off` as you type the command.

## A worktree per thread

Turn on the **Worktree per thread** setting in `/config`, or the worktree row in the pane's Settings tab, and each agent the main chat starts runs in a git worktree of its own, so two threads can't collide on a file. The catch is that their edits land in separate worktrees on separate branches, and you merge them back yourself. It needs a git repository and is off by default. Forks, and agents that already ask for an isolation of their own, are left as they are.

## The band

The band above the prompt looks like gitsight's: a dim rule, then one row.

```
──────────────────────────────────────────────────────────────
⟳ threads  ·  3 working  ·  5 idle                      • 2 new
```

Each part is its own button. `⟳ threads` opens the pane, and `3 working` or `5 idle` opens it at the first thread in that group. A count of zero is left out and resolved threads aren't counted. When a working or idle thread has new output you haven't seen, `• 2 new` shows at the right and opens the first of them. Otherwise the right side is empty. While threads is on the band stays up, reading `⟳ threads  ·  no open threads` when nothing is working or idle; with threads off it is hidden. When other plugins draw bands too, theirs keep their order at the top, and the bands from this marketplace sit below them with gitsight first and threads last, nearest the prompt.

## The pane

`/threads` opens the pane. It docks beside the transcript when the terminal is at least 110 columns wide, and opens full screen when it's narrower. It is laid out like gitsight's: a dim rule, the tabs, a dim rule, the body, then a rule and the keys you can press. In the terminal the body scrolls while the tabs and the key line stay put. When the pane sits above the prompt, a `[⤢ Full screen]` button at the bottom right opens it over the whole window, on the same tab or thread.

```
──────────────────────────────────────────
 ≡ Threads 3   ⚙ Settings
──────────────────────────────────────────

WORKING 2 ──────────────────────────────

▌● Fix the login form                   •
▌  ●●○○ 2/4 Reading the form.

 ● Add a dark theme                    3m
   Writing the theme tokens.

IDLE 1 ─────────────────────────────────

 ○ Tidy the CSS                        9m
   Tidied the stylesheet.

RESOLVED 4 ───────────────────────────── ›
──────────────────────────────────────────
←→ tabs · ↑↓ move · enter open · esc close
```

### Tabs

There are two tabs, **Threads** and **Settings**. The open tab is drawn inverse, and `←→` moves between them. As the pane narrows the tabs drop their icons, then Settings drops its word. `/threads` always opens on Threads.

- **Threads** lists every thread, newest first, under a dim title for each group (Working, Idle, Resolved) with its count and a rule to the edge. The count on the tab is the working and idle threads together, as on the band. Each working or idle thread is two lines: its mark, title and age, then its latest status line. A thread that keeps a todo list shows its progress before the status line, such as `●●○○ 2/4`, taken from its latest TodoWrite. A working thread's `●` is in the selection color, the same color gitsight uses for what is on. A working or idle thread with new output since you last opened it shows a `•` in place of its age.
- Resolved threads are folded by default. Press their title row to show them, one dim line each with its age, and again to fold them.
- **Settings** has one row per setting, each with a dim line under it saying what it does. A setting that is on reads `● …` in bold; one that is off reads `○ …`. Press Enter on a row to flip it.

| Setting | What it does |
|---|---|
| Threads on | Routing note, background start, worktrees and strict mode. The same switch as `/threads on` and `/threads off`, and like them it lasts for the session. |
| Run agents in the background | Every agent the main chat starts runs in the background, so the chat stays free. |
| Mark threads resolved when they report | A run that finishes and reports to the main chat moves to Resolved. Off, it stays in Idle until you resolve it. |
| Strict: keep changes out of the main chat | See [Strict mode](#strict-mode). |
| A worktree for each thread | See [A worktree per thread](#a-worktree-per-thread). |
| Local telemetry | See [Local telemetry](#local-telemetry). Off by default. |

The last five are kept between sessions. A row you haven't changed follows `/config` (for Strict and the worktree) or its default (on for background and resolving, off for telemetry). Set a row back to match `/config` and it follows `/config` again.

### A thread

Pressing a thread opens it in place of the tabs. `[‹ Back]` at the top left returns to the list, at the row you came from, and `[✓ Resolve]` or `[↺ Reopen]` at the right resolves or reopens it by hand. Under them are its title and todo progress, then what you and the thread have said, with each run of tool calls between messages folded into one dim line (`· 6 tool calls`, or `· 3 × Edit` when they were all one tool). At the bottom is a box with a round border, lit in the selection color while it has the focus, for sending the thread a message. A message you send there goes straight to the thread, so you can steer work that is under way, and it shows as your own words. Messaging a resolved thread from there reopens it.

Docked, Escape goes back from a thread to the list, and closes the pane from either tab. Full screen, Escape closes the pane; use Back to return to the list.

## Reports in the main chat

When a thread reports back, its report in the main chat gets a dim line on top naming the thread, such as `╰ Fix the login form ✓`, or `✗` when the run failed or was stopped. Press it to open that thread in the pane. The report itself is left as it is, and so is what Claude reads.

## Limits

- Unless the worktree setting is on, threads share your working folder. Two threads editing the same file can collide, so give them separate pieces of work.
- Threads end with the session. They are not saved or restored.
- Permission prompts are shared. A thread that needs a permission asks in the main chat.
- Strict mode trusts each tool's own word on being read-only. A tool that doesn't say, such as one another plugin registers, is blocked in the main chat even if it only reads.
- `/threads on` and `/threads off` last for the session. A new session starts with threads on.

## Local telemetry

For working on threads itself. Turn on Local telemetry in Settings and each hook run is timed and logged to `telemetry/<time>.jsonl` in the plugin's data folder (`~/.claude/plugins/data/threads-<marketplace>/`), with the path shown under the setting. Nothing is sent anywhere, and no prompt, message or file text is written: lines hold event names, thread ids, tool names, outcomes, durations and error messages, which can name a path.

- The first line, `telemetry.on`, has the plugin version, so you can tell a reload picked up your change. Each reload starts a new file, and the newest 10 are kept.
- Hooks that run on every frame or keystroke (`ui.render`, `ui.key` and the like) and the 2-second poll (`tick`) get a line only when they fail. They are still counted.
- The file is rewritten every 5 seconds while there is something new. Its last line, `totals`, has each hook's count, average and longest time in milliseconds, and its errors. A hook's time includes what it waited for, `next` among it.
- It also notes reports from threads, strict-mode denials, messages that didn't reach a thread, and setting changes.

## Tests

```
claude plugin test threads
```

## License

GPL-3.0, see LICENSE.
