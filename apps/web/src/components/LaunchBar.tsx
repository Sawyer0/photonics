import {
  CommitAuthoritySchema,
  FanInModeSchema,
  type CommitAuthority,
  type CreateSwarmRequest,
  type FanInMode,
  type TargetSpec,
} from '@swarm-voice/contracts';
import { useState, type FormEvent } from 'react';
import { LAUNCH_PRESETS, type LaunchPreset } from '../lib/presets';
import { UI_STRINGS } from '../strings';

export interface LaunchBarProps {
  readonly disabled: boolean;
  readonly onLaunch: (request: CreateSwarmRequest) => Promise<void>;
}

function parseTargets(rawText: string): {
  targets: TargetSpec[];
  error: string | null;
} {
  const lines = rawText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { targets: [], error: UI_STRINGS.targetsRequiredError };
  }

  const targets: TargetSpec[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    const commaIdx = line.indexOf(',');
    if (commaIdx <= 0 || commaIdx === line.length - 1) {
      return { targets: [], error: UI_STRINGS.targetLineFormatError };
    }
    const name = line.slice(0, commaIdx).trim();
    const phone = line.slice(commaIdx + 1).trim();
    if (name.length === 0 || phone.length === 0) {
      return { targets: [], error: UI_STRINGS.targetLineFormatError };
    }
    targets.push({
      id: `target-${i + 1}`,
      name,
      phone,
      metadata: {},
    });
  }

  return { targets, error: null };
}

export function LaunchBar({ disabled, onLaunch }: LaunchBarProps) {
  const [pluginId, setPluginId] = useState('quote-swarm');
  const [fanInMode, setFanInMode] = useState<FanInMode>('FIRST_MATCH');
  const [commitAuthority, setCommitAuthority] =
    useState<CommitAuthority>('AUTO_COMMIT');
  const [goal, setGoal] = useState('');
  const [targetsText, setTargetsText] = useState(
    'Line 1, client:browser-line-1\nLine 2, client:browser-line-2',
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const applyPreset = (preset: LaunchPreset) => {
    setPluginId(preset.pluginId);
    setGoal(preset.goal);
    setTargetsText(preset.targetsText);
    setValidationError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedGoal = goal.trim();
    if (trimmedGoal.length === 0) {
      setValidationError(UI_STRINGS.goalRequiredError);
      return;
    }

    const parsed = parseTargets(targetsText);
    if (parsed.error !== null) {
      setValidationError(parsed.error);
      return;
    }

    setValidationError(null);
    setSubmitting(true);
    void onLaunch({
      plugin_id: pluginId.trim() || 'quote-swarm',
      goal: trimmedGoal,
      targets: parsed.targets,
      fan_in_mode: fanInMode,
      commit_authority: commitAuthority,
    })
      .catch((err: unknown) => {
        setValidationError(
          err instanceof Error ? err.message : UI_STRINGS.launchFailedError,
        );
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <h2 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
          {UI_STRINGS.launchSectionTitle}
        </h2>
        <div className="flex flex-wrap gap-1.5">
          {LAUNCH_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset)}
              className="rounded-sm border border-line bg-raised px-2 py-1 text-xs font-medium text-ink outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-accent"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="launch-plugin-id" className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.pluginIdLabel}
          </label>
          <input
            id="launch-plugin-id"
            type="text"
            value={pluginId}
            onChange={(e) => setPluginId(e.target.value)}
            className="w-full min-w-0 rounded-sm border border-control bg-canvas px-2.5 py-1.5 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="launch-goal" className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.goalLabel}
          </label>
          <input
            id="launch-goal"
            type="text"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder={UI_STRINGS.goalPlaceholder}
            className="w-full min-w-0 rounded-sm border border-control bg-canvas px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="launch-targets" className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.targetsLabel}
          </label>
          <textarea
            id="launch-targets"
            rows={3}
            value={targetsText}
            onChange={(e) => setTargetsText(e.target.value)}
            placeholder={UI_STRINGS.targetsPlaceholder}
            className="w-full min-w-0 resize-y rounded-sm border border-control bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="launch-fan-in-mode" className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.fanInModeLabel}
          </label>
          <select
            id="launch-fan-in-mode"
            value={fanInMode}
            onChange={(event) => {
              const parsed = FanInModeSchema.safeParse(event.target.value);
              if (parsed.success) {
                setFanInMode(parsed.data);
              }
            }}
            className="w-full min-w-0 rounded-sm border border-control bg-canvas px-2.5 py-1.5 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <option value="FIRST_MATCH">{UI_STRINGS.fanInFirstMatch}</option>
            <option value="COLLECT_AND_RANK">{UI_STRINGS.fanInCollectAndRank}</option>
            <option value="INFO_ONLY">{UI_STRINGS.fanInInfoOnly}</option>
          </select>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="launch-commit-authority" className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.commitAuthorityLabel}
          </label>
          <select
            id="launch-commit-authority"
            value={commitAuthority}
            onChange={(event) => {
              const parsed = CommitAuthoritySchema.safeParse(event.target.value);
              if (parsed.success) {
                setCommitAuthority(parsed.data);
              }
            }}
            className="w-full min-w-0 rounded-sm border border-control bg-canvas px-2.5 py-1.5 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <option value="AUTO_COMMIT">{UI_STRINGS.authorityAutoCommit}</option>
            <option value="REQUIRE_USER_APPROVAL">
              {UI_STRINGS.authorityRequireApproval}
            </option>
            <option value="READ_ONLY">{UI_STRINGS.authorityReadOnly}</option>
          </select>
        </div>

        {validationError !== null ? (
          <p
            role="status"
            aria-live="assertive"
            className="text-xs font-medium text-danger"
          >
            {validationError}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={disabled || submitting}
          className="w-full rounded-sm bg-accent px-3 py-2 text-sm font-semibold text-on-accent outline-none hover:bg-accent-strong focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? UI_STRINGS.launchingButton : UI_STRINGS.launchButton}
        </button>
      </form>
    </section>
  );
}
