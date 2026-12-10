# `@swarm-voice/sdk`

TypeScript SDK for the `swarm-voice` REST and WebSocket API.

## Idempotency & Retry Contract

All public campaign-mutation and telephony-action REST endpoints require an
`Idempotency-Key` HTTP header:

- `POST /v1/swarms`
- `POST /v1/swarms/:id/facts`
- `POST /v1/swarms/:id/approval`
- `POST /v1/swarms/:id/near-miss-approval`
- `POST /v1/swarms/:id/calls/:callId/takeover`
- `POST /v1/swarms/:id/cancel`

### Server Behavior

- **Missing key:** Requests without a non-empty `Idempotency-Key` header are
  rejected with `400` (`POLICY_VIOLATION`) without executing the operation.
- **Matching retry:** Repeating a request with the same `Idempotency-Key` and
  identical validated payload returns the stored terminal result without
  applying the command a second time.
- **Key/payload conflict:** Reusing an existing `Idempotency-Key` with a
  different payload is rejected with `409` (`LOCK_CONFLICT`) without mutating
  campaign state.

### SDK Behavior

`SwarmClient` automatically generates a stable UUID `Idempotency-Key` per
logical mutation call (`createSwarm`, `injectFacts`, `takeoverCall`,
`approveCandidate`, `approveNearMiss`, `cancelSwarm`). For application-level retries after an
uncertain network response, pass `{ idempotencyKey }` in the method options so
the retry reuses the original key.

## Near-Miss Review

`getSwarm()` returns the ranked `near_misses` for a campaign that finished
without an exact match. Each entry carries `failed_constraint_count`,
`normalized_violation_sum`, and per-constraint `violations`.

`approveNearMiss(campaignId, targetCallId, constraintField)` relaxes exactly one
named constraint for one near-miss offer and schedules an immediate hydrated
callback. The server rejects the request unless the campaign is active, is not
`READ_ONLY` or `INFO_ONLY`, and the named constraint is the offer's only failed
constraint. SMS approval is accepted only when
`NEAR_MISS_SMS_APPROVAL_ENABLED` is on and the message carries the campaign PIN.
