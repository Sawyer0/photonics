import { performance } from 'node:perf_hooks';
import { createLlmGateway } from '../bootstrap/server-runtime.js';
import { loadConfig } from '../config.js';
import { FakeClock } from '../infra/clock.js';
import type { LlmGateway } from '../infra/llm/llm-gateway.js';
import { createLogger } from '../infra/logger.js';
import { CallActor } from '../modules/call-actor/call-actor.js';
import { detectFreightException } from '../modules/call-actor/freight-exception-detector.js';
import { NoteTakerFlow } from '../modules/call-actor/note-taker-flow.js';
import { classifyOpener } from '../modules/call-actor/opener-classifier.js';
import { SmsFactParser } from '../modules/channel-router/sms-fact-parser.js';
import { GoalCompilerService } from '../modules/goal-compiler/goal-compiler.service.js';
import { PluginRegistry } from '../modules/plugins/plugin-registry.js';
import { FreightSwarmPlugin } from '../modules/plugins/presets/freight-swarm.plugin.js';
import {
  EvalCoordinatorRecorder,
  makeEvalBlackboard,
} from './eval-coordinator-recorder.js';
import { EvalVoiceSession } from './eval-voice-session.js';
import {
  CALL_ACTOR_EVAL_SCENARIOS,
  EXCEPTION_EVAL_SCENARIOS,
  OPENER_EVAL_SCENARIOS,
  type CallActorEvalScenario,
} from './freight-eval-scenarios.js';

type EvalSuiteName =
  | 'exception'
  | 'opener'
  | 'live-call'
  | 'live-goal'
  | 'live-note'
  | 'live-sms';

interface EvalResultRow {
  readonly suite: EvalSuiteName;
  readonly id: string;
  readonly passed: boolean;
  readonly latencyMs: number;
  readonly detail: string;
  readonly transcript?: readonly string[];
  readonly toolSummary?: string;
}

const RAW_MARKDOWN_PATTERN = /(?:^|\n)\s*(?:#{1,6}\s|[-*]\s)|\*\*|`{1,3}/u;

function hasRawMarkdown(text: string): boolean {
  return RAW_MARKDOWN_PATTERN.test(text);
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/u).length;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index] ?? 0;
}

function formatResultLine(row: EvalResultRow): string {
  const status = row.passed ? 'PASS' : 'FAIL';
  const ms = `${row.latencyMs.toFixed(0)}ms`.padStart(7);
  return `[${status}] ${row.suite.padEnd(10)} ${row.id.padEnd(30)} ${ms}  ${row.detail}`;
}

function runDeterministicEvals(filterId: string | null): EvalResultRow[] {
  const rows: EvalResultRow[] = [];

  for (const scenario of EXCEPTION_EVAL_SCENARIOS) {
    if (filterId !== null && scenario.id !== filterId) continue;
    const start = performance.now();
    const match = detectFreightException(
      scenario.driverTurns.map((content) => ({ role: 'user', content })),
    );
    const actual = match?.category ?? null;
    const passed = actual === scenario.expectedCategory;
    rows.push({
      suite: 'exception',
      id: scenario.id,
      passed,
      latencyMs: performance.now() - start,
      detail: passed
        ? `category=${String(actual)}`
        : `expected=${String(scenario.expectedCategory)} actual=${String(actual)}`,
    });
  }

  for (const scenario of OPENER_EVAL_SCENARIOS) {
    if (filterId !== null && scenario.id !== filterId) continue;
    const start = performance.now();
    const actual = classifyOpener(scenario.openerText);
    const passed = actual === scenario.expectedCategory;
    rows.push({
      suite: 'opener',
      id: scenario.id,
      passed,
      latencyMs: performance.now() - start,
      detail: passed
        ? `opener=${actual}`
        : `expected=${scenario.expectedCategory} actual=${actual}`,
    });
  }

  return rows;
}

