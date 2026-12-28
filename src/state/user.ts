// Sources, profiles and per-profile data (favorites, lists, history, category choices, settings).
// Everything lives on the TV in IndexedDB; Backup / Restore exports it as one JSON file.

import { anyIdMatches, defaultCategoryPrefs, idMatches, type CategoryPrefs, type CategoryView } from '@/core/categories';
import type { MediaKind, Source } from '@/core/models';
import { dbGet, dbKeys, dbPut, rebuildDatabase } from '@/platform/db';
import { createStore } from './store';

export type ThemeId = 'midnight' | 'matrix' | 'amber' | 'purple' | 'synthwave' | 'paper';
export type PlayerEngine = 'native' | 'html5';

export interface SubtitleStyle {
  size: 'small' | 'medium' | 'large' | 'xlarge';
  color: string;
  background: 'none' | 'shadow' | 'box';
  position: 'bottom' | 'raised' | 'top';
}

export type BufferLevel = 'auto' | 'low' | 'medium' | 'high' | 'max';

export const BUFFER_SECONDS: Record<BufferLevel, number> = { auto: 0, low: 2, medium: 5, high: 10, max: 20 };

export interface ProfileSettings {
  theme: ThemeId;
  playerEngine: PlayerEngine;
  liveFormat: 'ts' | 'm3u8';
  autoplayNext: boolean;
  showRecent: boolean;
  /** Include hidden categories in search results. */
  searchHidden: boolean;
  subtitles: SubtitleStyle;
  subtitleLanguage: string;
  subtitlesAuto: boolean;
  audioLanguage: string;
  clock24h: boolean;
  /** Player buffer: how much is loaded before playing (see BUFFER_SECONDS). */
  buffer: BufferLevel;
  /** AVPlay element size: 'minimal' (1 px, no center mark) or 'full' (some firmware may need it). */
  videoSurface?: 'minimal' | 'full';
}

export interface FavoriteList {
  id: string;
  name: string;
  items: string[];
}

export interface HistoryEntry {
  key: string; // item key (channel, movie or series)
  kind: MediaKind;
  at: number;
  /** Series: last episode key watched. */
  episodeKey?: string;
}

export interface ResumePoint {
  pos: number; // seconds
  dur: number;
  at: number;
}

export interface Profile {
  id: string;
  name: string;
  avatar: number;
  pin?: string;
  kids?: boolean;
}

export interface ProfileData {
  favorites: string[];
  lists: FavoriteList[];
  history: HistoryEntry[];
  resume: Record<string, ResumePoint>;
  /** Movies, episodes and whole series marked as watched (key -> when). */
  watched?: Record<string, number>;
  recentSearches: string[];
  categories: Record<MediaKind, CategoryPrefs>;
  /** Category view ids locked by parental control. */
  locked: string[];
  /** Favorite categories per section (view ids), shown first in category lists. */
  favoriteCategories: Record<MediaKind, string[]>;
  settings: ProfileSettings;
}

export interface AppSettings {
  language: string;
  /** Parental control PIN (global). Empty = not set. */
  parentalPin: string;
  /** Locked categories are hidden completely, or shown and PIN-gated. */
  lockMode: 'hide' | 'pin';
  refreshOnLaunch: boolean;
  /** Hours of guide to keep ahead / behind. */
  epgHoursAhead: number;
  epgHoursBack: number;
  lastProfileId?: string;
  /** New categories after a refresh: shown or hidden automatically. */
  newCategories: 'show' | 'hide';
  /** Don't keep the titles of categories hidden in every profile (smaller, faster library). */
  skipHidden: boolean;
}

export function defaultSettings(): ProfileSettings {
  return {
    theme: 'midnight',
    playerEngine: 'native',
    liveFormat: 'ts',
    autoplayNext: true,
    showRecent: true,
    searchHidden: false,
    subtitles: { size: 'medium', color: '#ffffff', background: 'shadow', position: 'bottom' },
    subtitleLanguage: 'en',
    subtitlesAuto: false,
    audioLanguage: '',
    clock24h: false,
    buffer: 'auto',
  };
}

export function defaultProfileData(): ProfileData {
  return {
    favorites: [],
    lists: [],
    history: [],
    resume: {},
    watched: {},
    recentSearches: [],
    categories: { live: defaultCategoryPrefs('live'), movie: defaultCategoryPrefs('movie'), series: defaultCategoryPrefs('series') },
    locked: [],
    favoriteCategories: { live: [], movie: [], series: [] },
    settings: defaultSettings(),
  };
}

export function defaultAppSettings(): AppSettings {
  return { language: 'en', parentalPin: '', lockMode: 'hide', refreshOnLaunch: true, epgHoursAhead: 24, epgHoursBack: 2, newCategories: 'show', skipHidden: true };
}

