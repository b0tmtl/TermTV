// Catch-up TV: choose a day, then a programme of a channel, and play it.

import type { Channel, Programme } from '@/core/models';
import { cleanTitle } from '@/core/normalize';
import { formatDate, formatTime, t } from '@/i18n';
import { catchupProgrammes } from '@/state/library';
import { user } from '@/state/user';
import { startPlayback, unlockIfNeeded } from './actions';
import { showMenu } from './Dialog';
import { toast } from './ui-state';

export async function playCatchup(channel: Channel, programme: Programme): Promise<void> {
  if (await unlockIfNeeded(channel)) startPlayback({ kind: 'catchup', channel, programme });
}

export async function openCatchup(channel: Channel): Promise<void> {
  toast(t('catchup.loading'), 30000);
  const list = await catchupProgrammes(channel);
  if (!list.length) return toast(t('catchup.none'));
  toast('');
  const title = t('catchup.title') + ' · ' + cleanTitle(channel.name);
  const clock24 = user.get().data.settings.clock24h;
  const days: Array<{ name: string; list: Programme[] }> = [];
  for (const p of list) {
    const name = formatDate(p.start);
    const last = days[days.length - 1];
    if (last && last.name === name) last.list.push(p);
    else days.push({ name, list: [p] });
  }
  const openDay = (d: { name: string; list: Programme[] }) =>
    showMenu(title + ' · ' + d.name, d.list.map((p) => ({ label: formatTime(p.start, clock24) + '  ' + p.title, onSelect: () => playCatchup(channel, p) })));
  if (days.length === 1) openDay(days[0]);
  else showMenu(title, days.map((d) => ({ label: d.name, hint: String(d.list.length), onSelect: () => openDay(d) })));
}
