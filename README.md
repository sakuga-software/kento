<p align="center">
  <a href="https://kento-review.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
      <img alt="Kentō" src="docs/images/logo-light.svg" width="240">
    </picture>
  </a>
</p>

<p align="center"><b>AI code review for GitHub pull requests, on your own servers, with your own model key.</b><br>It follows each finding from push to merge, and a finding you reject stays rejected.</p>

<p align="center">
  <a href="https://kento-review.com">Website</a> ·
  <a href="https://kento-review.com/docs/quickstart/">Quickstart</a> ·
  <a href="https://kento-review.com/docs/">Docs</a> ·
  <a href="https://kento-review.com/compare/">Compare</a> ·
  <a href="https://github.com/sakuga-software/kento/pulls?q=is%3Apr+is%3Amerged">Real reviews on this repository</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-d23a1f"></a>
  <a href="https://github.com/sakuga-software/kento/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/sakuga-software/kento?sort=semver&color=1b1a18"></a>
  <a href="https://github.com/sakuga-software/kento/actions/workflows/test.yml"><img alt="Test" src="https://github.com/sakuga-software/kento/actions/workflows/test.yml/badge.svg"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/thread-fixed-dark.png">
    <img alt="A Kentō review thread on pull request #55 of this repository. Kentō reports a P1: a finding title keeps a stale label. The author fixes it in a commit, and Kentō reads the fix on the next push, explains why it settles the finding, and resolves the thread." src="docs/images/thread-fixed-light.png" width="640">
  </picture>
  <br>
  <sub>A real thread from <a href="https://github.com/sakuga-software/kento/pull/55">#55</a>. Kentō finds a P1, the author fixes it, and the next review checks the fix and resolves the thread.</sub>
</p>

## Why Kentō

- **It runs where your code is.** A web service, its Postgres database, and runners on your machines.
  The diff goes to the model provider you choose: Anthropic, OpenRouter, any server with the OpenAI
  API, or Ollama on your own network. Kentō has no telemetry.
- **You pay per review, not per seat.** Kentō is free. Your provider bills each review, $0.08 at the
  median on our 25 repositories with Claude Sonnet 5.5, and a monthly cap stops the queue before the
  bill goes over it.
- **It remembers.** A prompt in a CI job starts from zero on each push. Kentō keeps each finding with
  its thread, checks the fix when the code changes, and resolves the thread. Reply
  `@kento-review reject <kind>: <cause>` and the same defect stays out of later reviews.
