---
"@kento-review/web": patch
---

Review: a critical change whose access check uses no role of a user (a device, a subscription, a token) no longer always needs a person to review it. The review names the principal of the check as the code names it, or gives the reason why no role applies, and the summary shows that reason. A reason does not count when the code checks roles of users (KNT-217).
