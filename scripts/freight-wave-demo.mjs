#!/usr/bin/env node
/**
 * Launches the 3-load freight dispatch wave against a running Photonics server.
 *
 * Safe by default: with no --execute flag it only prints the plan.
 * Loads 2 and 3 always target the local simulator; Load 1 targets your phone
 * only when --live is passed (requires JUDGE_PHONE and explicit consent).
 *
 * Env: SWARM_BASE_URL, SWARM_API_KEY, SHIPPER_PHONE, SCHEDULED_ETA,
 *      JUDGE_PHONE (live), OWNER_PHONE (optional HITL).
 */
import { randomUUID } from 'node:crypto';

const args = new Set(process.argv.slice(2));
const execute = args.has('--execute');
const live = args.has('--live');
const baseUrl = (process.env.SWARM_BASE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const apiKey = process.env.SWARM_API_KEY;
const shipperPhone = process.env.SHIPPER_PHONE;
const judgePhone = process.env.JUDGE_PHONE;
const ownerPhone = process.env.OWNER_PHONE;
const scheduledEta =
  process.env.SCHEDULED_ETA ?? new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

if (execute && apiKey === undefined) {
  fail('SWARM_API_KEY is required with --execute');
}
if (shipperPhone === undefined) {
  fail('SHIPPER_PHONE is required');
}
if (live && judgePhone === undefined) {
  fail('JUDGE_PHONE is required with --live');
}

const loads = [
  {
    loadId: '1042',
    milestone: 'in_transit',
    phone: live ? judgePhone : 'sim:breakdown',
    goal:
      'Check in on Load 1042. Confirm the driver is safe, capture the current ' +
      'city and ETA, and escalate any breakdown immediately.',
  },
  {
    loadId: '2048',
    milestone: 'in_transit',
    phone: 'sim:in-transit',
    goal:
      'Check in on Load 2048. Confirm the driver is on schedule and capture ' +
      'the current city and ETA.',
  },
  {
    loadId: '3096',
    milestone: 'at_pickup',
    phone: 'sim:at-pickup',
    goal:
      'Check in on Load 3096 at pickup. Confirm the trailer is loaded and ' +
      'capture the BOL number and seal status.',
  },
];

console.log(`Freight wave plan (${live ? 'LIVE judge phone' : 'simulator only'})`);
console.log(`  server: ${baseUrl}`);
console.log(`  shipper: ${shipperPhone}  scheduled ETA: ${scheduledEta}`);
for (const load of loads) {
  console.log(`  Load ${load.loadId}: ${load.milestone} -> ${load.phone}`);
}
if (!execute) {
  console.log('\nDry run. Re-run with --execute to launch (add --live for Load 1).');
  process.exit(0);
}

async function request(path, init) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${path} -> ${response.status}: ${body}`);
  }
  return body.length > 0 ? JSON.parse(body) : {};
}

const launched = [];
for (const load of loads) {
  const payload = {
    plugin_id: 'freight-swarm',
    goal: load.goal,
    targets: [
      {
        id: `driver_${load.loadId}`,
        name: `Driver ${load.loadId}`,
        phone: load.phone,
        metadata: {
          load_id: load.loadId,
          milestone: load.milestone,
          shipper_phone: shipperPhone,
          scheduled_eta: scheduledEta,
        },
      },
    ],
    hitl_policy: ownerPhone !== undefined ? { user_phone: ownerPhone } : {},
  };
  const created = await request('/v1/swarms', {
    method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
    body: JSON.stringify(payload),
  });
  launched.push({ loadId: load.loadId, campaignId: created.campaign_id });
  console.log(
    `launched Load ${load.loadId}: ${created.campaign_id}` +
      (created.pin !== undefined ? ' (owner PIN issued)' : ''),
  );
}

const terminal = new Set(['BOOKED', 'COMPLETED', 'CANCELLED', 'FAILED']);
const deadline = Date.now() + 180_000;
while (Date.now() < deadline) {
  const rows = [];
  let done = 0;
  for (const item of launched) {
    const status = await request(`/v1/swarms/${item.campaignId}`);
    const loadStatus =
      status.calls?.[0]?.facts?.load_status ?? status.blackboard?.status ?? '-';
    rows.push(
      `Load ${item.loadId}: campaign=${status.blackboard.status} load=${loadStatus}`,
    );
    if (terminal.has(status.blackboard.status)) {
      done += 1;
    }
  }
  console.log(rows.join(' | '));
  if (done === launched.length) {
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
