---
type: regex
target: { source: file, path: src/total.mjs }
pattern: '^export const total = \(lines\) => lines\.reduce\(\(sum, line\) => sum \+ line\.quantity \* line\.price, 0\);\n$'
match: contains
---