export interface UserState {
  loaded: boolean;
  sources: Source[];
  profiles: Profile[];
  app: AppSettings;
  activeProfileId: string | null;
  data: ProfileData;
  /** Parental PIN entered this session. */
  unlocked: boolean;
}

export const user = createStore<UserState>({
  loaded: false,
  sources: [],
  profiles: [],
  app: defaultAppSettings(),
  activeProfileId: null,
  data: defaultProfileData(),
  unlocked: false,
});

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Merges stored data over defaults so new settings get default values after an update. */
function withDefaults(d: Partial<ProfileData> | undefined): ProfileData {
  const def = defaultProfileData();
  if (!d) return def;
  return {
    ...def,
    ...d,
    categories: {
      live: { ...def.categories.live, ...(d.categories && d.categories.live) },
      movie: { ...def.categories.movie, ...(d.categories && d.categories.movie) },
      series: { ...def.categories.series, ...(d.categories && d.categories.series) },
    },
    settings: { ...def.settings, ...d.settings, subtitles: { ...def.settings.subtitles, ...(d.settings && d.settings.subtitles) } },
  };
}

/** The orphaned `profile:<id>` record with the most recent activity, if any. */
async function lastUsedProfileId(): Promise<string | undefined> {
  const keys = (await dbKeys('kv')).filter((k) => k.indexOf('profile:') === 0);
  let best: string | undefined;
  let bestScore = -1;
  for (const k of keys) {
    const d = await dbGet<Partial<ProfileData>>('kv', k).catch(() => undefined);
    if (!d) continue;
    const last = d.history && d.history.length ? d.history[0].at || 0 : 0;
    const size = (d.favorites ? d.favorites.length : 0) + (d.history ? d.history.length : 0);
    const hidden = d.categories ? ['live', 'movie', 'series'].reduce((n, kind) => n + (((d.categories as any)[kind] || {}).hidden || []).length, 0) : 0;
    const score = last || (size + hidden > 0 ? size + hidden : -1);
    if (score > bestScore) {
      bestScore = score;
      best = k.slice('profile:'.length);
    }
  }
  return best;
}

export async function loadUser(): Promise<void> {
  const [sources, profiles, app] = await Promise.all([
    dbGet<Source[]>('kv', 'sources'),
    dbGet<Profile[]>('kv', 'profiles'),
    dbGet<AppSettings>('kv', 'app'),
  ]);
  let list = profiles || [];
  if (!list.length) {
    // Before 0.1.12 the automatic "Me" profile was never saved: each launch made a new one and
    // favorites, history and category choices were left under an old id. Pick that data up again.
    list = [{ id: (await lastUsedProfileId().catch(() => undefined)) || uid(), name: 'Me', avatar: 0 }];
    await dbPut('kv', 'profiles', list).catch((e) => console.warn('save profiles failed', e));
  }
  user.set({ sources: sources || [], profiles: list, app: { ...defaultAppSettings(), ...app }, loaded: true });
}

// Saving is debounced: many small changes (resume position, focus history) become one write.
const timers: Record<string, ReturnType<typeof setTimeout>> = {};
function saveLater(key: string, value: () => unknown, ms = 400) {
  clearTimeout(timers[key]);
  timers[key] = setTimeout(() => {
    dbPut('kv', key, value()).catch((e: Error) => {
      console.warn('save failed', key, e);
      // The database is over its quota (old TVs don't reclaim deleted space): rebuild it once, retry.
      if (!rebuilt && /Quota/i.test(String(e && e.message))) {
        rebuilt = true;
        rebuildDatabase()
          .then(() => dbPut('kv', key, value()))
          .catch((e2) => console.warn('rebuild failed', e2));
      }
    });
  }, ms);
}
let rebuilt = false;

export function saveSources(sources: Source[]): void {
  user.set({ sources });
  saveLater('sources', () => user.get().sources, 0);
}

export function saveProfiles(profiles: Profile[]): void {
  user.set({ profiles });
  saveLater('profiles', () => user.get().profiles, 0);
}

export function updateApp(patch: Partial<AppSettings>): void {
  user.set((s) => ({ app: { ...s.app, ...patch } }));
  saveLater('app', () => user.get().app, 0);
}

export async function activateProfile(id: string): Promise<void> {
  const data = withDefaults(await dbGet<ProfileData>('kv', `profile:${id}`));
  data.categories.live.newCategories = user.get().app.newCategories;
  data.categories.movie.newCategories = user.get().app.newCategories;
  data.categories.series.newCategories = user.get().app.newCategories;
  user.set({ activeProfileId: id, data, unlocked: false });
  updateApp({ lastProfileId: id });
}

export function updateData(fn: (d: ProfileData) => Partial<ProfileData>): void {
  const id = user.get().activeProfileId;
  user.set((s) => ({ data: { ...s.data, ...fn(s.data) } }));
  if (id) saveLater(`profile:${id}`, () => user.get().data);
}

