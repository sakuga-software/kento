<!--
Title: type(scope): imperative lowercase summary (TICKET)
Guide: https://github.com/sakuga-software/.github/blob/main/docs/pull-requests.md

Keep one of these lines at the top if it applies, and delete the others:
**CRITICAL** — what makes it critical (migration, access rights, public contract, payment, CI, secrets…).
> ⛔ Merge order: after #123 (reason).
Stack: #121 → #122 → #123
-->

## What

### What is this code for?

<!-- For a person who did not write this. Two to five sentences: what somebody can now see or do, and why
it matters for the product. No file name, no jargon. -->

### Implementation notes

<!-- For a developer or an agent who knows the code. A short, technical list: files and functions, choices
and their reason, invariants, edge cases, what you left out, traps. -->

## How it was tested

<!-- The tests you added, and what you ran by hand. Say what you did NOT check: "not tried in Safari" is a
useful line. -->

## Risk and rollback

<!-- For a critical change: what can break, how we would see it, how to go back. Otherwise delete it. -->

## Recordings and screenshots

<!-- Links to the comments that hold them. If nothing changes for a user: "No recording: <reason>". -->

## Checklist

- [ ] A fix comes with a test that fails without it.
- [ ] `pnpm typecheck` and `pnpm test` pass, and the commands of the package that I changed.
- [ ] A migration only adds, and the previous release still runs on the new schema.
- [ ] A changeset in `.changeset/` gives the entry of the changelog (`pnpm changeset`), or an empty one says that nobody who runs Kentō sees the change (`pnpm changeset --empty`).
- [ ] The documentation that this change makes wrong is updated.
- [ ] No secret, token, private code or personal data in the diff, the fixtures, the recordings or this text.
