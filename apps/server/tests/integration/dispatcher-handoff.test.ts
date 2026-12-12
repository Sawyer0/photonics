import { describe, expect, it } from 'vitest';
import { EventLogRepo } from '../../src/infra/db/repositories/event-log.repo.js';
import { DispatcherHandoffRepo } from '../../src/infra/db/repositories/dispatcher-handoff.repo.js';
import { DispatcherHandoff } from '../../src/modules/hitl-escalator/dispatcher-handoff.js';
import { createTestHarness } from '../harness/test-harness.js';

describe('dispatcher handoff integration', () => {
  it('redirects an escalating campaign once and records one handoff event', async () => {
    const harness = await createTestHarness();
    try {
      const blackboard = await harness.coordinator.createCampaign({
        campaign_id: 'cmp_int_handoff',
        plugin_id: 'freight-swarm',
        goal: 'Handle a driver breakdown',
        fan_in_mode: 'FIRST_MATCH',
        commit_authority: 'AUTO_COMMIT',
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, sms_fallback: true },
        targets: [
          {
            id: 't1',
            name: 'Driver Mike',
            phone: '+15550002221',
            metadata: { load_id: '1042' },
          },
        ],
        max_concurrency: 1,
      });
      const handoff = new DispatcherHandoff({
        clock: harness.clock,
        db: harness.db,
        handoffRepo: new DispatcherHandoffRepo(),
        twilio: harness.twilio,
        coordinator: harness.coordinator,
        logger: harness.logger,
        mode: 'studio',
        staleAfterSec: 600,
        accountSid: 'AC_test',
        studioFlowSid: 'FW_test',
      });

      const result = await handoff.attempt({
        campaignId: blackboard.campaign_id,
        targetCallId: `${blackboard.campaign_id}:t1`,
        businessCallSid: 'CA_driver',
        blackboard,
        escalationReason: 'Driver reported breakdown',
        loadId: '1042',
        dispatcherEndpoint: '+15550009999',
        dispatcherEndpointKind: 'phone',
      });
      expect(result.attempted).toBe(true);
      expect(harness.twilio.redirectedCalls).toHaveLength(1);
      const redirect = harness.twilio.redirectedCalls[0];
      expect(redirect?.callSid).toBe('CA_driver');
      expect(redirect?.twiml).toContain(
        'https://webhooks.twilio.com/v1/Accounts/AC_test/Flows/FW_test?',
      );
      expect(redirect?.twiml).toContain('load_id=1042');
      expect(redirect?.twiml).toContain('escalation_reason=Driver+reported+breakdown');
      expect(redirect?.twiml).toContain('dispatcher_endpoint=%2B15550009999');
      expect(redirect?.twiml).toContain('dispatcher_endpoint_kind=phone');

      const events = await new EventLogRepo().listByCampaign(
        harness.db,
        blackboard.campaign_id,
      );
      const handoffEvents = events.filter(
        (event) => event.event_type === 'HANDOFF_ATTEMPTED',
      );
      expect(handoffEvents).toHaveLength(1);
      expect(JSON.parse(handoffEvents[0]?.payload_json ?? '{}')).toMatchObject({
        outcome: 'REDIRECTED',
        load_status: 'UNKNOWN',
        escalation_reason: 'Driver reported breakdown',
      });

      expect(
        await handoff.recordOutcome({
          handoffId: result.attempted ? result.handoffId : '',
          campaignId: blackboard.campaign_id,
          targetCallId: `${blackboard.campaign_id}:t1`,
          dispatcherOutcome: 'ANSWERED',
        }),
      ).toBe(true);
      const afterOutcome = await new EventLogRepo().listByCampaign(
        harness.db,
        blackboard.campaign_id,
      );
      expect(
        afterOutcome.filter((event) => event.event_type === 'HANDOFF_RESOLVED'),
      ).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });
});