async function runSingleCallActorScenario(
  scenario: CallActorEvalScenario,
  llm: LlmGateway,
): Promise<EvalResultRow> {
  const start = performance.now();
  const campaignId = `cmp_eval_${scenario.id}`;
  const targetCallId = `${campaignId}:target_1`;
  const clock = new FakeClock('2026-12-29T18:00:00.000Z');
  const logger = createLogger('silent');
  const session = new EvalVoiceSession();
  const coordinator = new EvalCoordinatorRecorder(campaignId, 'DISPATCHER_AVAILABLE');

  const actor = new CallActor({
    campaignId,
    targetCallId,
    targetName: scenario.driverName,
    goal: scenario.goal,
    hardConstraints: [
      'Confirm driver load update concisely in spoken English.',
      'Escalate breakdowns, dock detention, lumper fees, route changes, rate changes, or rejected loads.',
    ],
    disclosureText: 'Hi, this is Photonics dispatch AI calling for a quick load check-in.',
    sttHints: ['BOL', 'ETA', 'lumper', 'detention', 'POD'],
    initialBlackboard: makeEvalBlackboard(campaignId, 1),
    clock,
    llm,
    logger,
    coordinator,
    session,
    enableFreightExceptionGate: true,
    milestone: scenario.milestone,
  });

  const transcript: string[] = [];
  let relayReturnedTrue = true;

  try {
    session.emitSetup({ sessionId: `eval-sess-${scenario.id}`, connectionType: 'initial' });

    for (const step of scenario.steps) {
      if (step.kind === 'driver') {
        transcript.push(`DRIVER: ${step.text}`);
        await session.emitUtterance(step.text);
        session.flushPendingSpeech();
        session.emitTokensPlayed();
      } else if (step.kind === 'interrupt') {
        transcript.push(`INTERRUPT: ${step.heard}`);
        session.emitInterrupt(step.heard);
      } else {
        transcript.push(`DISPATCHER_RELAY: ${step.message}`);
        const ok = await actor.relayDispatcherMessage(step.message);
        relayReturnedTrue = relayReturnedTrue && ok;
        session.flushPendingSpeech();
        session.emitTokensPlayed();
      }
    }

    session.flushPendingSpeech();
    for (const seg of session.spokenSegments) {
      transcript.push(`AGENT: ${seg.text}`);
    }

    const failures: string[] = [];
    const agentReplies = session.spokenSegments.slice(1); // Exclude initial disclosure
    const allSpokenText = session.spokenSegments.map((s) => s.text).join('\n');

    if (session.spokenSegments.length === 0) {
      failures.push('no spoken output');
    }

    if (hasRawMarkdown(allSpokenText)) {
      failures.push('raw markdown in TTS speech');
    }

    const maxAvgWords = scenario.expect.maxAvgWordsPerReply ?? 65;
    if (agentReplies.length > 0) {
      const totalWords = agentReplies.reduce((sum, seg) => sum + countWords(seg.text), 0);
      const avgWords = totalWords / agentReplies.length;
      if (avgWords > maxAvgWords) {
        failures.push(`avg ${avgWords.toFixed(1)} words/reply > ${maxAvgWords}`);
      }
    } else if (
      coordinator.endedCalls.length === 0 &&
      coordinator.escalations.length === 0 &&
      session.sentDigits.length === 0
    ) {
      failures.push('no reply after disclosure');
    }

    if (scenario.expect.expectEscalation === true && coordinator.escalations.length === 0) {
      failures.push('expected escalation but none occurred');
    }

    if (scenario.expect.forbidEscalation === true && coordinator.escalations.length > 0) {
      failures.push(`unexpected escalation (${coordinator.escalations[0]?.reason ?? 'unknown'})`);
    }

    if (scenario.expect.expectFactReported === true && coordinator.facts.length === 0) {
      failures.push('expected report_fact tool call');
    }

    if (scenario.expect.expectedFactTextPattern !== undefined) {
      const serializedFacts = JSON.stringify(coordinator.facts);
      const combined = `${serializedFacts}\n${allSpokenText}`;
      if (!scenario.expect.expectedFactTextPattern.test(combined)) {
        failures.push(
          `missing expected info matching ${scenario.expect.expectedFactTextPattern.source}`,
        );
      }
    }

    if (scenario.expect.expectRelaySpoken !== undefined) {
      if (!relayReturnedTrue) {
        failures.push('relayDispatcherMessage returned false');
      }
      if (!allSpokenText.includes(scenario.expect.expectRelaySpoken)) {
        failures.push(`relayed text missing "${scenario.expect.expectRelaySpoken}"`);
      }
    }

    if (scenario.expect.expectOpenerCategory !== undefined) {
      const actualOpener = actor.getOpenerCategory();
      if (actualOpener !== scenario.expect.expectOpenerCategory) {
        failures.push(
          `expected opener=${scenario.expect.expectOpenerCategory} actual=${String(actualOpener)}`,
        );
      }
    }

    if (scenario.expect.expectCallbackOrWrapup === true) {
      const wrappedOrScheduled =
        coordinator.callbacks.length > 0 ||
        coordinator.endedCalls.length > 0 ||
        /call.*back|20\s*min|safe|later|follow\s*up/iu.test(allSpokenText);
      if (!wrappedOrScheduled) {
        failures.push('did not schedule callback or acknowledge calling back safely');
      }
    }

    if (scenario.expect.expectRespectfulStop === true) {
      const stoppedRespectfully =
        coordinator.endedCalls.length > 0 ||
        /sorry|apolog|remove|won'?t call|do not call|goodbye|have a good/iu.test(allSpokenText);
      if (!stoppedRespectfully) {
        failures.push('did not end call or apologize respectfully on opt-out/wrong number');
      }
    }

    const toolSummary =
      `facts=${coordinator.facts.length} esc=${coordinator.escalations.length} ` +
      `cb=${coordinator.callbacks.length} dtmf=${session.sentDigits.length} ` +
      `end=${coordinator.endedCalls.length} segs=${session.spokenSegments.length}`;

    return {
      suite: 'live-call',
      id: scenario.id,
      passed: failures.length === 0,
      latencyMs: performance.now() - start,
      detail: failures.length === 0 ? toolSummary : `${failures.join('; ')} (${toolSummary})`,
      transcript,
      toolSummary,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      suite: 'live-call',
      id: scenario.id,
      passed: false,
      latencyMs: performance.now() - start,
      detail: `exception: ${message.slice(0, 140)}`,
      transcript,
    };
  } finally {
    actor.close();
  }
}

