---
type: regex
target: { source: file, path: .git/logs/HEAD }
pattern: '^(?:[^\n]+\n){5}$'
match: contains
---
