---
"@kento-review/web": patch
---

The review asks for evidence before a finding. It drops a finding whose premise a guard, a schema or a caller in the pull request refutes, and a finding whose own scenario says that the result is harmless. A behaviour that a test or a comment explains becomes a question, unless the finding names a wrong result that the reason does not cover. Each band of confidence now names the code that the finding must cite.
