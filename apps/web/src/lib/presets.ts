export interface LaunchPreset {
  readonly id: string;
  readonly label: string;
  readonly pluginId: string;
  readonly goal: string;
  readonly targetsText: string;
}

export const LAUNCH_PRESETS: readonly LaunchPreset[] = [
  {
    id: 'quote-swarm',
    label: 'Quote Swarm',
    pluginId: 'quote-negotiation',
    goal: 'Find the lowest same-day windshield replacement quote under $400.',
    targetsText:
      'AutoGlass Pro, client:browser-line-1\nMetro Glass, client:browser-line-2\nBay Area Auto, client:browser-line-3',
  },
  {
    id: 'inventory-check',
    label: 'Inventory Check',
    pluginId: 'inventory-check',
    goal: 'Check which nearby pharmacy has 30mg Vyvanse in stock today.',
    targetsText:
      'CVS Market St, client:browser-line-1\nWalgreens Mission, client:browser-line-2',
  },
  {
    id: 'appointment-hunt',
    label: 'Appointment Hunt',
    pluginId: 'appointment-hunt',
    goal: 'Book the earliest dental cleaning slot this Thursday afternoon.',
    targetsText:
      'Smile Dental, client:browser-line-1\nHarbor Dentistry, client:browser-line-2',
  },
];
