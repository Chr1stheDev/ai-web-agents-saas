# AI Web Agents SaaS

[![CI](https://github.com/Chr1stheDev/ai-web-agents-saas/actions/workflows/ci.yml/badge.svg)](https://github.com/Chr1stheDev/ai-web-agents-saas/actions/workflows/ci.yml)

A multi-tenant SaaS where AI agents read the web for each customer and deliver leads ranked hottest first. Every lead comes with a screenshot of the page and a link to the source. A page that cannot be read is reported as unreadable, with the reason and what the agent actually saw. It is never guessed.

![Demo: two customers, six local websites, three runs](docs/demo.gif)

*Real output of `npm run demo`: six local websites, two customers, three runs. Run 3 costs 64% less than run 1 because the agent remembers what failed.*

![Dashboard](docs/dashboard.png)

*The dashboard after three runs: results with their screenshots, unreadable sources, and the cost of every run.*

**Click through it without installing anything:** [read-only copy of a real demo run](https://chr1sthedev.github.io/portfolio/demo/ai-web-agents/), with both customers, every screenshot and the cost of each run.

I built this as a portfolio project modelled on real job posts for AI agent platforms and SaaS products. It is a complete working system with its own tests and an offline demo, not a mock-up. Every company and listing in the demo is invented.

## What it shows

| Area | What is in the code |
|---|---|
| **Full stack TypeScript** | Next.js 15 App Router, React 19 server components and server actions, strict TypeScript |
| **Multi-tenant security** | PostgreSQL row level security on every customer table. Isolation is enforced by the database, not only by application code |
| **Payments** | Stripe Checkout subscriptions, signed webhooks, exactly-once processing, out-of-order events ignored, plan limits |
| **Agents that browse** | A retrieval ladder that climbs from a plain request to the page's own JSON to a real browser, cheapest first |
| **Honest results** | A content check on every page: empty app shells, login walls, cookie walls, challenges and blocks are reported, never passed off as data |
| **Learning across runs** | Per-customer memory of what worked on each domain. Methods that failed twice are skipped, and retested after 24 hours |
| **Background jobs** | A PostgreSQL job queue with `FOR UPDATE SKIP LOCKED`, retries with backoff, dead jobs, crash recovery and a scheduler |
| **Cost control** | Every request and model call is costed and logged per run, with a budget per run |
| **Model routing** | Each task goes to its own model, with automatic fallback to a second provider and a hard budget |
| **Customer sessions** | A customer's own login for a site is encrypted at rest (AES-256-GCM) and only loaded into that customer's isolated browser context |

## Try it

Requirements: Node 20 or newer, Docker, and a Chromium or Chrome binary.

```bash
git clone https://github.com/Chr1stheDev/ai-web-agents-saas.git
cd ai-web-agents-saas
docker compose up -d                       # Postgres 16
npm ci
export DATABASE_URL=postgres://agents:agents@localhost:5432/agents
export CHROMIUM_PATH=/path/to/chrome        # or leave it unset after: npx playwright-core install chromium
npm run demo
```

The demo starts six small websites on your machine, each on its own port so each counts as its own domain:

| Site | What it is | How the agent reads it |
|---|---|---|
| directory | Server-rendered listing with schema.org JSON-LD | One plain request |
| board | App shell that loads its data from JSON | Plain request finds the JSON link, then reads the JSON. No browser needed |
| scripted | Content only exists after JavaScript runs | Plain request sees an empty shell, then the browser |
| blocked | Returns 403 to everyone, browsers included | Reported unreadable: blocked, with a screenshot of the block page |
| members | Content behind a login | Read only by the customer who connected their own session |
| consent | A cookie wall in front of the content | Reported unreadable: consent wall |

Then it runs two customers against them and checks that neither can see the other's data.

## Run the app

```bash
cp .env.example .env                       # fill in SESSION_SECRET and SESSION_STATE_KEY at least
npm run migrate
npm run dev                                # http://localhost:3000
npm run worker                             # in a second terminal: runs the agents
npm run demo:sites                         # optional: the six demo sites, to use as sources
```

Create an account, add an agent with source URLs and keywords, and press **Run now**. For Stripe, set the test-mode keys and forward webhooks with `stripe listen --forward-to localhost:3000/api/stripe/webhook`.

## How it works

```mermaid
flowchart LR
    U["Customer"] --> D["Next.js dashboard"]
    D -- "server actions, RLS as the customer" --> P[("PostgreSQL")]
    D -- "Run now" --> Q["jobs table"]
    S["Scheduler"] --> Q
    Q -- "SKIP LOCKED" --> W["Worker"]
    W --> L["Retrieval ladder"]
    L --> H["Plain request"]
    L --> F["Page's own JSON"]
    L --> B["Isolated browser context"]
    W --> M["Domain memory"]
    W --> R["Model router"]
    W -- "results, evidence, costs" --> P
    ST["Stripe"] -- "signed webhook" --> D
```

**One run of an agent** (`src/engine/agent.ts`):

1. Load the agent as the customer. Row level security means the run can only ever touch that customer's rows.
2. For each source, ask the customer's memory which methods to try on that domain (`src/engine/memory.ts`).
3. Climb the ladder (`src/engine/ladder.ts`). After every step a content check (`src/engine/classify.ts`) decides whether the page really holds content. A 200 response with an empty shell is a failure, not "no results".
4. Extract items from JSON-LD, JSON feeds or repeated cards (`src/engine/extract.ts`), then score each one against the customer's keywords, locations and freshness (`src/engine/judge.ts`). Every point of the score comes with a reason the customer can read. Borderline items can get a second opinion from a model.
5. Save new results with a screenshot of the source page. Leads delivered in an earlier run are recognised by fingerprint and never delivered or paid for twice.
6. Record what every method did on every domain, and the cost of every step.

**When the agent stops and reports unreadable instead:** a CAPTCHA (never solved or bypassed), a page that does not exist, a login wall when the customer has not connected an account, every method failing, or the run budget running out. The report carries the reason, the last method tried and, when the browser ran, a screenshot of what it saw.

**Memory rules:** a method that failed twice in a row on a domain is skipped there. When everything tried on a domain keeps failing, the domain goes on cooldown and costs nothing until the retest window (24 hours) has passed, because sites change. A step that found a cheaper JSON source counts as a success, not a failure. Memory is per customer: what one customer's agents learn is never read for another.

**Billing:** the plan changes only from a Stripe webhook whose signature checks out against the raw request body. The event id is recorded in the same transaction as its effect, so a redelivered event does nothing and a failed one rolls back cleanly for Stripe to retry. An event older than the last one applied is ignored, because Stripe does not guarantee order.

**Model router** (`src/engine/router.ts`): planning and judging go to different models in a fixed order of choices. A provider that errors or times out is skipped for the next one, every call is costed from the token counts the provider returns, and a run cannot spend past its budget. Without API keys the engine runs on its deterministic judge alone, which is how the demo and the tests run.

## Tests

```bash
npm test          # needs DATABASE_URL and CHROMIUM_PATH
```

58 tests against a real PostgreSQL database (created and dropped per run) and a real Chromium:

| File | What it proves |
|---|---|
| `rls.test.ts` | One customer cannot read, update, delete or insert another customer's rows, by id or otherwise. No customer set means no rows |
| `queue.test.ts` | Four parallel workers never take the same job. Backoff, dead jobs, crash recovery, one active job per agent, scheduling |
| `ladder.test.ts` | Each site is read with the cheapest method that works. Blocked and login pages return no content. Budget stops the climb |
| `memory.test.ts` | Skipping after two failures, cooldown, retest after 24 hours, discovery steps, separate memory per customer |
| `agent.test.ts` | Full runs: ranked results with screenshots on disk, no duplicates, run 3 under half the cost of run 1, sessions never shared |
| `stripe.test.ts` | Signed events apply, forged or tampered ones are rejected, redeliveries apply once, older events are ignored, cancellation downgrades |
| `auth.test.ts` | Sign up and sign in, lockout after five wrong passwords, tampered and expired session tokens rejected |
| `router.test.ts` | Fallback between providers with cost logging, per-task models, budget limit, the Anthropic request format |
| `classify.test.ts`, `extract-judge.test.ts`, `crypto.test.ts` | Content checks, extraction, explainable scoring, encryption round trip and tamper detection |

The GitHub Actions workflow runs the typecheck, the tests, the production build and the demo on every push.

## Project layout

```
app/                    Next.js pages, server actions and route handlers
  api/stripe/           checkout and the signed webhook
  api/evidence/         screenshots, served only to their owner
src/
  db/schema.sql         tables, row level security policies, the job queue
  lib/                  database access, auth, billing, encryption, dashboard queries
  engine/               ladder, content check, extraction, judging, memory, queue, router, agent run
  worker.ts             the background worker
demo/                   the six local sites and the offline demo
tests/                  58 tests against real Postgres and Chromium
```

## Notes

- Request costs are a model, not a bill: plain requests and browser renders are costed with configurable unit prices (`COST_*` variables) so that every run can be compared and budgeted. Model calls are costed from real token counts at the prices you configure.
- The Anthropic and OpenAI adapters are tested against a mocked `fetch`. Add your own key to use them live.
- Stripe is tested with events signed by the Stripe library's own test helper, not against a live account.

## Stack

TypeScript, Next.js 15, React 19, PostgreSQL 16 with row level security, node-postgres, Playwright (playwright-core), Stripe, jose, bcrypt, Vitest, GitHub Actions, Docker Compose.
