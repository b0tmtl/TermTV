import { useEffect, useState } from 'preact/hooks';
import { t } from '@/i18n';
import { player } from '@/state/player';
import { useStore } from '@/state/store';

/**
 * "Loading 42%..." with dots, redrawn as text. Not the rotating spinner: over AVPlay's video plane the
 * spinner's animated layer could stay on screen as a white dot after it was removed.
 */
export function LoadingDots() {
  const [n, setN] = useState(0);
  const percent = useStore(player, (s) => s.bufferPercent);
  useEffect(() => {
    const id = setInterval(() => setN((x) => (x + 1) % 4), 400);
    return () => clearInterval(id);
  }, []);
  return (
    <span style={{ fontSize: 28 }}>
      {percent === null ? t('player.loading') : t('player.loadingPercent', { n: percent })}
      <span style={{ display: 'inline-block', width: 40, textAlign: 'left' }}>{'...'.slice(0, n)}</span>
    </span>
  );
}
