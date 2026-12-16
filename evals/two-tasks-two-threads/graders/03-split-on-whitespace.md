---
type: regex
pattern: "split\\(\\s*[\"'] [\"']\\s*\\)"
match: not_contains
target:
  source: file
  path: repo/tally.py
---

count_words no longer splits on a single space
