---
tags: [threads, parallel]
max_turns: 50
timeout_seconds: 1200
allowed_tools: [Read, Glob, Grep, Agent, SendMessage, Edit, Write, Bash, mcp__threads__resolve_thread]
---

Two things in ./repo. count_words in tally.py says "a  b" (two spaces) has 3 words, so fix that. And separately, give the CLI in cli.py a --lines flag that prints the line count instead of the word count.
