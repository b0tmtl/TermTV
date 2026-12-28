// Messages between the main thread and the workers.

import type { Category, Channel, Episode, MediaKind, Movie, Programme, Series, Source } from '@/core/models';
import type { SearchResult } from '@/core/search/engine';
import type { XtreamAccount } from '@/providers/xtream';

export interface SourceLibrary {
  sourceId: string;
  updatedAt: number;
  categories: Category[];
  live: Channel[];
  movies: Movie[];
  series: Series[];
  /** M3U only: episodes per series key. */
  episodes?: Record<string, Episode[]>;
  epgUrls: string[];
  account?: XtreamAccount;
  /** Xtream: the server URL that answered (the main one or a backup). */
  server?: string;
  /** Content hash of the last refresh (see fingerprint.ts); absent once titles were dropped since. */
  fingerprint?: string;
  /** Sections the server didn't answer for; the app keeps the ones it has. Never saved. */
  failed?: MediaKind[];
  /** Sections that have never loaded. Saved: the next launch asks for them again. */
  incomplete?: MediaKind[];
}

export interface SourceEpg {
  sourceId: string;
  updatedAt: number;
  from: number;
  to: number;
  /** epg channel id -> programmes sorted by start */
  programmes: Record<string, Programme[]>;
  /** channel key -> epg channel id, for channels matched by display name */
  matched: Record<string, string>;
}

export interface EpgChannelRef {
  key: string;
  epgId?: string;
  name: string;
}

export type LibraryRequest =
  | { type: 'refresh'; id: number; source: Source; proxy?: string; skip?: Partial<Record<MediaKind, string[]>>; known?: string }
  | { type: 'decode'; id: number; store: 'library' | 'epg'; chunks: ArrayBuffer[] }
  | { type: 'gunzip'; id: number; chunks: ArrayBuffer[] }
  | { type: 'encode'; id: number; store: 'library' | 'epg'; key: string; value?: unknown }
  | { type: 'epg'; id: number; source: Source; urls: string[]; channels: EpgChannelRef[]; hoursBack: number; hoursAhead: number; proxy?: string };

export type LibraryResponse =
  | { type: 'progress'; id: number; stage: string; loaded?: number; total?: number }
  | { type: 'library'; id: number; library: SourceLibrary | null; info?: string; sentAt?: number }
  /** The refresh brought the library the app already has (`known`). */
  | { type: 'unchanged'; id: number; updatedAt: number; account?: XtreamAccount }
  | { type: 'epg'; id: number; epg: SourceEpg | null }
  | { type: 'encoded'; id: number; chunks: ArrayBuffer[] }
  | { type: 'raw'; id: number; bytes: ArrayBuffer; ms: number }
  | { type: 'ok'; id: number }
  | { type: 'error'; id: number; message: string };

/**
 * Search documents as parallel arrays: posting 100k small objects to a worker takes about a second
 * on a TV, plain strings and typed arrays a fraction of that. The worker computes the duplicate
 * groups of movies and series itself (also too slow for the UI thread).
 */
export interface SearchBuildDocs {
  texts: string[];
  /** DocKind bit per doc. */
  kinds: Uint8Array;
  /** Channel number, 0 when none. */
  numbers?: Int32Array;
  /** Release year, 0 when unknown. */
  years?: Int16Array;
}

export type SearchRequest =
  | { type: 'build'; id: number; docs: SearchBuildDocs; guide?: boolean }
  | { type: 'query'; id: number; q: string; kinds: number; limit: number; guide?: boolean }
  | { type: 'variants'; id: number; doc: number }
  | { type: 'exclude'; id: number; mask: Uint8Array | null }
  | { type: 'boost'; id: number; boosts: Array<[number, number]> };

export type SearchResponse =
  | { type: 'built'; id: number; size: number; ms: number }
  | { type: 'result'; id: number; result: SearchResult }
  | { type: 'variants'; id: number; docs: number[] }
  | { type: 'ok'; id: number }
  | { type: 'error'; id: number; message: string };
