import { Presentation } from 'lucide-react';
import { ToggleButton } from 'react-aria-components';
import { UI_STRINGS } from '../strings';

export interface PresenterModeToggleProps {
  readonly enabled: boolean;
  readonly onChange: (enabled: boolean) => void;
}

/** Larger type and roomier rows for compressed video or a projector. */
export function PresenterModeToggle({
  enabled,
  onChange,
}: PresenterModeToggleProps) {
  return (
    <ToggleButton
      isSelected={enabled}
      onChange={onChange}
      className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-panel px-2.5 py-1.5 text-xs font-medium text-ink-muted outline-none transition-colors duration-[120ms] hover:bg-raised data-[selected]:border-accent data-[selected]:bg-accent-quiet data-[selected]:text-ink focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
    >
      <Presentation aria-hidden="true" size={14} strokeWidth={1.5} />
      {UI_STRINGS.deskPresenterMode}
    </ToggleButton>
  );
}
