# ClientTempo

**ClientTempo** is a SaaS toolkit that helps real-estate agents turn unstructured day-to-day work—client emails, showing feedback, open-house notes, and property details—into structured drafts they can review and send.

Agents spend a large share of their time rewriting the same kinds of messages and notes. ClientTempo provides dedicated workflows for those tasks, along with authentication, credit-based usage, billing, and email intake.

Live marketing site: [clienttempo.com](https://www.clienttempo.com/)

This repository is the **application**. The marketing website is maintained in a separate repository.

---

## Core workflows

| Workflow | What it does |
| --- | --- |
| **Client replies** | Turns an incoming client email into a structured draft (summary, coaching insight, action items, and reply text) for the agent to review. |
| **Showing notes** | Converts showing feedback into an organized client update with sentiment, insights, and next steps. |
| **Open-house notes** | Converts open-house visitor feedback into a seller-facing report and follow-up content. |
| **Listing generation** | Drafts an MLS-style listing description from agent-provided property details, with optional character limits. |
| **Real-estate Q&A (RealGPT)** | Provides a conversational chat interface for real-estate questions. |

**Inbound email.** Client replies, showing notes, and open-house notes also accept forwarded mail through Mailgun webhooks. Agents can forward a message instead of pasting it into the form. The app resolves the user, runs the workflow’s generation path, saves the result in Redis, and emails a copy back to the agent.

---

## Technology stack

### Frontend and application

- **Next.js** (App Router)
- **React**
- **TypeScript** and **JavaScript**
- **Tailwind CSS**

### Authentication

- **Clerk** — sign-in, sign-up, and protected application routes

### Payments and billing

- **Stripe** — Checkout for subscriptions and credit purchases, Customer Billing Portal for existing subscribers, and signed webhooks for plan and credit updates

### Data and infrastructure

- **Upstash Redis** — saved notes and listings, credit balances, inbound-email routing tokens, webhook/message idempotency, and usage event records

### AI integrations

- **OpenAI** and **Groq** — workflow-specific generation, with a provider switch per tool

### Email

- **Mailgun** — inbound webhook intake and outbound messages for email-driven workflows

---

## Architecture

ClientTempo is a full-stack SaaS application: authenticated UI, API route handlers, billing, metered credits, Redis persistence, AI generation, and inbound email processing.

### Application structure

The app uses the Next.js App Router. Product pages live under `app/` (dashboard, each workflow, billing, pricing, and legal pages). Shared UI lives under `components/`. Domain logic—generation, storage, credits, Stripe helpers, and inbound email—lives under `lib/`.

Authenticated pages call Clerk’s `auth.protect()` (and related helpers) so signed-out users cannot reach tools or billing. API handlers that spend credits go through shared auth helpers that load the user’s plan, credit balance, and inbound address context before generation runs.

### API and server-side processing

Route handlers under `app/api/` handle:

- Chat and generation requests for each workflow
- CRUD for saved notes and listings
- Stripe Checkout, Billing Portal, and webhooks
- Mailgun inbound posts for client replies, showing notes, and open-house notes

Generation for each workflow is implemented in `lib/` (for example `lib/manual-input/`, `lib/showing-notes/`, `lib/open-house-notes/`, `lib/listing-generator/`, `lib/realgpt/`). Handlers authenticate the caller, check and consume credits, invoke the selected model provider, validate structured output where schemas apply, persist results to Redis, and refund credits if generation fails.

### Billing and credits

Billing is Stripe-backed:

- **Checkout** starts a subscription (Pro or Pro Plus) for new subscribers, or a one-time payment for credit top-ups
- **Billing Portal** is used for existing subscribers to manage or change their plan
- **Webhooks** verify the `stripe-signature` header, claim events once for idempotency, update Clerk plan metadata, and grant monthly or purchased credits

Credits are stored in Redis as separate **monthly** and **purchased** balances. Consumption prefers the monthly bucket, then purchased. Failed generations refund to the bucket that was spent. Free users receive a calendar-month allowance; paid allowances are granted from paid Stripe invoices rather than a simple calendar refill.

### Data persistence

Upstash Redis holds application state: per-user note and listing collections, credit counters and grant markers, inbound-address token maps, Stripe and inbound-message idempotency keys, and a usage event ledger for model calls. Workflow stores normalize and validate records before write.

### AI providers and prompts

Each workflow can target OpenAI or Groq. Defaults and request-level provider selection are handled in the generation modules and API routes. Writing instructions are loaded at runtime from `prompts/local/` via `lib/prompts/loadPrompt.js`. Those files are gitignored. Tracked placeholders in `prompts/examples/` exist so a fresh clone can build; they are not the production prompts. If a local file is missing, the example placeholder is used and the model is instructed to answer `Prompt not configured.`

### Inbound email

Mailgun posts to dedicated inbound routes. Client-reply intake resolves the recipient to a user through a per-user inbound token (`rpl_<token>@…`). Showing and open-house inbound flows resolve the sender against Clerk. Handlers authenticate the webhook with a shared secret, dedupe messages where applicable, consume credits, run the workflow’s generation path, save the note to Redis, and email the result back to the agent.

---
