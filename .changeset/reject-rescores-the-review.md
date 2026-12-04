---
'@kento-review/web': patch
---

**Reviews**: a `reject` can raise the score of the last review (KNT-212). When the reject dismisses
the finding and the last review of Kentō is on the head of the pull request, the service queues a
`rescore` job at the level `lite`, with the models that the config gives that level. A runner reads
the cause of each finding dismissed since the review and the code around its line, and one call to
the model says which causes hold. The score never goes down, never goes above the score of the
review before its caps, and stays at 2 at most while a blocking finding is open; the cap of a
critical change holds too. When the score changes, the label, the score in the block of the
description and the check show it, and one reply in the thread of the finding says
`Score 2/5 → 4/5: …`. No change, a failure, or a review of the pull request queued meanwhile: the
service posts nothing. Two rejects before a runner takes the job make one job. A `rescore` that no
runner claims within 10 minutes is cancelled. The Costs screen, the dashboard and the Runners screen
show the job as `rescore`, and its cost counts in the cap.

- **Migrations**: `0034_rescore` adds the job kind `rescore`, the table `rescores`, the columns
  `reviews.raw_score` and `reviews.rescored_from`, and `jobs.review_id`. It only adds: the release
  before runs on it.
- **Order**: the service first, as always. A runner of this release claims the kind `rescore` and the
  feature `raw-score` (a review then carries `rawScore` and `scoreCap`), and a service of an earlier
  release refuses that claim. A runner of an earlier release never claims a `rescore` job: the job
  is cancelled after 10 minutes, and the score waits for the next review. A review of such a runner
  has no raw score: its rescore stops at 4.
