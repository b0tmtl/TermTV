// The fast versions must give the same results as the plain ones they replaced.
import { describe, expect, it } from 'vitest';
import { newestItems, sortItems } from '@/core/categories';
import { cardImageUrl } from '@/core/images';
import type { Movie } from '@/core/models';
import { naturalCompare, sortKey } from '@/core/normalize';
import { parseM3U } from '@/providers/m3u';
import { XmltvParser } from '@/providers/xmltv';
import { decode, encode, packLibrary, unpackLibrary } from '@/workers/cache-codec';
import { fingerprint } from '@/workers/fingerprint';
import type { SourceLibrary } from '@/workers/protocol';

const movies = Array.from({ length: 2000 }, (_, i): Movie => ({
  key: `s:movie:${i}`, sourceId: 's', kind: 'movie', providerId: String(i), categoryKey: `s:movie:c${i % 7}`, order: i,
  name: `FR | ${['Été', 'Zoo', 'alpha', 'Beta'][i % 4]} ${(i * 7919) % 300} HD`, added: i % 11 ? ((i * 7919) % 500) * 1000 : undefined,
}));

const lib = (): SourceLibrary => {
  const l = parseM3U('s', '#EXTM3U\n#EXTINF:-1 group-title="News",CNN\nhttp://h/1\n#EXTINF:-1 group-title="Kids",Toons\nhttp://h/2\n#EXTINF:10,Show S01E01\nhttp://h/3.mp4\n');
  return { sourceId: 's', updatedAt: 1, ...l };
};

describe('performance shortcuts', () => {
  it('sorts A-Z and Z-A by cleaned title, provider order on ties', () => {
    const cmp = (a: Movie, b: Movie) => naturalCompare(sortKey(a.name), sortKey(b.name));
    expect(sortItems(movies, 'az')).toEqual(movies.slice().sort((a, b) => cmp(a, b) || a.order - b.order));
    expect(sortItems(movies, 'za')).toEqual(movies.slice().sort((a, b) => cmp(b, a) || a.order - b.order));
  });

  it('finds the newest items without sorting everything', () => {
    const keep = (m: Movie) => m.order % 3 !== 0;
    const slow = movies.filter((m) => m.added && keep(m)).sort((a, b) => b.added! - a.added! || a.order - b.order);
    for (const n of [1, 40, 200, 5000]) expect(newestItems(movies, n, keep)).toEqual(slow.slice(0, n));
  });

  it('parses channels mixed between programmes, whatever the chunk size', () => {
    let xml = '';
    for (let i = 0; i < 60; i++) {
      if (i % 20 === 10) xml += `<channel id="c${i}"/>`;
      xml += `<programme start="20240101100000" stop="20240101110000" channel="x"><title>P${i}</title></programme>`;
    }
    for (const size of [1, 7, 500, 1e6]) {
      const seen: string[] = [];
      const p = new XmltvParser({ from: 0, to: Infinity }, (x) => seen.push(x.title), (c) => seen.push(c.id));
      for (let i = 0; i < xml.length; i += size) p.push(xml.slice(i, i + size));
      p.end();
      expect(seen).toHaveLength(63);
      expect(seen.slice(9, 13)).toEqual(['P9', 'c10', 'P10', 'P11']);
    }
  });

  it('recognizes an unchanged library, and the fingerprint is saved with it', () => {
    const a = lib();
    const f = fingerprint(a);
    expect(fingerprint({ ...lib(), updatedAt: 999, account: { status: 'Active', expiresAt: 5 } })).toBe(f);
    expect(unpackLibrary<SourceLibrary>(decode(encode(packLibrary({ ...a, fingerprint: f })))).fingerprint).toBe(f);
  });

  it('notices renamed, moved, removed or moved-server content', () => {
    const f = fingerprint(lib());
    const changed = (fn: (l: SourceLibrary) => void) => {
      const l = lib();
      fn(l);
      return fingerprint(l);
    };
    expect(changed((l) => (l.live[0].name = 'CNN 2'))).not.toBe(f);
    expect(changed((l) => (l.live[0].url = 'http://h/9'))).not.toBe(f);
    expect(changed((l) => l.live.reverse())).not.toBe(f);
    expect(changed((l) => l.live.pop())).not.toBe(f);
    expect(changed((l) => (l.episodes![l.series[0].key][0].title = 'x'))).not.toBe(f);
    expect(changed((l) => (l.server = 'http://b'))).not.toBe(f);
  });

  it('asks TMDB for card-sized posters only', () => {
    const t = 'https://image.tmdb.org/t/p/';
    for (const s of ['w500', 'w600_and_h900_bestv2', 'w780', 'original']) expect(cardImageUrl(t + s + '/a.jpg')).toBe(t + 'w342/a.jpg');
    for (const u of [t + 'w185/a.jpg', 'http://other/t/p/original/a.jpg']) expect(cardImageUrl(u)).toBe(u);
  });
});
