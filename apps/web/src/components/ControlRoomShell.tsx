import { useState } from 'react';
import { isDevPreviewEnabled } from '../lib/dev-preview';
import { DeskPreviewView, DeskView } from './DeskView';

export function ControlRoomShell() {
  const [walkthrough, setWalkthrough] = useState<boolean>(isDevPreviewEnabled);

  const toggleWalkthrough = () => {
    setWalkthrough((prev) => !prev);
  };

  if (walkthrough) {
    return (
      <DeskPreviewView
        walkthroughActive={true}
        onToggleWalkthrough={toggleWalkthrough}
      />
    );
  }
  return (
    <DeskView
      walkthroughActive={false}
      onToggleWalkthrough={toggleWalkthrough}
    />
  );
}