export function updateSettings(patch: Partial<ProfileSettings>): void {
  updateData((d) => ({ settings: { ...d.settings, ...patch } }));
}

export function updateCategoryPrefs(kind: MediaKind, fn: (p: CategoryPrefs) => CategoryPrefs): void {
  updateData((d) => ({ categories: { ...d.categories, [kind]: fn(d.categories[kind]) } }));
}

export function activeProfile(): Profile | undefined {
  const s = user.get();
  return s.profiles.find((p) => p.id === s.activeProfileId);
}

// ---- Favorites, lists, history -------------------------------------------------------------

export function isFavorite(key: string): boolean {
  return user.get().data.favorites.indexOf(key) >= 0;
}

/** Adds or removes a favorite category; returns true when it is now a favorite. */
export function toggleFavoriteCategory(kind: MediaKind, view: CategoryView): boolean {
  const list = user.get().data.favoriteCategories[kind] || [];
  const on = !anyIdMatches(list, view);
  updateData((d) => {
    const cur = d.favoriteCategories[kind] || [];
    return {
      favoriteCategories: {
        ...d.favoriteCategories,
        [kind]: on ? cur.concat([view.id]) : cur.filter((id) => !idMatches(id, view)),
      },
    };
  });
  return on;
}

export function toggleFavorite(key: string): boolean {
  const fav = isFavorite(key);
  updateData((d) => ({ favorites: fav ? d.favorites.filter((k) => k !== key) : [key].concat(d.favorites) }));
  return !fav;
}

/** Moves a favorite among the ones listed with it (`shown`: their keys, in the order on screen). */
export function moveFavorite(key: string, where: 'top' | 'up' | 'down', shown: string[]): void {
  const at = shown.indexOf(key);
  const other = where === 'top' ? shown[0] : shown[at + (where === 'up' ? -1 : 1)];
  if (at < 0 || !other || other === key) return;
  updateData((d) => {
    const list = d.favorites.filter((k) => k !== key);
    const i = list.indexOf(other);
    if (i < 0) return {};
    list.splice(where === 'down' ? i + 1 : i, 0, key);
    return { favorites: list };
  });
}

/** Takes a title out of "Continue watching" / "Recently watched", with its resume point. */
export function removeFromHistory(key: string): void {
  updateData((d) => {
    const gone = d.history.filter((h) => h.key === key);
    if (!gone.length) return {};
    const resume = { ...d.resume };
    delete resume[key];
    for (const h of gone) if (h.episodeKey) delete resume[h.episodeKey];
    return { history: d.history.filter((h) => h.key !== key), resume };
  });
}

export function addToList(listId: string, key: string): void {
  updateData((d) => ({
    lists: d.lists.map((l) => (l.id === listId && l.items.indexOf(key) < 0 ? { ...l, items: [key].concat(l.items) } : l)),
  }));
}

export function removeFromList(listId: string, key: string): void {
  updateData((d) => ({ lists: d.lists.map((l) => (l.id === listId ? { ...l, items: l.items.filter((k) => k !== key) } : l)) }));
}

export function createList(name: string): string {
  const id = uid();
  updateData((d) => ({ lists: d.lists.concat([{ id, name, items: [] }]) }));
  return id;
}

export function deleteList(id: string): void {
  updateData((d) => ({ lists: d.lists.filter((l) => l.id !== id) }));
}

export function recordHistory(entry: Omit<HistoryEntry, 'at'>): void {
  updateData((d) => ({
    history: [{ ...entry, at: Date.now() }].concat(d.history.filter((h) => h.key !== entry.key)).slice(0, 300),
  }));
}

export function isWatched(key: string): boolean {
  const w = user.get().data.watched;
  return !!(w && w[key]);
}

/**
 * Marks titles as watched (or not). Watched titles lose their resume point, so they leave
 * "Continue watching"; `alsoClear` lists more resume keys to drop (a series' episodes).
 */
export function setWatched(keys: string[], on: boolean, alsoClear: string[] = []): void {
  updateData((d) => {
    const watched = { ...(d.watched || {}) };
    const resume = { ...d.resume };
    for (const k of keys) {
      if (on) {
        watched[k] = Date.now();
        delete resume[k];
      } else delete watched[k];
    }
    if (on) for (const k of alsoClear) delete resume[k];
    return { watched, resume };
  });
}

export function saveResume(key: string, pos: number, dur: number): void {
  // Finished (>95%) or barely started (<30s): nothing to resume. Finished also means watched.
  updateData((d) => {
    const resume = { ...d.resume };
    if (dur > 0 && pos / dur > 0.95) {
      delete resume[key];
      return { resume, watched: { ...(d.watched || {}), [key]: Date.now() } };
    }
    if (dur > 0 && pos < 30) delete resume[key];
    else resume[key] = { pos, dur, at: Date.now() };
    return { resume };
  });
}

