import type { SourceLibrary } from '@/workers/protocol';

/** Sections the server didn't answer for: keep the ones of the last refresh. */
export function withKeptSections(lib: SourceLibrary, old: SourceLibrary | undefined): SourceLibrary {
  const failed = lib.failed || [];
  const out: SourceLibrary = { ...lib, failed: undefined };
  // Nothing to keep for a section that has never loaded.
  const never = failed.filter((k) => !old || (old.incomplete || []).indexOf(k) >= 0);
  if (never.length) out.incomplete = never;
  if (!old) return out;
  out.categories = lib.categories.concat(old.categories.filter((c) => failed.indexOf(c.kind) >= 0));
  if (failed.indexOf('live') >= 0) out.live = old.live;
  if (failed.indexOf('movie') >= 0) out.movies = old.movies;
  if (failed.indexOf('series') >= 0) out.series = old.series;
  return out;
}
