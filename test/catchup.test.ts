import { describe, expect, it } from 'vitest';
import { m3uCatchupUrl, serverTime } from '@/core/catchup';
import { parseM3U } from '@/providers/m3u';
import { XtreamClient } from '@/providers/xtream';

const start = Date.UTC(2024, 0, 31, 23, 30);
const end = start + 3600000;
const utc = start / 1000;

describe('catch-up addresses', () => {
  it('uses the clock of the server', () => {
    expect(serverTime(start, 'Europe/Paris')).toBe('2024-02-01:00-30');
    expect(serverTime(start, 'America/New_York', 0)).toBe('2024-01-31:18-30');
    expect(serverTime(start, 'Not/AZone', 120)).toBe('2024-02-01:01-30');
    expect(serverTime(start, undefined, -60)).toBe('2024-01-31:22-30');
  });

  it('Xtream', async () => {
    const c = new XtreamClient({ type: 'xtream', server: 'http://h:80', username: 'u', password: 'p' }, async <T,>() =>
      ({ user_info: { auth: 1, status: 'Active' }, server_info: { time_now: '2024-01-31 14:00:04', timestamp_now: Date.UTC(2024, 0, 31, 12) / 1000 } }) as unknown as T);
    const account = await c.authenticate();
    expect(account.serverOffsetMin).toBe(120);
    expect(c.catchupUrl({ providerId: '7' } as any, start, 60, 'm3u8', account)).toBe('http://h:80/timeshift/u/p/60/2024-02-01:01-30/7.m3u8');
  });

  it('M3U', () => {
    const url = 'http://h/a/index.m3u8?t=1';
    const go = (spec: string, u = url) => m3uCatchupUrl(u, spec, start, end, end + 1000);
    expect(go('default|http://x/{utc}/${end}/{duration:60}/{offset}')).toBe(`http://x/${utc}/${utc + 3600}/60/3601`);
    expect(go('append|&s={utc}')).toBe(`${url}&s=${utc}`);
    expect(go('shift|')).toBe(`${url}&utc=${utc}&lutc=${utc + 3601}`);
    expect(go('shift|', 'http://h/a.ts')).toBe(`http://h/a.ts?utc=${utc}&lutc=${utc + 3601}`);
    expect(go('flussonic|')).toBe(`http://h/a/index-${utc}-3600.m3u8?t=1`);
    expect(go('xc|', 'http://h/live/u/p/9.ts')).toMatch(/^http:\/\/h\/timeshift\/u\/p\/60\/2024-0\d-\d\d:\d\d-30\/9\.ts$/);
    expect(go('vod|')).toBeNull();
  });

  it('reads the playlist attributes, given per channel or once at the top', () => {
    const l = parseM3U('s', '#EXTM3U catchup="shift" catchup-days="3"\n#EXTINF:-1,A\nhttp://h/a.ts\n#EXTINF:-1 catchup="append" catchup-source="?u={utc}" catchup-days="5",B\nhttp://h/b.ts\n');
    expect(l.live.map((c) => [c.archive, c.archiveDays, c.catchup])).toEqual([[true, 3, 'shift|'], [true, 5, 'append|?u={utc}']]);
    expect(parseM3U('s', '#EXTM3U\n#EXTINF:-1,A\nhttp://h/a.ts\n').live[0].archive).toBe(false);
  });
});

describe('Xtream refresh', () => {
  const client = (broken: Record<string, number>, calls: string[] = []) =>
    new XtreamClient({ type: 'xtream', server: 'http://h', username: 'u', password: 'p' }, async <T,>(url: string) => {
      const action = /action=([a-z_]+)/.exec(url)![1];
      calls.push(action);
      if (broken[action]-- > 0) throw new Error('HTTP 500');
      return (action === 'get_live_streams' ? [{ stream_id: 1, name: 'CNN' }] : []) as unknown as T;
    });

  it('keeps going without a section that fails, after a second try', async () => {
    const calls: string[] = [];
    const lib = await client({ get_series: 9 }, calls).loadLibrary('s');
    expect(lib.failed).toEqual(['series']);
    expect(lib.live).toHaveLength(1);
    expect(calls.filter((c) => c === 'get_series')).toHaveLength(2);
    expect((await client({ get_series: 1 }).loadLibrary('s')).failed).toBeUndefined();
  });

  it('fails when nothing answers', async () => {
    await expect(client({ get_live_streams: 9, get_vod_streams: 9, get_series: 9 }).loadLibrary('s')).rejects.toThrow('HTTP 500');
  });
});
