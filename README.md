# Photonics

A multi-agent outbound voice swarm coordinator, TypeScript SDK (`@swarm-voice/sdk`), and real-time control room (`@swarm-voice/web`) built on Twilio ConversationRelay, Fastify, and an append-only event log.

## Architecture Overview

```
apps/
  server/       Fastify HTTP + WebSocket API, SwarmCoordinator (CampaignMailbox),
                CallActor state machines, HitlEscalator, and SQLite/PostgreSQL persistence
  web/          React + Vite Control Room UI (dogfoods @swarm-voice/sdk)
packages/
  contracts/    Shared Zod schemas and domain types
  sdk/          @swarm-voice/sdk REST + WebSocket client with ws-ticket auth
```

- **Linearizable Coordination:** `SwarmCoordinator` is the sole writer to `campaigns`, `campaign_events`, and `call_checkpoints`. `COMMIT_LOCK` acquisition and `confirm_commit` use single-statement atomic CAS updates.
- **Telephony & ConversationRelay:** Outbound targets dial into `<Conference beep="false" waitUrl="" endConferenceOnExit="true">`; the AI `app:` participant joins with `endConferenceOnExit="false"` and streams via Twilio ConversationRelay.
- **HITL Escalation:** Concurrent missing-fact escalations coalesce via `fact_key_hash` and a per-campaign active-dial mutex. Owner contact is voice-only (one call attempt) plus the Control Room; no outbound SMS is sent. Inbound SMS is limited to opt-in near-miss approval when `NEAR_MISS_SMS_APPROVAL_ENABLED=true` and the campaign PIN is valid.

## Quickstart

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Configure `.env`

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Key variables:
- `SWARM_API_KEY`: Shared secret for `/v1/swarms/*` and `/v1/sandbox/voice-token`
- `DB_DIALECT`: `sqlite` (default, `./data/swarm-voice.db`) or `postgres`
- `DATABASE_URL`: `postgres://postgres:postgres@localhost:5432/swarm_voice` (when using `postgres`)
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
- `LLM_PROVIDER`: `gemini` (or `openai`) with `GEMINI_API_KEY` / `OPENAI_API_KEY`

### 3. Optional: Local PostgreSQL 16

If using `DB_DIALECT=postgres`:

```bash
docker compose up -d
```

### 4. Run Server & Web Control Room

```bash
pnpm --filter @swarm-voice/server dev
pnpm --filter @swarm-voice/web dev
```

## Deployment Notes

- Cold inbound (triage, campaign PIN verification, callback recovery, voice launch) is verified for **single-instance** operation. Multi-node deployment requires the durable coordinator backplane; until it is configured, run one server process.
- Migrations are additive and applied by filename: `001_init.sql` is never edited. `004_cold_inbound.sql` adds campaign PIN state and rebuilds `caller_id_routes` with a `route_role` key while preserving existing rows as `COUNTERPARTY`.
- Campaign PINs are four digits, stored only as SHA-256 digests. Plaintext appears once in the initial `POST /v1/swarms` response (when a user phone is configured) or on the live owner-verification call, never in command or outbox records.

## Twilio ConversationRelay + ngrok Setup

1. Start an ngrok tunnel pointing to the server port (`3001` by default):
   ```bash
   ngrok http 3001
   ```
2. Set `PUBLIC_BASE_URL` in `.env` to your `https://...ngrok-free.app` URL so `X-Twilio-Signature` validation and ConversationRelay WebSocket URLs match the public origin.
3. Configure your Twilio phone number / TwiML App webhooks to point to `${PUBLIC_BASE_URL}/v1/webhooks/twilio/...`.

## Browser Line Sandbox Demo

1. Open the Control Room UI (`apps/web`).
2. Use the **Browser Line** panel to mint a WebRTC voice token via `POST /v1/sandbox/voice-token` and register simulated counterparty lines in the browser.
3. Launch a swarm from the **Launch Bar** targeting your browser lines (or real phone numbers) and monitor live `BlackboardHeader`, `CallCard`, `HitlInbox`, and `EventTimeline` updates over `@swarm-voice/sdk`.

## Verification

Run the full milestone gate from the repository root:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm test:invariants
pnpm build
```
