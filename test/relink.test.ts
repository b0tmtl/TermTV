// Saved favorites, history and resume points stay on their title when an M3U playlist changes.
import { describe, expect, it } from 'vitest';
import { relinker } from '@/core/relink';
import { parseM3U } from '@/providers/m3u';
import { defaultProfileData, mapItemKeys } from '@/state/user';

const ch = (name: string, url = name) => `#EXTINF:-1 group-title="TV",${name}\nhttp://h/${url}.ts\n`;
const film = (name: string) => `#EXTINF:-1 group-title="Films",${name}\nhttp://h/movie/u/p/${name.length}${name[0]}.mkv\n`;
const ep = (n: number) => `#EXTINF:-1 group-title="Shows",Dark S01E0${n}\nhttp://h/series/u/p/${n}.mkv\n`;
const lib = (...parts: string[]) => parseM3U('s', '#EXTM3U\n' + parts.join(''));

/** The same playlist as it was saved before 0.1.25: ids are positions. */
function positional(l: ReturnType<typeof lib>) {
  l.live.forEach((c) => (c.key = 's:live:l' + c.order));
  l.movies.forEach((m) => (m.key = 's:movie:m' + m.order));
  l.series.forEach((s, i) => {
    const eps = l.episodes[s.key];
    delete l.episodes[s.key];
    s.key = 's:series:s' + i;
    l.episodes[s.key] = eps.map((e, k) => ({ ...e, key: 's:series:e' + (100 + k), seriesKey: s.key }));
  });
  return l;
}

describe('M3U keys', () => {
  it('do not depend on the position, the address or the group', () => {
    const a = lib(ch('CNN'), ch('BBC'), film('Dune'), ep(1), ep(2));
    const b = lib(ch('New one'), ep(2), film('Dune'), ch('BBC', 'moved'), ep(1), ch('CNN'));
    const key = (l: typeof a, n: string) => l.live.concat(l.movies as any[]).filter((i) => i.name === n)[0].key;
    for (const n of ['CNN', 'BBC', 'Dune']) expect(key(b, n)).toBe(key(a, n));
    const eps = (l: typeof a) => l.episodes[l.series[0].key].map((e) => e.key);
    expect(b.series[0].key).toBe(a.series[0].key);
    expect(eps(b)).toEqual(eps(a));
  });

  it('are unique, also for entries with the same name', () => {
    const l = lib(ch('CNN', '1'), ch('CNN', '2'), ch('cnn ', '2'), ch('CNN', '3'));
    expect(new Set(l.live.map((c) => c.key)).size).toBe(4);
  });
});

describe('relinker', () => {
  const old = positional(lib(ch('CNN'), ch('BBC'), film('Dune'), ep(1), ep(2)));
  const now = lib(ch('New one'), ch('CNN'), ch('BBC World', 'BBC'), film('Dune'), ep(1), ep(2));

  it('moves position-based keys to the same titles', () => {
    const map = relinker('s', old, now);
    expect(map('s:live:l0')).toBe(now.live[1].key);
    expect(map('s:movie:m2')).toBe(now.movies[0].key);
    expect(map('s:series:s0')).toBe(now.series[0].key);
    expect(map('s:series:e101')).toBe(now.episodes[now.series[0].key][1].key);
    // Renamed by the provider, same address.
    expect(map('s:live:l1')).toBe(now.live[2].key);
  });

  it('leaves other keys alone', () => {
    const map = relinker('s', old, now);
    for (const k of [now.live[0].key, 'other:live:l0', 's:live:gone']) expect(map(k)).toBe(k);
  });

  it('uses the position when the library they come from is gone (restored backup)', () => {
    const same = lib(ch('CNN'), ch('BBC'), film('Dune'));
    const map = relinker('s', undefined, same);
    expect(map('s:live:l1')).toBe(same.live[1].key);
    expect(map('s:movie:m2')).toBe(same.movies[0].key);
  });

  it('updates every list of a profile', () => {
    const d = { ...defaultProfileData(), favorites: ['a', 'b', 'c'], lists: [{ id: '1', name: 'x', items: ['a'] }], resume: { a: { pos: 1, dur: 2, at: 3 } }, watched: { b: 5 } };
    d.history = [{ key: 'z', kind: 'series', episodeKey: 'a', at: 2 }, { key: 'b', kind: 'live', at: 1 }];
    const out = mapItemKeys(d, (k) => (k === 'a' || k === 'c' ? 'A' : k))!;
    expect(out.favorites).toEqual(['A', 'b']);
    expect(out.lists[0].items).toEqual(['A']);
    expect(out.resume).toEqual({ A: { pos: 1, dur: 2, at: 3 } });
    expect(out.history.map((h) => [h.key, h.episodeKey])).toEqual([['z', 'A'], ['b', undefined]]);
    expect(mapItemKeys(d, (k) => k)).toBeNull();
  });
});
