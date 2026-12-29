---
"@kento-review/web": patch
---

Commands: every text that shows the `reject` command now shows its kind, `@kento-review reject <kind>: <cause>`. These texts are the footer of a thread, the commands line of the description, the hint, the replies, the usage text and the docs page. The footer of a thread and the hint name the kinds: `wrong`, `intended`, `accepted`, `out-of-scope`, `no-change`, `duplicate`. A cause with no kind still works, and its kind stays `unknown` (KNT-225).
