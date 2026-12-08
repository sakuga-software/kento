---
'@kento-review/web': patch
---

**Config**: the score after a reject can be turned off for an org or a repository (KNT-213). A new
key of the config, `rescore`, follows the inheritance of the other keys: the repository's value,
else the org's default, else Kentō's (on). An admin sets the default in Settings, "Default values",
and a repository in Config, tab Trigger, card "Score after a reject". Off, a `reject` still dismisses
the finding but queues no `rescore` job; the log `command.rejected` says
`skipped: rescore is off for the org` (or `the repository`). No migration: the key lives in the
`config` JSON of the org and of the repository.
