import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ControlRoomShell } from '../components/ControlRoomShell';

vi.mock('../hooks/use-desk', () => ({
  useDesk: () => ({
    queue: { items: [], on_shift: [], active_calls: [] },
    dispatchers: [],
    drivers: [],
    activeRound: null,
    followups: { callbacks: [], voicemails: [] },
    selectedItemId: null,
    selectedItem: null,
    thread: [],
    loading: false,
    wakingUp: false,
    busy: false,
    error: null,
    joinedItemId: null,
    joinBusy: false,
    canJoinSelected: false,
    canLeaveSelected: false,
    activeDispatcher: null,
    restoringDispatcher: false,
    onShiftDispatcher: null,
    selectDispatcher: () => undefined,
    createDispatcher: async () => true,
    refresh: async () => undefined,
    selectItem: () => undefined,
    startRound: async () => true,
    endRoundCall: async () => undefined,
    cancelFollowupCallback: async () => undefined,
    relayToCalls: async () => 0,
    joinSelected: async () => undefined,
    leaveSelected: async () => undefined,
    reply: async () => 'note_only',
    addDriver: async () => true,
    removeDriver: async () => undefined,
    toggleShift: async () => undefined,
  }),
}));

describe('ControlRoomShell (desk only)', () => {
  it('renders desk without swarm tabs', () => {
    render(<ControlRoomShell />);
    expect(screen.getByRole('heading', { name: /Photonics/i })).toBeTruthy();
    expect(screen.queryByText(/Swarm/i)).toBeNull();
  });
});