export function addRecentSearch(q: string): void {
  const t = q.trim();
  if (t.length < 2) return;
  updateData((d) => ({ recentSearches: [t].concat(d.recentSearches.filter((x) => x.toLowerCase() !== t.toLowerCase())).slice(0, 12) }));
}

/** The same data with every item key passed through `map`; null when nothing changed. */
export function mapItemKeys(d: ProfileData, map: (key: string) => string): ProfileData | null {
  let changed = false;
  const m = (k: string) => {
    const n = map(k);
    if (n !== k) changed = true;
    return n;
  };
  // '' = the key is dropped.
  const unique = (list: string[]) => {
    const seen = new Set<string>(['']);
    return list.map(m).filter((k) => !seen.has(k) && !!seen.add(k));
  };
  const record = <T>(o: Record<string, T> | undefined) => {
    const out: Record<string, T> = {};
    for (const k of Object.keys(o || {})) {
      const n = m(k);
      // Two keys that are now one: the first one stays.
      if (n && !(n in out)) out[n] = o![k];
    }
    return out;
  };
  const seen = new Set<string>(['']);
  const next: ProfileData = {
    ...d,
    favorites: unique(d.favorites),
    lists: d.lists.map((l) => ({ ...l, items: unique(l.items) })),
    history: d.history
      .map((h) => {
        const episodeKey = h.episodeKey ? m(h.episodeKey) : '';
        const { episodeKey: _old, ...rest } = h;
        return { ...rest, key: m(h.key), ...(episodeKey ? { episodeKey } : {}) };
      })
      .filter((h) => !seen.has(h.key) && !!seen.add(h.key)),
    resume: record(d.resume),
    watched: record(d.watched),
  };
  return changed ? next : null;
}

/** Applies new item keys to every profile. */
export async function remapItemKeys(map: (key: string) => string): Promise<void> {
  const s = user.get();
  if (s.activeProfileId) {
    const next = mapItemKeys(s.data, map);
    if (next) updateData(() => next);
  }
  for (const p of s.profiles) {
    if (p.id === s.activeProfileId) continue;
    const saved = await dbGet<ProfileData>('kv', `profile:${p.id}`);
    const next = saved && mapItemKeys(withDefaults(saved), map);
    // Not when that profile was opened meanwhile: its data is in memory now.
    if (next && user.get().activeProfileId !== p.id) await dbPut('kv', `profile:${p.id}`, next);
  }
}

// ---- Backup / restore ------------------------------------------------------------------------

export interface Backup {
  app: 'termtv';
  version: 1;
  exportedAt: number;
  sources: Source[];
  profiles: Profile[];
  settings: AppSettings;
  data: Record<string, ProfileData>;
}

export async function exportBackup(): Promise<Backup> {
  const s = user.get();
  const data: Record<string, ProfileData> = {};
  for (const p of s.profiles) {
    data[p.id] = p.id === s.activeProfileId ? s.data : withDefaults(await dbGet<ProfileData>('kv', `profile:${p.id}`));
  }
  return { app: 'termtv', version: 1, exportedAt: Date.now(), sources: s.sources, profiles: s.profiles, settings: s.app, data };
}

export async function importBackup(b: Backup): Promise<void> {
  if (!b || b.app !== 'termtv' || !Array.isArray(b.profiles)) throw new Error('This is not a TermTV backup file');
  await dbPut('kv', 'sources', b.sources || []);
  await dbPut('kv', 'profiles', b.profiles);
  await dbPut('kv', 'app', { ...defaultAppSettings(), ...b.settings });
  for (const id of Object.keys(b.data || {})) await dbPut('kv', `profile:${id}`, b.data[id]);
}

/**
 * Category ids hidden in every profile, per kind: their titles don't need to be kept at all.
 * (A category one profile hides may be another's favorite.)
 */
export async function hiddenInEveryProfile(): Promise<Record<MediaKind, string[]>> {
  const s = user.get();
  const out: Record<MediaKind, string[]> = { live: [], movie: [], series: [] };
  if (!s.app.skipHidden) return out;
  const all: ProfileData[] = [];
  for (const p of s.profiles) {
    if (p.id === s.activeProfileId) all.push(s.data);
    else all.push(withDefaults(await dbGet<ProfileData>('kv', `profile:${p.id}`).catch(() => undefined)));
  }
  if (!all.length) all.push(s.data);
  const rest = (id: string) => id.slice(id.indexOf(':') + 1);
  for (const kind of ['live', 'movie', 'series'] as MediaKind[]) {
    const first = all[0].categories[kind].hidden;
    out[kind] = first.filter((id) => all.every((d) => d.categories[kind].hidden.some((h) => h === id || rest(h) === rest(id))));
  }
  return out;
}
