// Sleep timer: stops the video after a while. A minute before, a dialog offers to keep watching.

import { t } from '@/i18n';
import { player, stop } from '@/state/player';
import { createStore } from '@/state/store';
import { MenuDialog } from './Dialog';
import { openDialog } from './ui-state';

export const SLEEP_MINUTES = [0, 15, 30, 45, 60, 90, 120];
const WARNING = 60000;

/** When playback stops (unix ms), null = no timer. */
export const sleep = createStore<{ at: number | null }>({ at: null });

let warnTimer: ReturnType<typeof setTimeout> | undefined;
let stopTimer: ReturnType<typeof setTimeout> | undefined;
let closeWarning: (() => void) | undefined;

/** Minutes left, rounded up; 0 = no timer. */
export function sleepLeft(): number {
  const { at } = sleep.get();
  return at ? Math.max(1, Math.ceil((at - Date.now()) / 60000)) : 0;
}

export function setSleep(minutes: number): void {
  clearTimeout(warnTimer);
  clearTimeout(stopTimer);
  if (closeWarning) closeWarning();
  closeWarning = undefined;
  sleep.set({ at: minutes ? Date.now() + minutes * 60000 : null });
  if (!minutes) return;
  warnTimer = setTimeout(() => {
    if (!player.get().target) return;
    closeWarning = openDialog((close) => (
      <MenuDialog
        title={t('sleep.soon')}
        close={close}
        options={[
          { label: t('sleep.keep'), onSelect: () => setSleep(0) },
          { label: t('sleep.more'), onSelect: () => setSleep(30) },
        ]}
      />
    ));
  }, minutes * 60000 - WARNING);
  stopTimer = setTimeout(() => {
    setSleep(0);
    if (player.get().target) stop();
  }, minutes * 60000);
}
