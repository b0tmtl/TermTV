// Settings > Player and Subtitles, opened over the video. Changes apply when the panel closes.

import { useEffect } from 'preact/hooks';
import { t } from '@/i18n';
import { applySettings, player, toggleInfo } from '@/state/player';
import { useStore } from '@/state/store';
import { user } from '@/state/user';
import { Layer } from '@/ui/Dialog';
import { SLEEP_MINUTES, setSleep, sleep, sleepLeft } from '@/ui/sleep';
import { openDialog } from '@/ui/ui-state';
import { PlayerPane, Setting, SubtitlesPane, Toggle, choose } from './Settings';

const minutes = (n: number) => (n ? t('sleep.minutes', { n }) : t('common.off'));

function PlayerSettings() {
  const info = useStore(player, (s) => s.info);
  useStore(sleep, (s) => s.at);
  const left = sleepLeft();
  useEffect(() => {
    const before = user.get().data.settings;
    return () => applySettings(before);
  }, []);
  return (
    <Layer>
      <div class="dialog player-settings">
        <h2>{t('player.settings')}</h2>
        <div class="opts" data-scroll="y" data-scroll-pad="80">
          <Setting
            label={t('sleep.title')}
            desc={t('sleep.desc')}
            value={left ? t('sleep.left', { n: left }) : t('common.off')}
            onEnter={() => choose(t('sleep.title'), SLEEP_MINUTES.map((n) => ({ value: n, label: minutes(n) })), left ? -1 : 0, setSleep)}
          />
          <Setting label={t('info.title')} desc={t('info.desc')} value={<Toggle on={info} />} onEnter={toggleInfo} />
          <PlayerPane />
          <h2>{t('settings.subtitles')}</h2>
          <SubtitlesPane />
        </div>
        <p>{t('player.settingsHint')}</p>
      </div>
    </Layer>
  );
}

export function openPlayerSettings(): void {
  openDialog(() => <PlayerSettings />);
}
