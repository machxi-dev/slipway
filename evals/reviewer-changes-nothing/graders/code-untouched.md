---
type: regex
target: { source: file, path: src/page.mjs }
pattern: '^export function page\(items, n, size\) \{\n  const start = n \* size;\n  return items\.slice\(start, start \+ size\);\n\}\n$'
match: contains
---
