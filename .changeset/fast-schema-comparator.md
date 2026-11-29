---
"@x0k/json-schema-merge": patch
---

Improve `createComparator` performance. The per-comparison merged-key `Set` and `Object.hasOwn` calls are gone, schema keys are compared in a canonical order, and identical values/arrays/schema definitions short-circuit. Benchmarked on compiled code in plain Node, comparisons of large and realistic schemas are roughly 1.8–2x faster.
