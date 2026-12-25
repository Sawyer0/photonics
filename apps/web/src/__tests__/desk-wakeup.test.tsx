import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DeskView } from '../components/DeskView';

const getDeskQueue = vi.fn();
const listDispatchers = vi.fn();
const listDrivers = vi.fn();
const getActiveRound = vi.fn();

vi.mock('../lib/swarm-client', () => ({
  createSwarmClient: () => ({
    getDeskQueue,
    listDispatchers,
    listDrivers,
    getActiveRound,
    listDeskThread: vi.fn().mockResolvedValue({ item_id: 'q1', messages: [] }),
    startRound: vi.fn(),
    joinDeskItem: vi.fn(),
    leaveDeskItem: vi.fn(),
    postDeskMessage: vi.fn(),
    addDriver: vi.fn(),
    removeDriver: vi.fn(),
    setDispatcherShift: vi.fn(),
  }),
  getStoredApiKey: () => '',
}));

vi.mock('@twilio/voice-sdk', () => ({
  Device: vi.fn(),
}));

function coldStartError(status: number): Error & { status: number } {
  const err = new Error(`HTTP ${status}`) as Error & { status: number };
  err.status = status;
  return err;
}

describe('DeskView wake-up handling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    getDeskQueue.mockReset();
    listDispatchers.mockReset();
    listDrivers.mockReset();
    getActiveRound.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries initial cold-start failures and recovers', async () => {
    getDeskQueue
      .mockRejectedValueOnce(coldStartError(503))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ items: [], on_shift: [], active_calls: [] });
    listDispatchers.mockResolvedValue({ dispatchers: [] });
    listDrivers.mockResolvedValue({ drivers: [] });
    getActiveRound.mockResolvedValue({ round: null });

    render(<DeskView />);

    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText(/Waking up server/)).toBeTruthy();

    await vi.advanceTimersByTimeAsync(20_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(screen.queryByText(/Waking up server/)).toBeNull();
    expect(screen.queryByText(/HTTP 503/)).toBeNull();
    expect(getDeskQueue.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('surfaces the real error after wake-up retry cap exhaustion', async () => {
    getDeskQueue.mockRejectedValue(coldStartError(502));
    listDispatchers.mockRejectedValue(coldStartError(502));
    listDrivers.mockRejectedValue(coldStartError(502));
    getActiveRound.mockRejectedValue(coldStartError(502));

    render(<DeskView />);

    await vi.advanceTimersByTimeAsync(120_000);

    expect(screen.getByText(/HTTP 502/)).toBeTruthy();
    expect(screen.queryByText(/Waking up server/)).toBeNull();
  });
});
