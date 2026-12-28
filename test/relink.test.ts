// Saved favorites, history and resume points stay on their title when an M3U playlist changes.
import { describe, expect, it } from 'vitest';
import { relinker } from '@/core/relink';
import { parseM3U } from '@/providers/m3u';
import { defaultProfileData, mapItemKeys, type ProfileData } from '@/state/user';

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
  const old = positional(lib(ch('CNN'), ch('BBC'), film('Dune'), film('Heat'), ep(1), ep(2)));
  const now = lib(ch('New one'), ch('CNN'), ch('BBC World', 'BBC'), film('Dune'), ep(1), ep(2));
  const movieKey = (l: typeof now, n: string) => (l.movies.find((m) => m.name === n) || { key: '?' }).key;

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

  it('never gives a title that is gone to the one now at its old position', () => {
    // "Heat" (m3) left the playlist; a later playlist has another film at position 3.
    const later = lib(ch('CNN'), ch('BBC'), film('Dune'), film('Alien'), ep(1));
    let d: ProfileData = { ...defaultProfileData(), favorites: ['s:movie:m3', 's:live:l77'], resume: { 's:movie:m3': { pos: 3000, dur: 6000, at: 1 }, 's:series:e250': { pos: 1, dur: 2, at: 1 } } };
    d = mapItemKeys(d, relinker('s', old, now)) || d;
    // Keys the saved playlist did not know are dropped; "Heat" keeps the key its name gives.
    expect(d.favorites).toHaveLength(1);
    expect(d.favorites[0]).not.toMatch(/:m\d+$/);
    expect(Object.keys(d.resume)).toEqual(d.favorites);
    const kept = d.favorites[0];
    d = mapItemKeys(d, relinker('s', now, later)) || d;
    expect(d.favorites).toEqual([kept]);
    expect(later.movies.map((m) => m.key)).not.toContain(kept);
    // It comes back: the favorite is on it again.
    const back = lib(film('Heat'), ch('CNN'));
    d = mapItemKeys(d, relinker('s', later, back)) || d;
    expect(d.favorites).toEqual([movieKey(back, 'Heat')]);
  });

  it('keeps two channels of one name apart when their order changes', () => {
    const cnn = (place: string) => `#EXTINF:-1 group-title="${place}",CNN\nhttp://h/${place}.ts\n`;
    const a = lib(cnn('us'), cnn('uk'));
    const url = (l: typeof a, k: string) => (l.live.find((c) => c.key === k) || { url: 'none' }).url;
    const [us, uk] = a.live.map((c) => c.key);
    const swapped = lib(cnn('uk'), cnn('us'));
    const map = relinker('s', a, swapped);
    expect([url(swapped, map(us)), url(swapped, map(uk))]).toEqual(['http://h/us.ts', 'http://h/uk.ts']);
    expect(mapItemKeys({ ...defaultProfileData(), favorites: [us, uk] }, map)!.favorites).toHaveLength(2);
    // The first one is removed: the other keeps its favorite.
    const one = lib(cnn('uk'));
    expect(url(one, relinker('s', a, one)(uk))).toBe('http://h/uk.ts');
  });

  it('keeps them apart when every address changes, as with a provider that renews them', () => {
    const cnn = (place: string, token: string) => `#EXTINF:-1 group-title="${place}",CNN\nhttp://h/${token}/${place}.ts\n`;
    const dune = (group: string, token: string) => `#EXTINF:-1 group-title="${group}",Dune (2021)\nhttp://h/movie/${token}/${group}.mkv\n`;
    const a = lib(cnn('us', 't1'), cnn('uk', 't1'), dune('4K', 't1'), dune('HD', 't1'));
    const b = lib(ch('New'), cnn('us', 't2'), cnn('uk', 't2'), dune('4K', 't2'), dune('HD', 't2'));
    const map = relinker('s', a, b);
    expect(a.live.concat(a.movies as never[]).map((i) => map(i.key))).toEqual(b.live.slice(1).concat(b.movies as never[]).map((i) => i.key));
    expect(b.live[2].url).toBe('http://h/t2/uk.ts');
  });

  it('keeps two series of one name apart, with their episodes', () => {
    const dark = (group: string, n: number) => `#EXTINF:-1 group-title="${group}",Dark S01E0${n}\nhttp://h/series/${group}/${n}.mkv\n`;
    const a = lib(dark('EN', 1), dark('EN', 2), dark('DE', 1), dark('DE', 2));
    const [en, de] = a.series.map((x) => x.key);
    const enEp = a.episodes[en][1].key;
    const deEp = a.episodes[de][1].key;
    const check = (now: typeof a) => {
      const map = relinker('s', a, now);
      const group = (key: string) => {
        const s = now.series.find((x) => x.key === key);
        return s && now.categories.find((c) => c.key === s.categoryKey)!.name;
      };
      expect([group(map(en)), group(map(de))]).toEqual(['EN', 'DE']);
      const url = (seriesKey: string, key: string) => (now.episodes[seriesKey].find((e) => e.key === key) || { url: 'none' }).url;
      expect(url(map(en), map(enEp))).toBe('http://h/series/EN/2.mkv');
      expect(url(map(de), map(deEp))).toBe('http://h/series/DE/2.mkv');
      const d = mapItemKeys({ ...defaultProfileData(), favorites: [de], history: [{ key: de, kind: 'series', episodeKey: deEp, at: 1 }] }, map);
      const out = d || { favorites: [de], history: [{ key: de, episodeKey: deEp }] };
      expect(group(out.favorites[0])).toBe('DE');
      expect(url(out.history[0].key, out.history[0].episodeKey!)).toBe('http://h/series/DE/2.mkv');
    };
    // A group of another kind added before them, then the two the other way round.
    check(lib(`#EXTINF:-1 group-title="Docs",Planet S01E01\nhttp://h/series/docs/1.mkv\n`, dark('EN', 1), dark('EN', 2), dark('DE', 1), dark('DE', 2)));
    check(lib(dark('DE', 1), dark('DE', 2), dark('EN', 1), dark('EN', 2)));
  });

  it('goes by position only for keys of an older backup', () => {
    const same = lib(ch('CNN'), ch('BBC'), film('Dune'));
    for (const before of [undefined, same]) {
      const map = relinker('s', before, same);
      expect(map('s:live:l1')).toBe(same.live[1].key);
      expect(map('s:movie:m2')).toBe(same.movies[0].key);
      expect(map('s:live:l-gone')).toBe('s:live:l-gone');
    }
  });

  it('updates every list of a profile', () => {
    const d = { ...defaultProfileData(), favorites: ['a', 'b', 'c', 'x'], lists: [{ id: '1', name: 'x', items: ['a'] }], resume: { a: { pos: 1, dur: 2, at: 3 }, x: { pos: 1, dur: 2, at: 3 } }, watched: { b: 5 } };
    d.history = [{ key: 'z', kind: 'series', episodeKey: 'a', at: 2 }, { key: 'b', kind: 'live', at: 1 }, { key: 'x', kind: 'movie', at: 1 }, { key: 'y', kind: 'series', episodeKey: 'x', at: 1 }];
    const out = mapItemKeys(d, (k) => (k === 'a' || k === 'c' ? 'A' : k === 'x' ? '' : k))!;
    expect(out.favorites).toEqual(['A', 'b']);
    expect(out.lists[0].items).toEqual(['A']);
    expect(out.resume).toEqual({ A: { pos: 1, dur: 2, at: 3 } });
    expect(out.history.map((h) => [h.key, h.episodeKey])).toEqual([['z', 'A'], ['b', undefined], ['y', undefined]]);
    expect(mapItemKeys(d, (k) => k)).toBeNull();
  });
});
