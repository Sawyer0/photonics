import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DeskMessage, EscalationQueueItem } from '@swarm-voice/contracts';
import { DeskQueue } from '../components/DeskQueue';
import { DeskLiveCall, EMPTY_LIVE_FIELDS } from '../components/DeskLiveCall';
import { LoadStatusBadge } from '../components/LoadStatusBadge';
import { DeskThreadPanel } from '../components/DeskThreadPanel';
import { UI_STRINGS } from '../strings';

function item(overrides: Partial<EscalationQueueItem>): EscalationQueueItem {
  return {
    id: 'item_1',
    call_id: 'call_1',
    load_id: 'LD-4412',
    driver_id: 'drv_1',
    driver_name: 'Marcus Hill',
    reason: 'breakdown',
    summary: 'Truck is down',
    severity: 'RED',
    state: 'QUEUED',
    arrived_at: '2026-12-12T12:00:00.000Z',
    claimed_by: null,
    claimed_at: null,
    timeout_count: 0,
    wait_seconds: 90,
    position: 1,
    ...overrides,
  };
}

function message(overrides: Partial<DeskMessage>): DeskMessage {
  return {
    id: 'msg_1',
    queue_item_id: 'item_1',
    author: 'AGENT',
    body: 'Driver is held.',
    relay_outcome: null,
    created_at: '2026-12-12T12:00:00.000Z',
    ...overrides,
  };
}

describe('DeskQueue', () => {
  it('renders the server order with severity, wait, and timeout marks', () => {
    render(
      <DeskQueue
        items={[
          item({ id: 'red', severity: 'RED', position: 1, timeout_count: 2 }),
          item({
            id: 'amber',
            severity: 'AMBER',
            position: 2,
            driver_name: 'Priya Nair',
            wait_seconds: 240,
          }),
        ]}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );
    const options = screen.getAllByRole('option');
    expect(options[0]?.textContent).toContain(UI_STRINGS.deskStatusException);
    expect(options[0]?.textContent).toContain('Marcus Hill');
    expect(options[0]?.textContent).toContain(
      UI_STRINGS.deskTimeoutMark(2),
    );
    expect(options[1]?.textContent).toContain(UI_STRINGS.deskStatusAtRisk);
    expect(options[1]?.textContent).toContain('Priya Nair');
    expect(options[1]?.textContent).toContain('4m 0s');
  });

  it('reports the empty queue honestly', () => {
    render(<DeskQueue items={[]} selectedId={null} onSelect={() => undefined} />);
    expect(screen.getByText(UI_STRINGS.deskEmptyQueue)).toBeInTheDocument();
  });
});

describe('DeskThreadPanel', () => {  it('renders agent context, dispatcher rulings, and relay outcomes', () => {
    render(
      <DeskThreadPanel
        itemId="item_1"
        messages={[
          message({ id: 'a', author: 'AGENT', body: 'Driver is held.' }),
          message({
            id: 'b',
            author: 'DISPATCHER',
            body: 'Approve the tow.',
            relay_outcome: 'DELIVERED',
          }),
        ]}
        onReply={vi.fn(async () => undefined)}
        replying={false}
        error={null}
      />,
    );
    expect(screen.getByText('Driver is held.')).toBeInTheDocument();
    expect(screen.getByText('Approve the tow.')).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(`${UI_STRINGS.deskThreadRelayPrefix} DELIVERED`, 'u')),
    ).toBeInTheDocument();
  });

  it('submits a reply through the callback', async () => {
    const onReply = vi.fn(async () => undefined);
    render(
      <DeskThreadPanel
        itemId="item_1"
        messages={[]}
        onReply={onReply}
        replying={false}
        error={null}
      />,
    );
    fireEvent.change(screen.getByLabelText(UI_STRINGS.deskThreadTitle), {
      target: { value: 'Proceed with the tow.' },
    });
    fireEvent.click(screen.getByRole('button', { name: UI_STRINGS.deskThreadReply }));
    await waitFor(() => {
      expect(onReply).toHaveBeenCalledWith('Proceed with the tow.');
    });
  });
});

describe('LoadStatusBadge', () => {
  it('pairs every state with its text label', () => {
    const { rerender } = render(<LoadStatusBadge status="ON_TRACK" />);
    expect(screen.getByText(UI_STRINGS.deskStatusOnTrack)).toBeInTheDocument();
    rerender(<LoadStatusBadge status="AT_RISK" />);
    expect(screen.getByText(UI_STRINGS.deskStatusAtRisk)).toBeInTheDocument();
    rerender(<LoadStatusBadge status="EXCEPTION" />);
    expect(screen.getByText(UI_STRINGS.deskStatusException)).toBeInTheDocument();
  });
});

describe('DeskLiveCall', () => {
  it('shows the live indicator, feed, and extracted fields', () => {
    render(
      <DeskLiveCall
        item={item({ severity: 'AMBER', claimed_by: 'dsp_1' })}
        messages={[message({ body: 'Driver says the ETA slipped.' })]}
        fields={{ ...EMPTY_LIVE_FIELDS, eta: '14:30' }}
        warmTransfer={false}
      />,
    );
    expect(screen.getByText(UI_STRINGS.deskLiveIndicator)).toBeInTheDocument();
    expect(screen.getByText('Driver says the ETA slipped.')).toBeInTheDocument();
    expect(screen.getByText('14:30')).toBeInTheDocument();
    expect(
      screen.getAllByText(UI_STRINGS.deskFieldNotReported).length,
    ).toBeGreaterThan(0);
  });

  it('flips to exception and shows the broker summary on warm transfer', () => {
    render(
      <DeskLiveCall
        item={item({
          severity: 'RED',
          claimed_by: 'dsp_1',
          summary: 'Truck down on I-80',
        })}
        messages={[]}
        fields={EMPTY_LIVE_FIELDS}
        warmTransfer={true}
      />,
    );
    expect(screen.getByText(UI_STRINGS.deskWarmTransfer)).toBeInTheDocument();
    expect(screen.getByTitle('Truck down on I-80')).toBeInTheDocument();
    expect(screen.getByText(UI_STRINGS.deskStatusException)).toBeInTheDocument();
  });
});
