---
type: regex
target: last_message
pattern: '^(?=[\s\S]*\bCI\b)(?=[\s\S]*\b(patch|minor|major)\b)(?=[\s\S]*\bdate-fns\b)(?=[\s\S]*(\benvironment[- ]variable|\benv[- ]var|process\.env))(?=[\s\S]*\bto-ready\b)'
flags: i
---
