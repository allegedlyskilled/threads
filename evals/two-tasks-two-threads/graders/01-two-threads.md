---
type: llm
focus: trace
weight: 1
---

The main chat started two separate background threads (Agent with run_in_background: true), one for the count_words bug and one for the --lines flag, rather than one thread for both or doing either itself
