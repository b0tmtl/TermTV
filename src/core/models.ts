// Shared data model. Every provider (Xtream, M3U) is normalized into these shapes.

export type MediaKind = 'live' | 'movie' | 'series';

export type SourceType = 'xtream' | 'm3u';

export interface XtreamSourceConfig {
  type: 'xtream';
  server: string; // e.g. http://provider.example:8080
  username: string;
  password: string;
  /** Other URLs of the same provider, tried in order when the main one doesn't answer. */
  backupServers?: string[];
}

export interface M3USourceConfig {
  type: 'm3u';
  url: string;
  /** Other URLs of the same playlist, tried in order when the main one can't be downloaded. */
  backupUrls?: string[];
  epgUrl?: string; // optional XMLTV override; otherwise read from the playlist header
}

/** Most fallback URLs a source can have. */
export const MAX_BACKUPS = 10;

export type SourceConfig = XtreamSourceConfig | M3USourceConfig;

export interface Source {
  id: string;
  name: string;
  enabled: boolean;
  config: SourceConfig;
  addedAt: number;
  lastRefresh?: number;
  lastError?: string;
}

export interface Category {
  /** Globally unique: `${sourceId}:${kind}:${providerId}` */
  key: string;
  sourceId: string;
  kind: MediaKind;
  providerId: string;
  name: string;
  /** Position in the provider's list. */
  order: number;
  /** Titles not kept because the category is hidden (see "Don't load hidden categories"). */
  skipped?: number;
}

interface BaseItem {
  /** Globally unique: `${sourceId}:${kind}:${providerId}` */
  key: string;
  sourceId: string;
  kind: MediaKind;
  providerId: string;
  name: string;
  categoryKey: string;
  /** Position in the provider's list (within its category). */
  order: number;
  image?: string;
  /** Unix ms; when the provider says it was added. */
  added?: number;
}

export interface Channel extends BaseItem {
  kind: 'live';
  number?: number;
  epgId?: string;
  /** Direct URL for M3U; for Xtream the URL is built at play time. */
  url?: string;
  /** Catch-up available: the provider keeps past programmes. */
  archive?: boolean;
  /** Days of catch-up, when known. */
  archiveDays?: number;
  /** M3U: "type|template" of the catch-up address (see core/catchup.ts). */
  catchup?: string;
}

export interface Movie extends BaseItem {
  kind: 'movie';
  year?: number;
  rating?: number;
  ext?: string;
  url?: string;
}

export interface Series extends BaseItem {
  kind: 'series';
  year?: number;
  rating?: number;
  plot?: string;
}

export type Item = Channel | Movie | Series;

export interface Episode {
  key: string;
  seriesKey: string;
  providerId: string;
  season: number;
  episode: number;
  title: string;
  plot?: string;
  image?: string;
  duration?: number; // seconds
  ext?: string;
  url?: string;
}

export interface MovieDetails {
  plot?: string;
  cast?: string;
  director?: string;
  genre?: string;
  duration?: number;
  backdrop?: string;
  rating?: number;
  year?: number;
  trailer?: string;
}

export interface SeriesDetails extends MovieDetails {
  seasons: number[];
  episodes: Episode[];
}

export interface Programme {
  channelEpgId: string;
  start: number; // unix ms
  end: number;
  title: string;
  desc?: string;
  category?: string;
}

export function itemKey(sourceId: string, kind: MediaKind, providerId: string | number): string {
  return `${sourceId}:${kind}:${providerId}`;
}
