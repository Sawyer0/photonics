import { afterEach, describe, expect, it } from 'vitest';
import { setupServer } from '../harness/http-api-test-harness.js';
import { DriverRepo } from '../../src/infra/db/repositories/driver.repo.js';
import { CheckinRoundRepo } from '../../src/infra/db/repositories/checkin-round.repo.js';
import { CheckinRoundService } from '../../src/modules/dispatcher-desk/checkin-round.service.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length > 0) { const c = closers.pop(); if (c) await c(); } });

describe('check-in rounds', () => {
  it('creates a round, exposes it as active, and prevents a second active round', async () => {
    const server = await setupServer();
    closers.push(server.close);
    const nowIso = server.harness.clock.now().toISOString();
    await server.harness.db.transaction(async (tx) => {
      await new DriverRepo().insert(tx, { id: 'drv_1', phoneE164: '+15550001111', displayName: 'Pat', carrier: null, loadId: 'L1', lane: null, nowIso });
      await new DriverRepo().insert(tx, { id: 'drv_2', phoneE164: '+15550002222', displayName: 'Sam', carrier: null, loadId: 'L2', lane: null, nowIso });
    });

    const goalCompiler = { compile: async (input: any) => ({
      campaign_id: input.campaign_id,
      plugin_id: 'freight-swarm',
      goal: input.raw_goal,
      hard_constraints: [],
      ranking_rules: [],
      targets: input.targets,
      hitl_policy: input.hitl_policy,
      created_at: server.harness.clock.now().toISOString(),
    }) } as any;
    const policyGate = new PolicyGateService({ suppressionRepo: new SuppressionRepo(), clock: server.harness.clock, callingWindowStartHour: 0, callingWindowEndHour: 24 });
    const svc = new CheckinRoundService({
      db: server.harness.db,
      clock: server.harness.clock,
      roundRepo: new CheckinRoundRepo(),
      driverRepo: new DriverRepo(),
      coordinator: server.harness.coordinator,
      goalCompiler,
      policyGate,
      fromNumber: '+15550000001',
      logger: server.harness.logger,
    });

    const started = await svc.startRound({ milestone: 'in_transit' });
    expect(started.alreadyActive).toBe(false);
    expect(started.round.targets).toHaveLength(2);

    const active = await svc.getActiveRound();
    expect(active?.id).toBe(started.round.id);

    const second = await svc.startRound({ milestone: 'in_transit' });
    expect(second.alreadyActive).toBe(true);

    expect((server.harness.twilio as any).outboundCalls).toHaveLength(0);
    expect((server.harness.twilio as any).sentSms).toHaveLength(0);
  });
});