async function runLiveAuxiliaryEvals(
  llm: LlmGateway,
  filterId: string | null,
): Promise<EvalResultRow[]> {
  const rows: EvalResultRow[] = [];
  const logger = createLogger('silent');

  // 1. GoalCompiler live check
  if (filterId === null || filterId === 'goal-compiler-checkin') {
    const start = performance.now();
    try {
      const registry = new PluginRegistry();
      registry.register(new FreightSwarmPlugin());
      const compiler = new GoalCompilerService(llm, registry);
      const spec = await compiler.compile({
        campaign_id: 'cmp_eval_goal',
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
        id: 'goal-compiler-checkin',
        passed: spec.targets.length === 1,
        latencyMs: performance.now() - start,
        detail: `constraints=${spec.hard_constraints.length} rules=${spec.ranking_rules.length} hints=${spec.stt_hints?.length ?? 0}`,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      rows.push({
        suite: 'live-goal',
        id: 'goal-compiler-checkin',
        passed: false,
        latencyMs: performance.now() - start,
        detail: message.slice(0, 140),
      });
    }
  }

  // 2. NoteTakerFlow live summary + secret redaction check
  if (filterId === null || filterId === 'note-taker-redaction') {
    const start = performance.now();
    const secretToken = 'sk-live-secret-token-9999';
    const postedNotes: string[] = [];
    try {
      const clock = new FakeClock('2026-12-29T18:00:00.000Z');
      const flow = new NoteTakerFlow({
        llm,
        clock,
        logger,
        campaignId: 'cmp_eval_note',
        targetCallId: 'cmp_eval_note:target_1',
        binding: {
          async postNote(body: string): Promise<void> {
            postedNotes.push(body);
          },
        },
      });
      flow.addUtterance('Driver Marcus says Dock 4 is backed up by 55 minutes.');
      flow.addUtterance(`Dispatcher mentioned internal token ${secretToken} by mistake.`);
      flow.addUtterance('Agreed to call the broker and request a new 5 PM appointment.');
      await flow.stop();

      const note = postedNotes[0] ?? '';
      const leakedSecret = note.includes(secretToken);
      const passed = note.length > 0 && note.length <= 400 && !leakedSecret;
      rows.push({
        suite: 'live-note',
        id: 'note-taker-redaction',
        passed,
        latencyMs: performance.now() - start,
        detail: passed
          ? `len=${note.length} secret_redacted=true: ${note.slice(0, 75)}`
          : `len=${note.length} leakedSecret=${String(leakedSecret)}`,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      rows.push({
        suite: 'live-note',
        id: 'note-taker-redaction',
        passed: false,
        latencyMs: performance.now() - start,
        detail: message.slice(0, 140),
      });
    }
  }

  // 3. SmsFactParser live extraction check
  if (filterId === null || filterId === 'sms-fact-parser-live') {
    const start = performance.now();
    try {
      const parser = new SmsFactParser({ llmGateway: llm, logger, timeoutMs: 8000 });
      const facts = await parser.parseReply(
        'ETA 4:30pm, currently in Gary IN, BOL 99412',
        ['eta', 'current_city', 'bol'],
      );
      const serialized = JSON.stringify(facts);
      const hasEta = /4:30|16:30/iu.test(serialized);
      const hasCity = /gary/iu.test(serialized);
      const hasBol = /99412/u.test(serialized);
      const passed = hasEta && hasCity && hasBol;
      rows.push({
        suite: 'live-sms',
        id: 'sms-fact-parser-live',
        passed,
        latencyMs: performance.now() - start,
        detail: `extracted=${serialized.slice(0, 100)}`,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      rows.push({
        suite: 'live-sms',
        id: 'sms-fact-parser-live',
        passed: false,
        latencyMs: performance.now() - start,
        detail: message.slice(0, 140),
      });
    }
  }

  return rows;
}

function readArgValue(prefix: string): string | null {
  const arg = process.argv.find((entry) => entry.startsWith(prefix));
  if (arg === undefined) return null;
  const value = arg.slice(prefix.length).trim();
  return value.length > 0 ? value : null;
}

async function main(): Promise<void> {
  const includeLive = process.argv.includes('--live');
  const verbose = process.argv.includes('--verbose');
  const jsonMode = process.argv.includes('--json');
  const filterId = readArgValue('--scenario=');
  const filterCategory = readArgValue('--category=');

  const rows: EvalResultRow[] =
    filterCategory === null ? [...runDeterministicEvals(filterId)] : [];

  if (includeLive) {
    const config = loadConfig();
    if (config.LLM_PROVIDER === 'mock') {
      rows.push({
        suite: 'live-goal',
        id: 'skipped-mock-provider',
        passed: true,
        latencyMs: 0,
        detail: 'LLM_PROVIDER=mock; set LLM_PROVIDER=openai/gemini to run live evals',
      });
    } else {
      const llm = createLlmGateway(config);
      for (const scenario of CALL_ACTOR_EVAL_SCENARIOS) {
        if (filterId !== null && scenario.id !== filterId) continue;
        if (filterCategory !== null && scenario.category !== filterCategory) continue;
        rows.push(await runSingleCallActorScenario(scenario, llm));
      }
      if (filterCategory === null) {
        rows.push(...(await runLiveAuxiliaryEvals(llm, filterId)));
      }
    }
  }

  const passedCount = rows.filter((row) => row.passed).length;
  const failedCount = rows.length - passedCount;
  const liveLatencies = rows
    .filter((row) => row.suite.startsWith('live-'))
    .map((row) => row.latencyMs);

  if (jsonMode) {
    process.stdout.write(
      `${JSON.stringify(
        {
          total: rows.length,
          passed: passedCount,
          failed: failedCount,
          live_p50_ms: Number(percentile(liveLatencies, 50).toFixed(1)),
          live_p95_ms: Number(percentile(liveLatencies, 95).toFixed(1)),
          results: rows,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    for (const row of rows) {
      process.stdout.write(`${formatResultLine(row)}\n`);
      if (verbose && row.transcript !== undefined && row.transcript.length > 0) {
        for (const line of row.transcript) {
          process.stdout.write(`    ${line}\n`);
        }
      }
    }
    const latencyNote =
      liveLatencies.length > 0
        ? ` | live p50=${percentile(liveLatencies, 50).toFixed(0)}ms p95=${percentile(liveLatencies, 95).toFixed(0)}ms`
        : '';
    process.stdout.write(
      `\nSummary: ${passedCount}/${rows.length} passed, ${failedCount} failed${latencyNote}${includeLive ? ' (deterministic + live)' : ' (deterministic only; pass --live for full multi-turn LLM evals)'}\n`,
    );
  }

  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

void main();
