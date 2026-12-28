// Ids for titles of sources that give none (M3U playlists): made from the name, so they survive a
// reordered playlist or a new address.

/** 64-bit text hash as a short id. */
export function hash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** `prefix`: l (channel), m (movie), s (series), e (episode). Entries sharing a name get a suffix. */
export function nameId(prefix: string, name: string): string {
  return prefix + '-' + hash(name.trim().toLowerCase());
}
