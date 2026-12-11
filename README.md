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
- `TWILIO_CONVERSATION_CONFIG_ID`: optional Conversation Orchestrator configuration ID attached to freight ConversationRelay sessions (TAC)
- `OUTBOUND_SMS_ENABLED`: set `false` to suppress every outbound SMS (logged as `sms_suppressed`) while keeping voice flows intact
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

## Freight Swarm Demo (3-Load Wave)

Freight check-calls run one campaign per load so winner selection never collides across loads.

Manual prerequisites (Twilio Console):
1. Register an A2P 10DLC campaign or a verified toll-free sender for US SMS fallback and shipper ETA updates. `TWILIO_FROM_NUMBER` is required.
2. Route inbound driver callbacks and SMS for the shared number to `${PUBLIC_BASE_URL}/v1/webhooks/twilio/voice` and `${PUBLIC_BASE_URL}/v1/webhooks/twilio/sms`.
3. Keep TAC Memory empty: remove voice capture rules. BOL numbers, ETAs, and milestone completion live only in Photonics.

Running the wave:
- Set `DEMO_SIMULATOR_ENABLED=true` to expose `/twiml/sim-driver/:scenario` and `/v1/ws/sim-driver/:scenario` (`in-transit`, `at-pickup`, `breakdown`).
- Launch three `freight-swarm` campaigns. Load 1 targets the judge phone and reports a blown tire (`RED`), while Loads 2 and 3 target `sim:in-transit` and `sim:at-pickup`.
- The Control Room shows the `GREEN`/`YELLOW`/`RED` board, and only the terminal shipper SMS is sent: ETA for `GREEN`, revised ETA for verified `YELLOW`, and a neutral holding line for `RED`.

To rehearse the wave from a running server:

```bash
SHIPPER_PHONE=+15559876543 node scripts/freight-wave-demo.mjs            # dry run
SHIPPER_PHONE=+15559876543 SWARM_API_KEY=... node scripts/freight-wave-demo.mjs --execute
SHIPPER_PHONE=+15559876543 JUDGE_PHONE=+15551234567 SWARM_API_KEY=... \
  node scripts/freight-wave-demo.mjs --execute --live                    # Load 1 calls you
```

`--execute` launches three `freight-swarm` campaigns and polls their load status; `--live` is the only mode that dials a real phone, and it needs `JUDGE_PHONE`.

## Verification

Run the full milestone gate from the repository root:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm test:invariants
pnpm build
```
