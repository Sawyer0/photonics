import { useCallback, useState } from 'react';

const PRESENTER_STORAGE_KEY = 'desk_presenter_mode';

export interface PresenterModeController {
  readonly presenter: boolean;
  readonly setPresenter: (enabled: boolean) => void;
}

/** Desk density is the default; presenter mode is an explicit, remembered opt-in. */
export function usePresenterMode(): PresenterModeController {
  const [presenter, setPresenterState] = useState(
    () => sessionStorage.getItem(PRESENTER_STORAGE_KEY) === 'true',
  );
  const setPresenter = useCallback((enabled: boolean) => {
    sessionStorage.setItem(PRESENTER_STORAGE_KEY, String(enabled));
    setPresenterState(enabled);
  }, []);
  return { presenter, setPresenter };
}
