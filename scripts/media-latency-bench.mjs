#!/usr/bin/env node
// Media latency bench: measures first_audio_ms against a running swarm-voice stack.
//
// The server does not expose a dedicated latency endpoint, so this script is
// deliberately honest about what it can measure:
//
//   * Default mode reads NDJSON latency samples from stdin. Each line is a JSON
//     object that may carry a numeric `first_audio_ms` field (lines without one
//     are ignored). Feed it captured media traces, e.g.:
//         cat traces.ndjson | node scripts/media-latency-bench.mjs --samples 20
//   * With --launch it POSTs a small campaign payload to ${baseUrl}/v1/swarms
//     before reading samples, so you can start a run and then pipe its output in:
//         cat traces.ndjson | node scripts/media-latency-bench.mjs --launch
//
// It prints p50 and p95 (nearest-rank) and exits non-zero when no samples are
// available. No dependencies; Node 18+ only.

import { createInterface } from 'node:readline';

function parseArgs(argv) {
  const options = {
    baseUrl: 'http://localhost:3001',
    samples: 20,
    apiKey: process.env.SWARM_API_KEY,
    launch: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--base-url') {
      options.baseUrl = argv[index + 1];
      index += 1;
    } else if (arg === '--samples') {
      options.samples = Number.parseInt(argv[index + 1] ?? '', 10);
      index += 1;
    } else if (arg === '--api-key') {
      options.apiKey = argv[index + 1];
      index += 1;
    } else if (arg === '--launch') {
      options.launch = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(options.samples) || options.samples <= 0) {
    throw new Error('--samples must be a positive integer');
  }
  if (options.launch && !options.apiKey) {
    throw new Error('--launch requires --api-key or SWARM_API_KEY');
  }
  return options;
}

async function launchCampaign(options) {
  const payload = {
    plugin_id: 'slot-hunt',
    goal: 'Measure first_audio_ms for a short outbound call.',
    targets: [{ id: 't1', name: 'Latency bench target', phone: '+15555550100' }],
  };
  const response = await fetch(`${options.baseUrl}/v1/swarms`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${options.apiKey}`,
      'idempotency-key': `latency-bench-${Date.now()}`,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Launch failed (${response.status}): ${body}`);
  }
  const created = await response.json();
  process.stderr.write(`launched swarm ${created.campaign_id ?? '(unknown id)'}\n`);
}

function nearestRank(sorted, percentile) {
  const rank = Math.ceil((percentile / 100) * sorted.length);
  return sorted[Math.max(0, Math.min(rank - 1, sorted.length - 1))];
}

async function readSamples(limit) {
  const samples = [];
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stderr.write(`skipping malformed line: ${trimmed}\n`);
      continue;
    }
    const value = parsed?.first_audio_ms;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      continue;
    }
    samples.push(value);
    if (samples.length >= limit) {
      break;
    }
  }
  return samples;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.launch) {
    await launchCampaign(options);
  }

  const samples = await readSamples(options.samples);
  if (samples.length === 0) {
    process.stderr.write(
      'No first_audio_ms samples found. Pipe NDJSON with a numeric first_audio_ms field on stdin.\n',
    );
    process.exitCode = 1;
    return;
  }

  const sorted = [...samples].sort((left, right) => left - right);
  const p50 = nearestRank(sorted, 50);
  const p95 = nearestRank(sorted, 95);
  process.stdout.write(
    `samples=${sorted.length} min=${sorted[0]} p50=${p50} p95=${p95} max=${sorted[sorted.length - 1]}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
