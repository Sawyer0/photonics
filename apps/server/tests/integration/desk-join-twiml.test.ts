import { afterEach, describe, expect, it } from 'vitest';
import { DispatcherRepo } from '../../src/infra/db/repositories/dispatcher.repo.js';
import { EscalationQueueRepo } from '../../src/infra/db/repositories/escalation-queue.repo.js';
import { setupServer, signTwilioParams, type HttpApiTestServer } from '../harness/http-api-test-harness.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length > 0) { const c = closers.pop(); if (c) await c(); } });

function windowEnd(nowIso: string): string { return new Date(Date.parse(nowIso) + 12 * 60 * 60 * 1000).toISOString(); }

async function seedDispatcher(server: HttpApiTestServer, id: string): Promise<void> {
  const nowIso = server.harness.clock.now().toISOString();
  const repo = new DispatcherRepo();
  await repo.upsert(server.harness.db, { id, userKey: id, displayName: id, laneSet: [], nowIso });
  await repo.setShiftState(server.harness.db, { dispatcherId: id, state: 'ON_SHIFT', nowIso, windowEndIso: windowEnd(nowIso), newShiftId: `shift_${id}` });
}

describe('POST /twiml/desk-join', () => {
  it('joins the claimed dispatcher, unmutes/holds off driver, and mutes AI participant', async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedDispatcher(server, 'dsp_1');
    const nowIso = server.harness.clock.now().toISOString();

    // seed campaign+checkpoint
    const campaignId = 'cmp_1';
    const targetCallId = 'cmp_1:target_1';
    await server.harness.db.execute(
      `INSERT INTO campaigns (campaign_id, status, blackboard_version, spec_json, blackboard_json, created_at, updated_at)
       VALUES ($1,'ACTIVE',1,'{}','{}',$2,$2)`,
      [campaignId, nowIso],
    );
    const checkpointJson = JSON.stringify({
      campaign_id: campaignId, target_id: 'target_1', target_call_id: targetCallId,
      target_name: 'Driver', target_phone: '+15550001111', status: 'IN_PROGRESS',
      conference_name: 'conf_1', twilio_call_sid: 'CA_DRIVER', attempt_count: 1,
      blackboard_version_seen: 0, last_utterance: null, summary: null, transcript: [],
      commitments: [], negotiation: { asked: [], offered: [], accepted: null, rejected: [] },
      next_follow_up_at: null, outcome: null, failure_reason: null, close_reason: null,
      created_at: nowIso, updated_at: nowIso,
    });
    await server.harness.db.execute(
      `INSERT INTO call_checkpoints
        (target_call_id, campaign_id, target_id, target_name, target_phone, status, attempt_count, conference_name, twilio_call_sid, checkpoint_json, created_at, updated_at)
       VALUES ($1,$2,'target_1','Driver','+15550001111','IN_PROGRESS',1,'conf_1','CA_DRIVER',$3,$4,$4)`,
      [targetCallId, campaignId, checkpointJson, nowIso],
    );

    // queue item claimed by dsp_1
    const repo = new EscalationQueueRepo();
    await repo.enqueue(server.harness.db, { id: 'q1', callId: targetCallId, campaignId, loadId: null, driverId: null, reason: 'breakdown', summary: null, severity: 'RED', arrivedAt: nowIso, nowIso });
    await server.harness.db.transaction(async (tx) => {
      await repo.claim(tx, { itemId: 'q1', dispatcherId: 'dsp_1', nowIso });
    });

    // participants: driver + ai app participant
    (server.harness.twilio as any).conferenceParticipants.push(
      { callSid: 'CA_DRIVER', to: '+15550001111', role: 'driver' },
      { callSid: 'CA_AI', to: 'app:swarm-voice', role: 'ai' },
    );

    const payload = 'queueItemId=q1&From=client%3Adispatcher_dsp_1';
    const signature = signTwilioParams('/twiml/desk-join', { queueItemId: 'q1', From: 'client:dispatcher_dsp_1' });
    const response = await server.app.inject({
      method: 'POST',
      url: '/twiml/desk-join',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<Conference');
    expect(response.body).toContain('conf_1');
    expect((server.harness.twilio as any).holdChanges).toContainEqual({ conferenceSid: 'conf_1', callSid: 'CA_DRIVER', hold: false });
    expect((server.harness.twilio as any).muteChanges).toContainEqual({ conferenceSid: 'conf_1', callSid: 'CA_AI', muted: true });
  });

  it('rejects a dispatcher who does not own the claim', async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedDispatcher(server, 'dsp_1');
    await seedDispatcher(server, 'dsp_2');
    const nowIso = server.harness.clock.now().toISOString();
    const repo = new EscalationQueueRepo();
    await repo.enqueue(server.harness.db, { id: 'q2', callId: 'call_x', loadId: null, driverId: null, reason: 'breakdown', summary: null, severity: 'RED', arrivedAt: nowIso, nowIso });
    await server.harness.db.transaction(async (tx) => { await repo.claim(tx, { itemId: 'q2', dispatcherId: 'dsp_1', nowIso }); });

    const payload = 'queueItemId=q2&From=client%3Adispatcher_dsp_2';
    const signature = signTwilioParams('/twiml/desk-join', { queueItemId: 'q2', From: 'client:dispatcher_dsp_2' });
    const response = await server.app.inject({
      method: 'POST',
      url: '/twiml/desk-join',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
      payload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('not assigned to you');
    expect((server.harness.twilio as any).muteChanges).toEqual([]);
  });
});
