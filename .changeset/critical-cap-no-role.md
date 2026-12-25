---
"@kento-review/engine": minor
"@kento-review/web": patch
---

A review of a critical change can now lift the cap of 3 when the access check uses no role of a user. It names the principal that the check uses (a device, a subscription, a token, an API key), or it gives the reason why no role applies, and the summary shows that reason. A capped score now shows the score before the cap: "Confidence score: 3/5 (4/5 before the cap)" (KNT-217).
