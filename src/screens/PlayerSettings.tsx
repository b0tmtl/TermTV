// Settings > Player and Subtitles, opened over the video. Changes apply when the panel closes.

import { useEffect } from 'preact/hooks';
import { t } from '@/i18n';
import { applySettings } from '@/state/player';
import { user } from '@/state/user';
import { Layer } from '@/ui/Dialog';
import { openDialog } from '@/ui/ui-state';
import { PlayerPane, SubtitlesPane } from './Settings';

function PlayerSettings() {
  useEffect(() => {
    const before = user.get().data.settings;
    return () => applySettings(before);
  }, []);
  return (
    <Layer>
      <div class="dialog player-settings">
        <h2>{t('player.settings')}</h2>
        <div class="opts" data-scroll="y" data-scroll-pad="80">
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
