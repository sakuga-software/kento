---
"@kento-review/web": patch
---

Reviews: a finding on code that a merge brought from outside the pull request, such as main merged into a pull request of a stack, is now in « To consider ». It does not block, so it does not cap the score at 2. A finding that writes a rejected finding again now goes in two more cases: under another category with most words of its title, and on another file when its title names the same symbol. A `security` finding never matches across categories, and a change of the file near the finding still keeps it.
