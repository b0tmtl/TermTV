// Small panels over the video: stream info, and the next episode's announcement.

import { useEffect, useState } from 'preact/hooks';
import { t } from '@/i18n';
import { focusById, focusable, focused } from '@/navigation/focus';
import { cancelNext, nextEpisode, playbackInfo, player } from '@/state/player';
import { useStore } from '@/state/store';
import { user } from '@/state/user';
import { Icon } from '@/ui/icons';

const mbps = (bits: number) => (bits / 1e6).toFixed(1).replace('.', t('player.decimal')) + ' Mb/s';

export function StreamInfoPanel() {
  const { status, engine, bufferPercent } = useStore(player, (s) => ({ status: s.status, engine: s.engine, bufferPercent: s.bufferPercent }));
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const i = playbackInfo();
  const rows: Array<[string, string]> = [[t('info.player'), engine]];
  const codecs = [i.width && i.height ? i.width + '×' + i.height : '', i.video || ''].filter(Boolean).join(' · ');
  if (codecs) rows.push([t('info.video'), codecs]);
  if (i.audio) rows.push([t('info.audio'), i.audio]);
  if (i.bitrate) rows.push([t('info.bitrate'), mbps(i.bitrate)]);
  if (i.bandwidth) rows.push([t('info.bandwidth'), mbps(i.bandwidth)]);
  if (i.buffered !== undefined) rows.push([t('info.buffer'), Math.round(i.buffered) + ' s']);
  else if (status === 'buffering' && bufferPercent !== null) rows.push([t('info.buffer'), bufferPercent + ' %']);
  if (i.droppedFrames !== undefined) rows.push([t('info.dropped'), String(i.droppedFrames)]);
  rows.push([t('info.waits'), i.stalls ? i.stalls + ' (' + Math.round(i.stalledMs / 1000) + ' s)' : '0']);
  rows.push([t('info.reloads'), String(i.reloads)]);
  return (
    <div class="stream-info">
      {rows.map(([k, v]) => (
        <div key={k}>
          <span class="k">{k}</span>
          <span class="v">{v}</span>
        </div>
      ))}
    </div>
  );
}

/** Focus is on one of the announcement's buttons. */
export function inNextUp(): boolean {
  const el = focused();
  const fid = el && el.getAttribute('data-fid');
  return !!fid && fid.lastIndexOf('nu:', 0) === 0;
}

export function NextUp() {
  const { nextIn, target } = useStore(player, (s) => ({ nextIn: s.nextIn, target: s.target }));
  useStore(user, (s) => s.data.settings);
  const shown = nextIn !== null && !!target && target.kind === 'episode';
  useEffect(() => {
    // Not while the user is on another button or in a menu.
    const el = focused();
    if (shown && (!el || el.getAttribute('data-fid') === 'pc:root')) focusById('nu:play');
    else if (!shown && !el) focusById('pc:root');
  }, [shown]);
  if (!shown || target!.kind !== 'episode') return null;
  const { episodes, episode } = target as { episodes: Array<{ key: string; season: number; episode: number; title: string }>; episode: { key: string } };
  const next = episodes[episodes.findIndex((e) => e.key === episode.key) + 1];
  if (!next) return null;
  return (
    <div class="next-up">
      <div class="h">{t('player.nextIn', { n: nextIn! })}</div>
      <div class="ellipsis">
        S{next.season} · E{next.episode} {next.title}
      </div>
      <div class="controls">
        <span class="btn small" {...focusable({ id: 'nu:play', onEnter: () => nextEpisode(1) })}>
          <Icon name="play" />
          {t('player.playNow')}
        </span>
        <span class="btn small" {...focusable({ id: 'nu:cancel', onEnter: cancelNext })}>
          {t('common.cancel')}
        </span>
      </div>
    </div>
  );
}
