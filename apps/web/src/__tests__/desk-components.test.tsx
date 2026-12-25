import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DeskQueue } from '../components/DeskQueue';
import { DeskThreadPanel } from '../components/DeskThreadPanel';

describe('DeskQueue', () => {
  it('renders queue items without timeout controls', () => {
    render(
      <DeskQueue
        items={[{
          id: 'q1',
          call_id: 'call_1',
          load_id: 'L1',
          driver_id: 'drv_1',
          driver_name: 'Pat',
          reason: 'breakdown',
          summary: null,
          severity: 'RED',
          state: 'QUEUED',
          claimed_by: null,
          claimed_at: null,
          arrived_at: new Date().toISOString(),
          position: 1,
          wait_seconds: 12,
        }]}
        selectedItemId={null}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByText('Pat')).toBeTruthy();
    expect(screen.queryByText(/timeout/i)).toBeNull();
  });
});

describe('DeskThreadPanel', () => {
  it('renders join and note posting without SMS relay', async () => {
    const onPostNote = vi.fn(async () => undefined);
    render(
      <DeskThreadPanel
        item={{
          id: 'q1',
          call_id: 'call_1',
          load_id: 'L1',
          driver_id: 'drv_1',
          driver_name: 'Pat',
          reason: 'breakdown',
          summary: null,
          severity: 'RED',
          state: 'CLAIMED',
          claimed_by: 'dsp_1',
          claimed_at: new Date().toISOString(),
          arrived_at: new Date().toISOString(),
          position: null,
          wait_seconds: 12,
        }}
        messages={[{
          id: 'm1',
          queue_item_id: 'q1',
          author: 'AGENT',
          body: 'Driver reported issue',
          created_at: new Date().toISOString(),
        }]}
        canJoin={true}
        canLeave={false}
        joined={false}
        busy={false}
        onJoin={() => undefined}
        onLeave={() => undefined}
        onPostNote={onPostNote}
      />,
    );
    expect(screen.getByRole('button', { name: /join call/i })).toBeTruthy();
    expect(screen.queryByText(/SMS/i)).toBeNull();
  });
});
