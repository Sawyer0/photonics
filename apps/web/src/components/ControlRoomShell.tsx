import { useState } from 'react';
import { isDevPreviewEnabled } from '../lib/dev-preview';
import { DeskPreviewView, DeskView } from './DeskView';

export function ControlRoomShell() {
  const [walkthrough, setWalkthrough] = useState<boolean>(isDevPreviewEnabled);
  const [enteredName, setEnteredName] = useState<string | null>(null);

  const toggleWalkthrough = () => {
    setWalkthrough((prev) => !prev);
  };

  const handleClockInStartTour = (displayName: string) => {
    setEnteredName(displayName);
    setWalkthrough(true);
  };

  if (walkthrough) {
    return (
      <DeskPreviewView
        walkthroughActive={true}
        initialDispatcherName={enteredName}
        onToggleWalkthrough={toggleWalkthrough}
      />
    );
  }
  return (
    <DeskView
      walkthroughActive={false}
      onClockInStartTour={handleClockInStartTour}
      onToggleWalkthrough={toggleWalkthrough}
    />
  );
}
