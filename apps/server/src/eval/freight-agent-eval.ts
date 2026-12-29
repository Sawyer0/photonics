import { performance } from 'node:perf_hooks';
import { createLlmGateway } from '../bootstrap/server-runtime.js';
import { loadConfig } from '../config.js';
import { detectFreightException } from '../modules/call-actor/freight-exception-detector.js';
import { GoalCompilerService } from '../modules/goal-compiler/goal-compiler.service.js';
import { PluginRegistry } from '../modules/plugins/plugin-registry.js';
import { FreightSwarmPlugin } from '../modules/plugins/presets/freight-swarm.plugin.js';
import {
  EXCEPTION_EVAL_SCENARIOS,
  LIVE_TURN_EVAL_SCENARIOS,
} from './freight-eval-scenarios.js';

interface EvalResultRow {
  readonly suite: 'exception' | 'live-goal' | 'live-turn';
  readonly id: string;
  readonly passed: boolean;
  readonly latencyMs: number;
  readonly detail: string;
}

function formatResultLine(row: EvalResultRow): string {
  const status = row.passed ? 'PASS' : 'FAIL';
  const ms = `${row.latencyMs.toFixed(1)}ms`.padStart(8);
  return `[${status}] ${row.suite.padEnd(10)} ${row.id.padEnd(26)} ${ms}  ${row.detail}`;
}

function runExceptionEvals(): EvalResultRow[] {
  const rows: EvalResultRow[] = [];
  for (const scenario of EXCEPTION_EVAL_SCENARIOS) {
    const start = performance.now();
    const match = detectFreightException([
      { role: 'user', content: scenario.driverUtterance },
    ]);
    const latencyMs = performance.now() - start;
    const actual = match?.category ?? null;
    const passed = actual === scenario.expectedCategory;
    rows.push({
      suite: 'exception',
      id: scenario.id,
      passed,
      latencyMs,
      detail: passed
        ? `expected=${String(scenario.expectedCategory)}`
        : `expected=${String(scenario.expectedCategory)} actual=${String(actual)}`,
    });
  }
  return rows;
}

async function runLiveEvals(): Promise<EvalResultRow[]> {
  const config = loadConfig();
  if (config.LLM_PROVIDER === 'mock') {
    return [
      {
        suite: 'live-goal',
        id: 'skipped-mock-provider',
        passed: true,
        latencyMs: 0,
        detail: 'LLM_PROVIDER=mock; set LLM_PROVIDER=openai/gemini to run live LLM evals',
      },
    ];
  }

  const llm = createLlmGateway(config);
  const registry = new PluginRegistry();
  registry.register(new FreightSwarmPlugin());
  const compiler = new GoalCompilerService(llm, registry);
  const rows: EvalResultRow[] = [];

  const goalStart = performance.now();
  try {
    const spec = await compiler.compile({
      campaign_id: 'cmp_eval_001',
      plugin_id: 'freight-swarm',
      raw_goal: 'Call drivers for in_transit check-in and capture ETA, location, and delays.',
      targets: [
        {
          id: 'target_eval_1',
          name: 'Eval Driver',
          phone: 'sim:eval-driver-1',
          metadata: {
            load_id: 'LD-EVAL-1',
            milestone: 'in_transit',
            scheduled_eta: '2026-12-29T20:00:00.000Z',
          },
        },
      ],
      hitl_policy: { sms_fallback: false },
    });
    rows.push({
      suite: 'live-goal',
      id: 'compile-checkin-goal',
      passed: spec.targets.length === 1,
      latencyMs: performance.now() - goalStart,
      detail: `constraints=${spec.hard_constraints.length} rules=${spec.ranking_rules.length} hints=${spec.stt_hints?.length ?? 0}`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    rows.push({
      suite: 'live-goal',
      id: 'compile-checkin-goal',
      passed: false,
      latencyMs: performance.now() - goalStart,
      detail: message.slice(0, 140),
    });
  }

  for (const scenario of LIVE_TURN_EVAL_SCENARIOS) {
    const start = performance.now();
    try {
      let spoken = '';
      for await (const chunk of llm.streamChat({
        messages: [
          {
            role: 'system',
            content:
              'You are a freight dispatch voice agent on a live phone call. Reply in one or two short spoken sentences with no markdown.',
          },
          { role: 'user', content: scenario.driverUtterance },
        ],
        maxOutputTokens: 512,
      })) {
        if (chunk.text.length > 0) {
          spoken += chunk.text;
        }
      }
      const trimmed = spoken.trim();
      const wordCount = trimmed.length === 0 ? 0 : trimmed.split(/\s+/u).length;
      const passed = wordCount > 0 && wordCount <= scenario.maxWords;
      rows.push({
        suite: 'live-turn',
        id: scenario.id,
        passed,
        latencyMs: performance.now() - start,
        detail: `${wordCount} words (max ${scenario.maxWords}): ${trimmed.slice(0, 80)}`,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      rows.push({
        suite: 'live-turn',
        id: scenario.id,
        passed: false,
        latencyMs: performance.now() - start,
        detail: message.slice(0, 140),
      });
    }
  }

  return rows;
}

async function main(): Promise<void> {
  const includeLive = process.argv.includes('--live');
  const rows: EvalResultRow[] = [...runExceptionEvals()];
  if (includeLive) {
    rows.push(...(await runLiveEvals()));
  }

  for (const row of rows) {
    process.stdout.write(`${formatResultLine(row)}\n`);
  }

  const passedCount = rows.filter((row) => row.passed).length;
  const failedCount = rows.length - passedCount;
  process.stdout.write(
    `\nSummary: ${passedCount}/${rows.length} passed, ${failedCount} failed${includeLive ? ' (deterministic + live)' : ' (deterministic only; pass --live for LLM evals)'}\n`,
  );
  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

void main();
