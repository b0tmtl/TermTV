// Favorites, history and resume points of M3U sources point at titles by key. Playlists carry no
// ids, so keys come from names (see M3UCollector). Before 0.1.25 they were positions in the file
// ("l12"), and one channel added at the top shifted every favorite. This finds the current key of a
// title that a saved key no longer matches.

import type { Channel, Episode, Movie, Series } from './models';
import { nameId } from './name-id';

export interface RelinkLibrary {
  live: Channel[];
  movies: Movie[];
  series: Series[];
  episodes?: Record<string, Episode[]>;
}

interface Ref {
  key: string;
  /** Kind + name, the same for the same title in two versions of the playlist. */
  name: string;
  url?: string;
  /** Episodes: the name of their series. */
  of?: string;
  /** Position-based id it had before 0.1.25, when it can be told. */
  old?: string;
}

type Kind = 'live' | 'movie' | 'series' | 'ep';
type Entry = Channel | Movie | Series | Episode;

const norm = (s: string) => s.trim().toLowerCase();

function ref(kind: Kind, it: Entry, series?: Series, first?: Episode): Ref {
  if (kind === 'ep') {
    const e = it as Episode;
    return { key: e.key, name: `ep|${norm(series!.name)}|${e.season}|${e.episode}`, url: e.url, of: norm(series!.name) };
  }
  const i = it as Channel | Movie | Series;
  // A series has no address of its own: its first episode stands for it.
  const url = kind === 'series' ? first && 'series|' + first.url : (i as Channel).url;
  return { key: i.key, name: kind + '|' + norm(i.name), url, old: kind[0] + i.order };
}

function each(lib: RelinkLibrary, fn: (kind: Kind, it: Entry, series?: Series, first?: Episode) => void): void {
  for (const c of lib.live) fn('live', c);
  for (const m of lib.movies) fn('movie', m);
  for (const s of lib.series) {
    const eps = (lib.episodes && lib.episodes[s.key]) || [];
    fn('series', s, undefined, eps[0]);
    for (const e of eps) fn('ep', e, s);
  }
}

const POSITIONAL = /:(live|movie|series):([lmse]\d+)$/;

/** "s:live:l-1abc-9xyz" -> "s:live:l-1abc" when the id says other entries share the name. */
function sharedName(key: string): string | undefined {
  const at = key.indexOf('-', key.lastIndexOf(':'));
  const more = at < 0 ? -1 : key.indexOf('-', at + 1);
  return more < 0 ? undefined : key.slice(0, more);
}

/**
 * Returns a function mapping a saved key of this source to its current key, or to '' for a key
 * that can never be found again. `before` is the library the saved keys were made with.
 *
 * A key that is unknown stays as it is: the title is gone and may come back. Position-based keys
 * are the exception. When `before` has them too this is the update to name-based keys: titles that
 * are gone get the key their name gives, and keys that `before` doesn't know are dropped (they
 * would otherwise be taken for a position in some later playlist). Without that, they come from a
 * backup made before 0.1.25, and the position is all there is to go by.
 */
export function relinker(sourceId: string, before: RelinkLibrary | undefined, now: RelinkLibrary): (key: string) => string {
  const prefix = sourceId + ':';
  // Nearly every saved key is still there: finding that out must not cost an index of 100,000
  // names at every update.
  let present: Set<string> | undefined;
  let previous: Map<string, () => Ref> | undefined;
  let index: { byName: Map<string, Ref>; byUrl: Map<string, Ref>; byOld: Map<string, Ref> } | undefined;
  /** Names that several entries share, in either library: their keys depend on the order. */
  const shared = new Set<string>();
  /** Series names like that: the keys of their episodes come from the key of the series. */
  const sharedSeries = new Set<string>();
  let positionalBefore = false;
  const note = (kind: Kind, it: Entry) => {
    const base = sharedName(it.key);
    if (!base) return;
    shared.add(base);
    if (kind === 'series') sharedSeries.add(norm((it as Series).name));
  };
  const stillThere = (key: string) => {
    if (!present) {
      const set = (present = new Set<string>());
      each(now, (kind, it) => (set.add(it.key), note(kind, it)));
    }
    return present.has(key);
  };
  const wasBefore = (key: string): Ref | undefined => {
    if (!before) return undefined;
    if (!previous) {
      const map = (previous = new Map<string, () => Ref>());
      each(before, (kind, it, series, first) => (map.set(it.key, () => ref(kind, it, series, first)), note(kind, it)));
      const first = before.live[0] || before.movies[0] || before.series[0];
      positionalBefore = !!first && POSITIONAL.test(first.key);
    }
    const make = previous.get(key);
    return make && make();
  };
  const build = () => {
    const ix = { byName: new Map<string, Ref>(), byUrl: new Map<string, Ref>(), byOld: new Map<string, Ref>() };
    each(now, (kind, it, series, first) => {
      const r = ref(kind, it, series, first);
      if (!ix.byName.has(r.name)) ix.byName.set(r.name, r);
      if (r.url && !ix.byUrl.has(r.url)) ix.byUrl.set(r.url, r);
      if (r.old) ix.byOld.set(r.old, r);
    });
    return ix;
  };
  const byPosition = (key: string, pos: RegExpExecArray) => {
    if (stillThere(key)) return key;
    const at = (index || (index = build())).byOld.get(pos[2]);
    return at ? at.key : key;
  };
  return (key) => {
    if (key.lastIndexOf(prefix, 0) !== 0) return key;
    const pos = POSITIONAL.exec(key);
    if (!before) return pos ? byPosition(key, pos) : key;
    const was = wasBefore(key);
    if (!was) return !pos ? key : positionalBefore ? '' : byPosition(key, pos);
    // Same key, and no other entry of that name it could have been swapped with.
    const there = stillThere(key);
    if (there && !shared.has(sharedName(key) || key) && !(was.of !== undefined && sharedSeries.has(was.of))) return key;
    const ix = index || (index = build());
    const sameUrl = was.url ? ix.byUrl.get(was.url) : undefined;
    if (sameUrl && sameUrl.name === was.name) return sameUrl.key;
    if (there) return key;
    const sameName = ix.byName.get(was.name);
    if (sameName) return sameName.key;
    // Same address, new name: renamed by the provider.
    const kind = was.name.slice(0, was.name.indexOf('|'));
    if (sameUrl && sameUrl.name.lastIndexOf(kind + '|', 0) === 0) return sameUrl.key;
    if (!pos) return key;
    // Gone for now: the key it will have if it comes back (episodes have none of their own).
    return kind === 'ep' ? '' : `${sourceId}:${kind}:${nameId(kind[0], was.name.slice(kind.length + 1))}`;
  };
}
