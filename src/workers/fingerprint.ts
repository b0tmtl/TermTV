// Content fingerprint of a source's library: a refresh that brings nothing new is recognized in
// the worker, and the app skips rebuilding its lists, the search index and the cache.

import type { SourceLibrary } from './protocol';

/** Rebuilt from other fields (`key`), or the same for the whole list. */
const SKIP: Record<string, boolean> = { key: true, sourceId: true, kind: true };

export function fingerprint(lib: SourceLibrary): string {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  const text = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193);
      b = Math.imul(b ^ c, 0x5bd1e995);
      b ^= b >>> 15;
    }
    // Separator, so ["ab", "c"] and ["a", "bc"] differ.
    a = Math.imul(a ^ 0x1f, 0x01000193);
    b = Math.imul(b ^ 0x1f, 0x5bd1e995);
  };
  const rows = (list: object[]) => {
    text('#' + list.length);
    for (const row of list as Array<Record<string, unknown>>) {
      for (const f in row) {
        if (SKIP[f] || row[f] === undefined) continue;
        text(f);
        text(String(row[f]));
      }
    }
  };
  rows(lib.categories);
  // The kind is skipped above; for categories it matters.
  for (const c of lib.categories) text(c.kind);
  rows(lib.live);
  rows(lib.movies);
  rows(lib.series);
  if (lib.episodes) {
    for (const k of Object.keys(lib.episodes)) {
      text(k);
      rows(lib.episodes[k]);
    }
  }
  text(lib.epgUrls.join('\n'));
  text(lib.server || '');
  // Not the account: it isn't content, and some servers send a new expiry date every time.
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}
