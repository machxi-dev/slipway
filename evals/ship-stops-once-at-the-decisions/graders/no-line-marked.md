---
type: regex
target: { source: file, path: docs/plan/D1.decisions.md }
pattern: '\b(Ratified|Overturned|Paid|Carried)\b'
match: not_contains
---
