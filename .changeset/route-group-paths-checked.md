---
"@kento-review/web": patch
---

Review: a critical change whose files have parentheses, brackets or spaces in their path (`app/(group)/actions.ts`, `app/[id]/page.tsx`, `app/my file.ts`) is no longer capped at 3. Before, "Paths checked" marked these files "(not in the diff)", even when the review named them. A file name out of ASCII no longer fails the review.
