// Favorites, history and resume points of M3U sources point at titles by key. Playlists carry no
// ids, so keys come from names (see M3UCollector). Before 0.1.25 they were positions in the file
// ("l12"), and one channel added at the top shifted every favorite. This finds the current key of a
// title that a saved key no longer matches.

import type { Channel, Episode, Movie, Series } from './models';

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
  /** Position-based id it had before 0.1.25, when it can be told. */
  old?: string;
}

function refs(lib: RelinkLibrary): Ref[] {
  const out: Ref[] = [];
  const norm = (s: string) => s.trim().toLowerCase();
  for (const c of lib.live) out.push({ key: c.key, name: 'live|' + norm(c.name), url: c.url, old: 'l' + c.order });
  for (const m of lib.movies) out.push({ key: m.key, name: 'movie|' + norm(m.name), url: m.url, old: 'm' + m.order });
  for (const s of lib.series) {
    out.push({ key: s.key, name: 'series|' + norm(s.name), old: 's' + s.order });
    for (const e of (lib.episodes && lib.episodes[s.key]) || []) out.push({ key: e.key, name: `ep|${norm(s.name)}|${e.season}|${e.episode}`, url: e.url });
  }
  return out;
}

const POSITIONAL = /:(live|movie|series):([lmse]\d+)$/;

/**
 * Returns a function mapping a saved key of this source to its current key. `before` is the library
 * the saved keys were made with (none: only position-based keys are looked up).
 */
export function relinker(sourceId: string, before: RelinkLibrary | undefined, now: RelinkLibrary): (key: string) => string {
  const prefix = sourceId + ':';
  let index: { keys: Set<string>; byName: Map<string, Ref>; byUrl: Map<string, Ref>; byOld: Map<string, Ref>; before: Map<string, Ref> } | undefined;
  // Built on the first key that needs it: usually none does.
  const build = () => {
    const ix = { keys: new Set<string>(), byName: new Map<string, Ref>(), byUrl: new Map<string, Ref>(), byOld: new Map<string, Ref>(), before: new Map<string, Ref>() };
    for (const r of refs(now)) {
      ix.keys.add(r.key);
      if (!ix.byName.has(r.name)) ix.byName.set(r.name, r);
      if (r.url && !ix.byUrl.has(r.url)) ix.byUrl.set(r.url, r);
      if (r.old) ix.byOld.set(r.old, r);
    }
    if (before) for (const r of refs(before)) ix.before.set(r.key, r);
    return ix;
  };
  return (key) => {
    if (key.lastIndexOf(prefix, 0) !== 0) return key;
    const pos = POSITIONAL.exec(key);
    if (!pos && !before) return key;
    const ix = index || (index = build());
    if (ix.keys.has(key)) return key;
    const was = ix.before.get(key);
    if (!was) {
      const at = pos && ix.byOld.get(pos[2]);
      return at ? at.key : key;
    }
    const sameUrl = was.url ? ix.byUrl.get(was.url) : undefined;
    const kind = was.name.slice(0, was.name.indexOf('|'));
    if (sameUrl && sameUrl.name === was.name) return sameUrl.key;
    const sameName = ix.byName.get(was.name);
    if (sameName) return sameName.key;
    // Same address, new name: renamed by the provider.
    return sameUrl && sameUrl.name.lastIndexOf(kind + '|', 0) === 0 ? sameUrl.key : key;
  };
}

