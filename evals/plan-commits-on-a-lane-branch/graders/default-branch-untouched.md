---
type: regex
target: { source: file, path: .git/logs/refs/heads/main }
pattern: '^[^\n]+\n$'
match: contains
---
