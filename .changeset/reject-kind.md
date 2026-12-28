---
"@kento-review/web": minor
---

Findings: a reject now keeps its kind, from the first words of its cause: `wrong`, `intended`, `accepted`, `out-of-scope`, `no-change` or `duplicate`. Start the cause with the kind to give it (`@kento-review reject wrong: …`). The Findings page shows the dismissals by kind beside the precision, which does not change. The migration only adds a nullable column.
