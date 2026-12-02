import type { CallCheckpoint, SharedBlackboard } from '@swarm-voice/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BlackboardHeader } from '../components/BlackboardHeader';
import { BrowserLinePanel } from '../components/BrowserLinePanel';
import { CallCard } from '../components/CallCard';
import { HitlInbox } from '../components/HitlInbox';
import { LaunchBar } from '../components/LaunchBar';
import { UI_STRINGS } from '../strings';

describe('LaunchBar', () => {
  it('validates empty goal and populates presets', async () => {
    const onLaunch = vi.fn(async () => {});
    render(<LaunchBar disabled={false} onLaunch={onLaunch} />);

    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.launchButton }));
    expect(screen.getByRole('status')).toHaveTextContent(
      UI_STRINGS.goalRequiredError,
    );
    expect(onLaunch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Quote Swarm' }));
    const goalInput = screen.getByLabelText(UI_STRINGS.goalLabel);
    expect(goalInput).toHaveValue(
      'Find the lowest same-day windshield replacement quote under $400.',
    );

    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.launchButton }));
    await waitFor(() => {
      expect(onLaunch).toHaveBeenCalledTimes(1);
    });
  });
});

describe('BlackboardHeader', () => {
  it('renders blackboard version, lock status role, and best candidate', () => {
    const blackboard: SharedBlackboard = {
      campaign_id: 'cmp-1',
      status: 'LOCKED',
      blackboard_version: 4,
      directive: 'COMMIT_LOCKED',
      best_candidate: {
        target_call_id: 'call-1',
        target_name: 'AutoGlass Pro',
        score: 95,
        facts: { quote_usd: 280 },
        updated_at: '2026-12-02T12:00:00Z',
      },
      lock_state: {
        status: 'LOCKED',
        holder_call_id: 'call-1',
        lease_token: 'lease-1',
        lock_expires_at: '2026-12-02T12:01:00Z',
      },
      verified_user_facts: { zip_code: '94103' },
      active_call_count: 2,
      updated_at: '2026-12-02T12:00:00Z',
    };

    render(
      <BlackboardHeader
        blackboard={blackboard}
        commitAuthority="AUTO_COMMIT"
        streamConnected={true}
        cancelling={false}
        approving={false}
        onCancelSwarm={vi.fn()}
        onApproveCandidate={vi.fn()}
      />,
    );

    expect(screen.getByText('v4')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(UI_STRINGS.lockLocked);
    expect(screen.getByText('AutoGlass Pro (95)')).toBeInTheDocument();
  });
});

describe('CallCard', () => {
  it('renders checkpoint details and invokes takeover', () => {
    const onTakeover = vi.fn();
    const call: CallCheckpoint = {
      target_call_id: 'call-1',
      campaign_id: 'cmp-1',
      target_id: 'target-1',
      target_name: 'AutoGlass Pro',
      target_phone: 'client:browser-line-1',
      status: 'IN_PROGRESS',
      counterparty_type: 'HUMAN',
      attempt_count: 1,
      last_blackboard_version: 4,
      facts: { quote_usd: 280 },
      resume_anchor: null,
      callback_at: null,
      updated_at: '2026-12-02T12:00:00Z',
    };

    render(
      <CallCard
        call={call}
        isLockHolder={true}
        transcripts={[]}
        takingOver={false}
        onTakeover={onTakeover}
      />,
    );

    expect(screen.getByText('AutoGlass Pro')).toBeInTheDocument();
    expect(screen.getByText('IN_PROGRESS')).toBeInTheDocument();
    expect(screen.getByText('280')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.takeoverButton }));
    expect(onTakeover).toHaveBeenCalledWith('call-1');
  });
});

describe('HitlInbox', () => {
  it('announces urgent prompt with role=status and submits fact', async () => {
    const onSubmitFacts = vi.fn(async () => {});
    render(
      <HitlInbox
        prompts={[
          {
            factKeyHash: 'hash-1',
            targetCallId: 'call-1',
            missingFactKeys: ['vin_last_4'],
            occurredAt: '2026-12-02T12:00:00Z',
          },
        ]}
        onSubmitFacts={onSubmitFacts}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      UI_STRINGS.hitlUrgentBanner,
    );

    const input = screen.getByLabelText('vin_last_4');
    fireEvent.change(input, { target: { value: '8842' } });
    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.hitlSubmit }));

    await waitFor(() => {
      expect(onSubmitFacts).toHaveBeenCalledWith({ vin_last_4: '8842' });
    });
  });
});

describe('BrowserLinePanel', () => {
  it('renders ringing and connected line controls', () => {
    const onAnswerLine = vi.fn();
    const onToggleMute = vi.fn();
    const onHangupLine = vi.fn();

    render(
      <BrowserLinePanel
        lines={[
          {
            id: 'browser-line-1',
            identity: 'client:browser-line-1',
            status: 'RINGING',
            muted: false,
            errorMessage: null,
          },
          {
            id: 'browser-line-2',
            identity: 'client:browser-line-2',
            status: 'CONNECTED',
            muted: false,
            errorMessage: null,
          },
        ]}
        adding={false}
        apiKeyReady={true}
        onAddLine={vi.fn()}
        onAnswerLine={onAnswerLine}
        onToggleMute={onToggleMute}
        onHangupLine={onHangupLine}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.lineAnswer }));
    expect(onAnswerLine).toHaveBeenCalledWith('browser-line-1');

    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.lineMute }));
    expect(onToggleMute).toHaveBeenCalledWith('browser-line-2');

    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.lineHangup }));
    expect(onHangupLine).toHaveBeenCalledWith('browser-line-2');
  });
});