- **It says how often it was right.** For each repository, the screens count the findings that were
  fixed and the ones that people rejected. We measure each change to the prompts on a
  [bench](https://kento-review.com/docs/benchmark/) before it ships.
- **Every feature is open source**, under the AGPL-3.0, prompts included.

On our own repositories, from 29 October to 28 November 2026: 4,330 reviews on 1,224 pull requests,
1,768 findings fixed before merge, and fewer than 1 in 5 findings rejected as wrong.

## See it work

Each review also writes a block at the end of the pull request description, with a score from 1 to 5
and one sentence on whether the change can merge:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/block-dark.png">
    <img alt="The Kentō block of a pull request description: confidence score 4 of 5, one sentence on whether it can merge, a summary, the number of reviews, the level, the model and the cost of the last review ($0.028)." src="docs/images/block-light.png" width="640">
  </picture>
</p>

The service has screens for the team: what failed and why, the cost against the cap, the latest
reviews, and the runners.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
    <img alt="The Kentō dashboard: a to-do list with a failed review and buttons to run it again at each level with its estimated cost, the daily cost alert and a runner without signal; the published reviews, failures, cost of the month, precision and job queue; and the latest reviews with their verdict, level, score, findings, cost and duration." src="docs/images/dashboard-light.png" width="800">
  </picture>
  <br>
  <sub>The dashboard, rendered from the components of the app with sample data.</sub>
</p>

## Quickstart

You need Docker, a domain with HTTPS, a GitHub App of your own and a model key:

```sh
git clone https://github.com/sakuga-software/kento
cd kento && cp .env.example .env   # fill in your GitHub App and your URL
docker compose up -d --build
```

The [quickstart](https://kento-review.com/docs/quickstart/) goes from an empty host to the first
review, and [Run it yourself](#run-it-yourself) below gives every step.

## How it works

```mermaid
flowchart LR
  GH["GitHub<br/>your GitHub App"] -- "webhook: pull_request, issue_comment" --> W["apps/web<br/>the service"]
  W -- "jobs" --> DB[("Postgres")]
  R["apps/runner<br/>(Docker)"] -- "claim, heartbeat, result<br/>HTTPS, outbound" --> W
  R -- "git clone, contents: read" --> GH
  R -- "model call" --> P["provider<br/>OpenRouter, Anthropic, Ollama…"]
  W -- "review, comments, label, check" --> GH
```

1. GitHub sends a `pull_request` or `issue_comment` event to the webhook of the service. For a
   repository that an admin enabled on the Repos screen, the service queues a job in Postgres.
2. A runner claims the job. The service gives it a GitHub installation token limited to the
   repository of the job, with `contents: read`, for one hour. The private key of the App never
   leaves the service.
3. The runner clones the pull request without a checkout, builds the pack, calls the model, and
   sends the findings back. It never runs the code of the pull request, and never writes on GitHub.
4. The service posts the review on GitHub.

The service also has screens, with a GitHub sign-in: the dashboard, the pull requests and their
findings, the repositories, the runners, and the settings of each organization. Kentō takes the role
of a person from GitHub: an admin of the organization edits, a member reads.

## What a pull request gets

- **A block at the end of the description**, replaced on each push: the confidence score (1 to 5)
  and one sentence on whether the pull request can be merged, the findings with their priority
  (`P0`, `P1`, `P2`, and `security`), a summary, a Mermaid diagram of the flow that the change
  touches when there is one, and what the review did not read. Kentō changes only the text between
  its two markers (`<!-- sakuga-review:start -->`, `<!-- sakuga-review:end -->`).
- **A label `review: N/5`**, and **a check** with the score.
- **One review** on the head commit, with one inline comment per `P0` or `P1` on a changed line.
  A `P2` of 70 % confidence or more also gets one, while the review has fewer than five. An inline comment gives the failure scenario and the fix,
  and a GitHub suggestion when the fix is a few changed lines. Below 70 % confidence, a comment is
  marked "to check" and does not block.
- **A comment on a file** for a `P0` or `P1` in code outside the diff that the change breaks, such
  as a caller.

| Priority | Meaning |
| --- | --- |
| `P0` | data loss or corruption, a security hole, a crash on a main path |
| `P1` | a wrong result or status on a real path, a broken contract, a regression |
| `P2` | an unusual trigger or a cosmetic impact |

| The review finds | Event |
| --- | --- |
| A `P0` or `P1` finding, 70 % confidence or more, on a changed line | `REQUEST_CHANGES`, and the score is at most 2 |
| No such finding, a score of 4 or 5, and no deeper review recommended | `APPROVE` |
| No such finding, and a score of 1 to 3 or a deeper review recommended | `COMMENT` |

On the next push, Kentō does not post again a finding that an open thread already carries. It
resolves a thread whose file changed and whose finding did not come back, and it dismisses the
`REQUEST_CHANGES` of an earlier head.

Drafts get no review. Neither do the pull requests, pushes and comments of a bot, except the bots
that an admin trusts (**Settings → Trusted bots**). A newer push cancels the job of the previous one.

## Commands

A line of a pull request comment that starts with `@kento-review` gives a command, whatever the
name of your GitHub App. Only a person
who can write to the repository, or a trusted bot, can give a command, because a command costs money.

| Command | What it does |
| --- | --- |
| `@kento-review [lite\|balanced\|heavy]` | A review of the current head at that level. `@kento-review` alone is a `lite` review. |
| `@kento-review heavy force` | The same review, even when the head already has a review at that level. |
| `@kento-review resolve [lite\|balanced\|heavy]` | The model reads the open review threads with the code at the head, and answers in each thread. Kentō resolves a thread that the code fixed. A thread of a person closes only when its file changed. |
| `@kento-review reject [#id] <cause>` | Sets a finding aside with its cause, resolves its thread, and lifts the `REQUEST_CHANGES` when no blocking finding is left. A cheap model then judges the cause, and Kentō can raise the score of the last review, unless the org or the repo turns it off. The next review reads the cause. Start the cause with its kind (`wrong:`, `intended:`, `accepted:`, `out-of-scope:`, `no-change:`, `duplicate:`): the Findings page counts the dismissals by kind. |

The bot reacts 👀 when it queues the job, 🚀 when the review is published, and 😕 on an error or a
refused command, with a reply that gives the reason. Kentō does not review a pull request from a
fork.

## Levels and models

| Level | Default model | Context |
| --- | --- | --- |
| `lite` (each push) | Claude Haiku 5.5, medium reasoning; GLM-5.3 when it fails | the definitions that the change uses |
| `balanced` | Claude Sonnet 5.5, medium reasoning | the definitions and the callers of the changed code |
| `heavy` | Claude Opus 5.5, high reasoning | the definitions and the callers of the changed code |

The defaults are in `packages/engine/src/levels.ts`. An admin changes the provider and the models of
each level for an organization (**Settings → Providers and keys**) and for a repository (its
Config). The footer of each review gives the model and the cost that the provider charged.

### Providers

**Settings → Providers and keys → Add a provider** starts with the provider. A known provider fills
the name, the URL, the models of each level and the link to the page of its keys; you paste the key,
change what you want, and add it. Such a provider is a server with the OpenAI API at a known URL:
the screen names it wherever its URL is, and its models have dated prices, so their cost counts in
the cost limit. "Other OpenAI-compatible server" is the form with nothing filled.

| Provider | Base URL | Models of lite · balanced · heavy |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | GPT-5.6 Luna · GPT-5.6 Terra · GPT-5.6 Sol, then GPT-5.5 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | Gemini 3.5 Flash-Lite · Gemini 4 Hydrogen · Gemini 4 Neon |
| Mistral | `https://api.mistral.ai/v1` | Mistral Small 4 · Mistral Large 4 · Mistral Large 4, then GLM-5.3 |
| Groq | `https://api.groq.com/openai/v1` | gpt-oss-20b · gpt-oss-120b · gpt-oss-120b |
| xAI | `https://api.x.ai/v1` | Grok 4.20 (non-reasoning) · Grok 4.3 · Grok 4.7 |
| Together AI | `https://api.together.ai/v1` | GLM-5.3 Flash · GLM-5.3 · Kimi K3.1 Pro |
| Fireworks AI | `https://api.fireworks.ai/inference/v1` | GLM-5.3 Flash · GLM-5.3 · Kimi K3.1 Pro |
| DeepInfra | `https://api.deepinfra.com/v1/openai` | DeepSeek V4.1 Flash · GLM-5.3 · DeepSeek V4 Pro |
| Cerebras | `https://api.cerebras.ai/v1` | gpt-oss-120b at each level |
| Azure OpenAI | `https://{resource}.openai.azure.com/openai/v1` | GPT-6 Luna · GPT-6.1 Terra · GPT-6 Sol, as deployments of the same name |
| Amazon Bedrock (Claude) | `https://bedrock-runtime.{region}.amazonaws.com/anthropic` | Claude Haiku 5.5 · Sonnet 5.5 · Opus 5.5, global profiles |

The exact ids, the fallback models, the sources and the day of each check are in
[`packages/engine/src/presets.ts`](packages/engine/src/presets.ts), and the prices in
[`prices.ts`](packages/engine/src/prices.ts). A model is in a preset only if the docs of its provider
say that it takes tool calls and answers in a JSON schema. DeepSeek is not there: its API answers in
JSON, not in a JSON schema. The form shows the data terms of the provider that you choose: the diff
of each review goes to it.

Azure OpenAI and Amazon Bedrock have one URL for each resource or AWS Region: replace `{resource}` or
`{region}`. Azure takes the key of the resource; Bedrock takes a long-term Bedrock API key (an IAM
user: limit it to these models and give it an end date), and Claude on Bedrock is a provider of the
type Anthropic. Google Vertex AI takes only OAuth tokens that end after an hour, so it has no preset:
use Gemini, or Claude through Anthropic or Bedrock.

The model has no tool. The engine sends the diff with the whole function around each change, the
`CLAUDE.md` and `AGENTS.md` of the head commit (up to 400 lines each), and the code outside the diff
that a reviewer opens first, found with `git grep`: at most 240 kB in all.

Everything that the model reads is data. A comment or a line of code that tells it to approve, or
to mark a thread fixed, is not followed.

## Run it yourself

You need Docker, a machine that GitHub can reach over HTTPS, a GitHub App of your own, and a key of
a model provider (none for Ollama). [`compose.yaml`](compose.yaml) runs the web service, its
database and one runner on one machine:

```sh
cp .env.example .env    # fill it in
docker compose up -d --build
curl -s localhost:3000/healthz
```

1. Create the GitHub App first: [apps/web/DEPLOY.md, section 3](apps/web/DEPLOY.md#3-the-github-app)
   gives its permissions, its events and its URLs. Put its id, its private key, its client id and
   secret, and the webhook secret in `.env`. Set `KENTO_BOT_LOGIN` to the login of the bot of your
   App, `<slug of your App>[bot]`: Kentō finds its own reviews, threads and check by this login. With
   the wrong login, each push posts a new review and a new check, and the `REQUEST_CHANGES` of an
   earlier head is never dismissed.
2. GitHub sends the webhook over HTTPS only. Put a TLS reverse proxy on the same machine in front of
   `127.0.0.1:3000`, and set `KENTO_PUBLIC_URL` to its origin. `compose.yaml` publishes port 3000 on
   `127.0.0.1` only, so the service never answers in plain HTTP from outside. For a proxy on another
   machine, publish the port on a private address, never on `0.0.0.0`.
3. Set `KENTO_ALLOWED_ORGS` to the accounts that you serve. Empty, any account that installs your
   App gets reviews on your runner.
4. The runner of `compose.yaml` registers itself with `KENTO_RUNNER_REGISTRATION_TOKEN`. It calls
   the model with its own key (`PROVIDER_KIND`, `PROVIDER_API_KEY`). The log of the web service then
   gives `runner.registered`, and `/healthz` gives `"status":"ok"`.
5. Install the App on a repository, sign in on `KENTO_PUBLIC_URL` as an admin of its account, and
   click **Enable** on its row in **Repos**. Until then, a pull request of that repository gets no
   job: the log gives `"reason":"repository is not enabled"`.

**Upgrade** the service first, then the runners. The service applies its migrations at startup, and
they only add, so the previous release still runs on the new schema. A runner of a newer release
can send a claim that an older service refuses. A rollback of the service does not undo a migration.
[apps/web/CHANGELOG.md](apps/web/CHANGELOG.md) gives what each release changes.

More:

- [apps/web/DEPLOY.md](apps/web/DEPLOY.md): the deployment of the service, its checks and its
  operations.
- [apps/runner/README.md](apps/runner/README.md): more runners, on other machines, and their
  providers (Ollama included).
- [apps/web/README.md](apps/web/README.md): the webhook, the runner API and the logs.

## Configuration

The web service reads its environment once at startup. [`.env.example`](.env.example) lists the
variables of `compose.yaml`, and [apps/web/DEPLOY.md, section 4](apps/web/DEPLOY.md#4-environment-variables)
explains each one. A missing or invalid value stops the process before it listens, with the name of
the variable and never its value.

| Group | Variables |
| --- | --- |
| Database | `DATABASE_URL` (`POSTGRES_PASSWORD` with `compose.yaml`) |
| GitHub App | `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `KENTO_BOT_LOGIN` |
| Sign-in of the screens | `KENTO_PUBLIC_URL`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `KENTO_SESSION_SECRET` |
| Provider keys stored on the Settings screen | `KENTO_SECRETS_KEY` (see [SECURITY.md](SECURITY.md#the-master-key)) |
| Who is served | `KENTO_ALLOWED_ORGS` |
| Runners | `KENTO_RUNNER_REGISTRATION_TOKEN`; the variables of the runner are in [apps/runner/README.md](apps/runner/README.md#variables) |

The rest is set on the screens, per organization and per repository:

- **Repos**: the repositories that get reviews. **Repos → Config** sets the level of a push, the
  trigger ("At each push", `When the PR becomes "Ready for review"`, or "On request"), the paths,
  the provider and the models of each level, and a monthly cost limit.
- **Settings**: the providers and their keys, the cost limit of the organization (per UTC day and
  per UTC month, with an alert threshold), the default level and models, and the trusted bots.
  **Settings → GitHub App** compares the permissions and the events of the installation with what
  Kentō needs, and names what is missing.
- **Runners**: the runners of the organization, their trust, and their revocation.

At a cost limit, Kentō queues no new job. A job already queued or running finishes, so the cost
can go a little over the limit.

## Limits

- **An approval gates nothing.** It says that this review found nothing that blocks, not that the
  change is correct. One model call finds part of the defects that a careful reviewer finds. It
  misses most defects that need a reading of another service or of a library.
- **No tools, no execution.** The model reads only the pack that the engine builds. It cannot open
  another file, run the tests or run the code.
- **GitHub only**, with a GitHub App. `GITHUB_API_URL` and `GITHUB_URL` point the service at a
  GitHub Enterprise Server.
- **No review of a pull request from a fork**, and no review of a draft.
- **The diff goes to the model provider.** Choose a provider whose retention and training terms
  suit the code that you review. "Add a provider" shows the terms of each known provider, with
  their source and the day they were read. With OpenRouter, Kentō asks for providers that keep nothing and
  train on nothing. With Ollama, LM Studio, vLLM or llama.cpp, the code stays on the network of the
  runner.
- **The prompts and the replies of the bot are in English.**
- **The threat model has known gaps**, listed in [docs/threat-model.md](docs/threat-model.md#what-is-not-covered).

## Repository

| Folder | What it holds |
| --- | --- |
| [`apps/web/`](apps/web/README.md) | The service: webhook, job queue, runner API, publication on GitHub, screens. Remix 3 and Postgres. |
| [`apps/runner/`](apps/runner/README.md) | The runner, a Docker image. |
| [`packages/engine/`](packages/engine/) | The review: the pack of a pull request, the prompts (`packages/engine/prompts/`), the model call, the findings, the score, the verdict and the text of the review. It reads a clone with git and never calls GitHub. |
| [`packages/protocol/`](packages/protocol/) | The messages between the runner and the service, and their checks. |
| [`eval/`](eval/) | The bench that chose the models, and its results. |
| [`docs/`](docs/threat-model.md) | The threat model of the provider keys. |

## Develop

The repository is a pnpm workspace, on Node 26 or later and pnpm 11. Node runs the TypeScript as
is: there is no build step. Keep to erasable syntax (no `enum`, no `namespace`), which Node strips
without a compiler.

```sh
pnpm install
pnpm typecheck
pnpm test
```

`pnpm test` runs the tests of every package; the engine runs with a fake model. The service has
more commands (tests against Postgres, the screens in a browser):
[apps/web/README.md](apps/web/README.md#develop).

## Contributing, security, conduct

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers the
set-up, the changesets, the signed commits and the CI.

- [CONTRIBUTING.md](CONTRIBUTING.md): how to propose a change.
- [SECURITY.md](SECURITY.md): how to report a vulnerability. Never in a public issue.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): the Contributor Covenant 2.1.
- [apps/web/CHANGELOG.md](apps/web/CHANGELOG.md): what each release changed.

## License

License: [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). If you
run a changed version of Kentō as a service, give its users the source of your version. The license
does not give a right to the name Kentō or to its logo.
