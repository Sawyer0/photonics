import { isDevPreviewEnabled } from '../lib/dev-preview';
import { DeskPreviewView, DeskView } from './DeskView';

export function ControlRoomShell() {
  if (import.meta.env.DEV && isDevPreviewEnabled()) {
    return <DeskPreviewView />;
  }
  return <DeskView />;
}
