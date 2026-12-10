import type {
  CallCheckpoint,
  ListSwarmsResponse,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import { SwarmClient } from '@swarm-voice/sdk';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BlackboardHeader } from '../components/BlackboardHeader';
import { BrowserLinePanel } from '../components/BrowserLinePanel';
import { CallCard } from '../components/CallCard';
import { CampaignSwitcher } from '../components/CampaignSwitcher';
import { HitlInbox } from '../components/HitlInbox';
import { LaunchBar } from '../components/LaunchBar';
import { NearMissCard } from '../components/NearMissCard';
import { SwarmControlRoom } from '../components/SwarmControlRoom';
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

describe('CampaignSwitcher', () => {
  it('lists recent campaigns and selects one', async () => {
    const onSelect = vi.fn();
    const client = {
      listSwarms: vi.fn(
        async (): Promise<ListSwarmsResponse> => ({
          swarms: [
            {
              campaign_id: 'cmp-1',
              status: 'ACTIVE',
              plugin_id: 'quote-swarm',
              goal: 'Find quote',
              active_call_count: 1,
              created_at: '2026-12-02T12:00:00.000Z',
              updated_at: '2026-12-02T12:00:00.000Z',
            },
          ],
        }),
      ),
    };
    render(
      <CampaignSwitcher
        client={client}
        selectedCampaignId={null}
        onSelect={onSelect}
      />,
    );
    const button = await screen.findByRole('button', { name: /cmp-1/ });
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith('cmp-1');
  });
});

describe('NearMissCard', () => {
  it('renders ranked near misses and approves a single violated constraint', () => {
    const onApprove = vi.fn();
    render(
      <NearMissCard
        nearMisses={[
          {
            target_call_id: 'call-1',
            target_name: 'Shop 1',
            failed_constraint_count: 1,
            normalized_violation_sum: 0.25,
            violations: [
              {
                field: 'price',
                operator: 'lte',
                expected: 300,
                actual: 375,
                delta: 0.25,
              },
            ],
            facts: { price: 375 },
            caveats: [],
          },
        ]}
        approvalEnabled
        approvingCallId={null}
        onApprove={onApprove}
      />,
    );
    expect(screen.getByText('Shop 1')).toBeInTheDocument();
    expect(
      screen.getByText(UI_STRINGS.nearMissFailedConstraints(1)),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: UI_STRINGS.nearMissApprove }),
    );
    expect(onApprove).toHaveBeenCalledWith('call-1', 'price');
  });

  it('hides the approve button when approval is not enabled', () => {
    render(
      <NearMissCard
        nearMisses={[
          {
            target_call_id: 'call-1',
            target_name: 'Shop 1',
            failed_constraint_count: 1,
            normalized_violation_sum: 0.25,
            violations: [
              {
                field: 'price',
                operator: 'lte',
                expected: 300,
                actual: 375,
                delta: 0.25,
              },
            ],
            facts: { price: 375 },
            caveats: [],
          },
        ]}
        approvalEnabled={false}
        approvingCallId={null}
        onApprove={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: UI_STRINGS.nearMissApprove }),
    ).toBeNull();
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
        caveats: [],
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
      caveats: [],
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

describe('SwarmControlRoom', () => {
  it('mounts end-to-end, launches a swarm, and projects live stream events', async () => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const emit = (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    };

    const mockHandle = {
      on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(fn);
        listeners.set(event, set);
        return mockHandle;
      }),
      off: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(fn);
        return mockHandle;
      }),
      connect: vi.fn(async () => {}),
      close: vi.fn(),
    };

    const mockClient = {
      createSwarm: vi.fn(async () => ({ campaign_id: 'camp-e2e' })),
      getSwarm: vi.fn(async () => ({
        spec: {
          campaign_id: 'camp-e2e',
          plugin_id: 'quote-swarm',
          goal: 'Find quote',
          targets: [{ id: 't1', name: 'Line 1', phone: 'client:browser-line-1', metadata: {} }],
          fan_in_mode: 'FIRST_MATCH',
          commit_authority: 'AUTO_COMMIT',
        },
        blackboard: {
          campaign_id: 'camp-e2e',
          blackboard_version: 1,
          status: 'ACTIVE',
          directive: 'Initial directive',
          best_candidate: null,
          verified_user_facts: {},
          lock_state: { status: 'UNLOCKED' },
          updated_at: '2026-12-02T12:00:00.000Z',
        },
        calls: [],
        near_misses: [],
        events: [],
      })),
      subscribe: vi.fn(() => mockHandle),
      listSwarms: vi.fn(async () => ({ swarms: [] })),
      cancelSwarm: vi.fn(async () => {}),
      takeoverCall: vi.fn(async () => {}),
      submitFacts: vi.fn(async () => {}),
      approveCandidate: vi.fn(async () => {}),
    };

    vi.stubGlobal('sessionStorage', {
      getItem: vi.fn(() => 'test-api-key'),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    });

    const swarmClientModule = await import('../lib/swarm-client');
    const typedClient = Object.assign(
      new SwarmClient({ baseUrl: 'http://localhost', apiKey: 'test' }),
      mockClient,
    );
    const createSpy = vi
      .spyOn(swarmClientModule, 'createSwarmClient')
      .mockReturnValue(typedClient);

    render(<SwarmControlRoom />);

    fireEvent.click(screen.getByRole('button', { name: 'Quote Swarm' }));
    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.launchButton }));

    await waitFor(() => {
      expect(mockClient.createSwarm).toHaveBeenCalledTimes(1);
      expect(mockClient.getSwarm).toHaveBeenCalledWith('camp-e2e');
      expect(screen.getByText(UI_STRINGS.streamConnected)).toBeInTheDocument();
    });

    emit('event', {
      type: 'BLACKBOARD_UPDATED',
      campaign_id: 'camp-e2e',
      blackboard_version: 2,
      directive: 'Live updated directive',
      best_candidate: null,
      occurred_at: '2026-12-02T12:01:00.000Z',
    });

    await waitFor(() => {
      expect(screen.getByText('v2')).toBeInTheDocument();
    });

    emit('completed');
    await waitFor(() => {
      expect(screen.getByText(UI_STRINGS.streamDisconnected)).toBeInTheDocument();
    });

    createSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});
