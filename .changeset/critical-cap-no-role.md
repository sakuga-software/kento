---
"@kento-review/web": patch
---

Review: a critical change whose access check uses no role of a user (a device, a subscription, a token) is no longer always capped at 3. The review names the principal of the check as the code names it, or gives the reason why no role applies, and the summary shows that reason. A reason does not count when the code checks roles of users. A score that a cap lowers now shows the score before the cap: "Confidence score: 3/5 (4/5 before the cap)" (KNT-217).
