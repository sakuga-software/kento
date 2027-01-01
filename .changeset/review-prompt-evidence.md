---
"@kento-review/web": patch
---

The review asks for evidence before a finding. It drops a finding whose premise a guard, a schema or a caller in the pull request refutes, and a finding whose own scenario says that the result is harmless. A claim about a library needs its code or its docs, and a finding that only "may" happen becomes a question. Each band of confidence now names the code that the finding must cite.
