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
  const [userPhone, setUserPhone] = useState('');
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
    const trimmedUserPhone = userPhone.trim();
    void onLaunch({
      plugin_id: pluginId.trim() || 'quote-swarm',
      goal: trimmedGoal,
      targets: parsed.targets,
      fan_in_mode: fanInMode,
      commit_authority: commitAuthority,
      ...(trimmedUserPhone.length > 0
        ? {
            hitl_policy: {
              ring_timeout_ms: 14_000,
              coalesce_window_ms: 5_000,
              sms_fallback: true,
              user_phone: trimmedUserPhone,
            },
          }
        : {}),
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
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          {UI_STRINGS.launchSectionTitle}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-ink-muted">{UI_STRINGS.presetLabel}:</span>
          {LAUNCH_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset)}
              className="rounded-md border border-surface-muted bg-surface-elevated px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label
            htmlFor="launch-plugin-id"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
            {UI_STRINGS.pluginIdLabel}
          </label>
          <input
            id="launch-plugin-id"
            type="text"
            value={pluginId}
            onChange={(e) => setPluginId(e.target.value)}
            className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </div>

        <div className="sm:col-span-5">
          <label
            htmlFor="launch-goal"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
            {UI_STRINGS.goalLabel}
          </label>
          <input
            id="launch-goal"
            type="text"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder={UI_STRINGS.goalPlaceholder}
            className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </div>

        <div className="sm:col-span-4">
          <label
            htmlFor="launch-targets"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
            {UI_STRINGS.targetsLabel}
          </label>
          <textarea
            id="launch-targets"
            rows={2}
            value={targetsText}
            onChange={(e) => setTargetsText(e.target.value)}
            placeholder={UI_STRINGS.targetsPlaceholder}
            className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-xs text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </div>

        <div className="sm:col-span-4">
          <label
            htmlFor="launch-fan-in-mode"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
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
            className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
          >
            <option value="FIRST_MATCH">{UI_STRINGS.fanInFirstMatch}</option>
            <option value="COLLECT_AND_RANK">{UI_STRINGS.fanInCollectAndRank}</option>
            <option value="INFO_ONLY">{UI_STRINGS.fanInInfoOnly}</option>
          </select>
        </div>

        <div className="sm:col-span-4">
          <label
            htmlFor="launch-commit-authority"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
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
            className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
          >
            <option value="AUTO_COMMIT">{UI_STRINGS.authorityAutoCommit}</option>
            <option value="REQUIRE_USER_APPROVAL">
              {UI_STRINGS.authorityRequireApproval}
            </option>
            <option value="READ_ONLY">{UI_STRINGS.authorityReadOnly}</option>
          </select>
        </div>

        <div className="sm:col-span-4">
          <label
            htmlFor="launch-user-phone"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
            {UI_STRINGS.userPhoneLabel}
          </label>
          <input
            id="launch-user-phone"
            type="tel"
            value={userPhone}
            onChange={(e) => setUserPhone(e.target.value)}
            placeholder={UI_STRINGS.userPhonePlaceholder}
            className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-12">
          {validationError !== null ? (
            <p
              role="status"
              aria-live="assertive"
              className="text-xs font-medium text-status-danger"
            >
              {validationError}
            </p>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={disabled || submitting}
            className="rounded-lg bg-accent-primary px-4 py-2 text-sm font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
          >
            {submitting ? UI_STRINGS.launchingButton : UI_STRINGS.launchButton}
          </button>
        </div>
      </form>
    </section>
  );
}
