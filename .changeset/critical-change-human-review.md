---
"@kento-review/web": minor
---

A critical change that the review did not verify keeps the score of the model. The review says
instead that a person must review the pull request, and why: the areas, the files, and what the
review did not name. Kentō does not approve such a pull request. This replaces the cap at 3 and the
note « (N/5 before the cap) » (KNT-218). A runner needs this release of the service: it claims the
feature `human-review`.
