// Playback: picks the engine, tracks state, auto-reconnects stalled live streams, saves resume
// points, and handles next episode / channel up-down.

import type { Channel, Episode, Movie, Programme, Series } from '@/core/models';
import { languageName } from '@/core/languages';
import { cleanSubtitle } from '@/core/subtitles';
import { avplayAvailable, AvPlayEngine } from '@/platform/player/avplay';
import { exoAvailable, ExoEngine } from '@/platform/player/exoplayer';
import { Html5Engine } from '@/platform/player/html5';
import type { PlayerEngine, PlayerStatus, Rect, StreamInfo, Track } from '@/platform/player/types';
import { setScreenSaver } from '@/platform/tv';
import { catchupUrl, episodeUrl, isItemLocked, itemByKey, itemsInView, playableUrl, sourceServers, streamUrl, switchServer, viewOfItem } from './library';
import { setPlaying } from './playing';
import { createStore } from './store';
import { BUFFER_SECONDS, recordHistory, saveResume, user, type ProfileSettings } from './user';

export type PlaybackTarget =
  | { kind: 'live'; channel: Channel; list: Channel[] }
  | { kind: 'catchup'; channel: Channel; programme: Programme }
  | { kind: 'movie'; movie: Movie }
  | { kind: 'episode'; series: Series; episode: Episode; episodes: Episode[] };

export type Aspect = 'fit' | 'fill' | 'stretch';

export interface PlayerState {
  target: PlaybackTarget | null;
  status: PlayerStatus;
  time: number;
  duration: number;
  subtitle: string;
  error: string;
  audio: Track[];
  text: Track[];
  audioIndex: number;
  textIndex: number;
  /** true when the video plays in a small window (live preview) instead of full screen. */
  windowed: boolean;
  reconnecting: number;
  /** How full the buffer is while loading, when the engine says so. */
  bufferPercent: number | null;
  /** Switched to a backup server URL ("trying backup URL n of total"). */
  serverNote: { n: number; total: number } | null;
  /** Target position while scrubbing with Left/Right (seconds), null when not scrubbing. */
  scrub: number | null;
  /** Playback speed (1 = normal). */
  speed: number;
  /** Picture size; kept from one video to the next, like the engine does. */
  aspect: Aspect;
  /** Seconds until the next episode starts, while that is announced. */
  nextIn: number | null;
  /** "Stream info" panel shown; stays on from one video to the next. */
  info: boolean;
  engine: string;
}

export const player = createStore<PlayerState>({
  target: null,
  status: 'idle',
  time: 0,
  duration: 0,
  subtitle: '',
  error: '',
  audio: [],
  text: [],
  audioIndex: -1,
  textIndex: -1,
  windowed: false,
  reconnecting: 0,
  bufferPercent: null,
  serverNote: null,
  scrub: null,
  speed: 1,
  aspect: 'fit',
  nextIn: null,
  info: false,
  engine: '',
});

let engine: PlayerEngine | null = null;
let engineKind = '';
let currentUrl = '';
let lastProgressAt = 0;
let lastTime = -1;
let watchdog: ReturnType<typeof setInterval> | undefined;
let resumeTimer: ReturnType<typeof setInterval> | undefined;
let triedAltFormat = false;
/** True once the video has advanced in this session (see saveProgress). */
let playedThisSession = false;
/** Where the current load starts from (0 = the beginning), and when it was started. */
let loadStart = 0;
let loadedAt = 0;
/** True once the video has advanced since the last load. */
let playedSinceLoad = false;
/** The engine starts every load at 1x: apply the chosen speed again once it plays. */
let speedToApply = false;
/** Early ends (dropped connections) without real progress in between, and where the last one was. */
let drops = 0;
let dropAt = 0;
/** Closed while the app was in the background: where to open the movie again. */
let reloadFrom: number | null = null;
/** It was paused then: open it when the user presses play. */
let reloadOnPlay = false;
/**
 * Catch-up streams start at the time in their address and can't be relied on to seek: jumping opens
 * the stream again from there. This is where the open one starts, in seconds into the programme.
 */
let catchupBase = 0;

/** What went wrong since the video was opened (stream info). */
export interface PlaybackHealth {
  /** Times it stopped to wait for data, and for how long in all (ms). */
  stalls: number;
  stalledMs: number;
  /** Times it had to be opened again. */
  reloads: number;
}
let health: PlaybackHealth = { stalls: 0, stalledMs: 0, reloads: 0 };
let stalledAt = 0;

/** Announced this long before the end of an episode (seconds). */
const NEXT_UP = 10;
let nextCancelled = false;
/** Counts down once the episode has ended without announcing the next one. */
let nextTimer: ReturnType<typeof setInterval> | undefined;
/** The user chose a track by hand: stop applying the preferred language. */
let pickedAudio = false;
let pickedText = false;
let wantAudio = -1;
let wantText = -1;
/** Last seek: the clock may stand still for a moment after it. */
let seekedAt = 0;

/** Live channels that keep freezing get a bigger buffer, until the app closes. */
const BIGGER_BUFFERS = [10, 20];
const biggerBuffer = new Map<string, number>();
const STALL_WINDOW = 5 * 60000;
/** When the current channel froze lately. */
let stalls: number[] = [];
let stallTimer: ReturnType<typeof setTimeout> | undefined;
/** Backup server URLs tried since the stream last played. */
let serversTried = 0;
/** Counts stream loads; errors are handled once per load. */
let loadGen = 0;
let handledGen = -1;

/** Channel up/down waits for the last press; until then the previous channel keeps playing. */
const ZAP_DELAY = 300;
let zapTimer: ReturnType<typeof setTimeout> | undefined;
/** Channel shown but not opened yet. */
let zapTarget: PlaybackTarget | null = null;
/** A channel passed while zapping only counts as watched after a few seconds. */
const ZAP_HISTORY_DELAY = 5000;
let historyTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

/** Cancels everything that would act on the current stream later. */
function clearPending() {
  clearTimeout(zapTimer);
  clearTimeout(historyTimer);
  clearTimeout(reconnectTimer);
  clearTimeout(stallTimer);
  clearInterval(nextTimer);
  nextTimer = undefined;
  zapTarget = null;
}

/** Seconds to buffer for this video; 0 = the engine's default. */
function bufferFor(target: PlaybackTarget): number {
  const wanted = BUFFER_SECONDS[user.get().data.settings.buffer || 'auto'] || 0;
  return target.kind === 'live' ? Math.max(wanted, biggerBuffer.get(target.channel.key) || 0) : wanted;
}

/** A live channel froze: the second time within a few minutes, open it again with a bigger buffer. */
function onStall() {
  const { target } = player.get();
  if (!target || target.kind !== 'live') return;
  const now = Date.now();
  stalls = stalls.filter((t) => now - t < STALL_WINDOW).concat([now]);
  if (stalls.length < 2) return;
  const next = BIGGER_BUFFERS.filter((s) => s > bufferFor(target))[0];
  if (!next) return;
  stalls = [];
  biggerBuffer.set(target.channel.key, next);
  load();
}

// While zapping, events still come from the channel being left: ignore them.
const events = {
  status(s: PlayerStatus) {
    if (zapTarget) return;
    // The clock didn't move while paused: that is not a stall.
    const before = player.get().status;
    if (s === 'buffering' && before === 'paused') lastProgressAt = Date.now();
    if (s !== before) clearTimeout(stallTimer);
    if (stalledAt && s !== 'buffering') {
      health.stalledMs += Date.now() - stalledAt;
      stalledAt = 0;
    }
    // Not the wait after a jump: that one is normal.
    if (s === 'buffering' && before === 'playing' && playedSinceLoad && Date.now() - seekedAt > 10000) {
      health.stalls++;
      stalledAt = Date.now();
    }
    // Shorter interruptions are hardly noticed.
    if (s === 'buffering' && before === 'playing' && playedSinceLoad) stallTimer = setTimeout(onStall, 1500);
    player.set({ status: s, bufferPercent: null });
    if (s === 'playing') {
      if (speedToApply && engine) {
        speedToApply = false;
        player.set({ speed: engine.setSpeed(player.get().speed) });
      }
      lastProgressAt = Date.now();
      serversTried = 0;
      player.set({ reconnecting: 0, error: '', serverNote: null });
    }
    if (s === 'ended') onEnded();
  },
  time(t: number) {
    if (zapTarget) return;
    if (t > 0 && lastTime >= 0 && t > lastTime) playedThisSession = playedSinceLoad = true;
    if (Math.abs(t - lastTime) > 0.2) {
      lastTime = t;
      lastProgressAt = Date.now();
    }
    t += catchupBase;
    const duration = videoDuration();
    player.set({ time: t, duration, nextIn: nextTimer ? player.get().nextIn : announceNext(t, duration) });
  },
  subtitle(text: string) {
    if (!zapTarget) player.set({ subtitle: cleanSubtitle(text) });
  },
  error(message: string) {
    if (!zapTarget) onError(message);
  },
  buffering(percent: number) {
    if (zapTarget || !(percent >= 0 && percent <= 100)) return;
    const p = Math.round(percent);
    // Still filling: slow, but not stuck.
    if (p > (player.get().bufferPercent || 0)) lastProgressAt = Date.now();
    player.set({ bufferPercent: p });
  },
  tracks() {
    if (!engine || zapTarget) return;
    const audio = engine.audioTracks();
    const text = engine.textTracks();
    player.set({ audio, text, audioIndex: engine.currentAudio(), textIndex: engine.currentText() });
    applyTrackPreferences(audio, text);
  },
};

/** Length of the video in seconds; a catch-up stream doesn't know how long its programme is. */
function videoDuration(): number {
  const { target } = player.get();
  if (target && target.kind === 'catchup') return (target.programme.end - target.programme.start) / 1000;
  // Closed while the app was in the background: what it was.
  if (reloadFrom !== null) return player.get().duration;
  return engine ? engine.duration() : 0;
}

/** Position in the video, in seconds. */
function videoTime(): number {
  if (reloadFrom !== null) return reloadFrom;
  return engine ? engine.time() + catchupBase : 0;
}

function followingEpisode(dir = 1): Episode | undefined {
  const { target } = player.get();
  if (!target || target.kind !== 'episode') return undefined;
  return target.episodes[target.episodes.findIndex((e) => e.key === target.episode.key) + dir];
}

/** Seconds left before the next episode, in the last moments of this one. */
function announceNext(time: number, duration: number): number | null {
  const left = (duration - time) / (player.get().speed || 1);
  if (left > NEXT_UP + 5) nextCancelled = false; // went back after cancelling
  // Not gone at the very end: players report the full length just before they say it has ended,
  // and the countdown would start over on the last picture.
  // Well past the length the player gave: that length is wrong, the end is not near.
  if (nextCancelled || !(duration > 60) || left > NEXT_UP || left < -3) return null;
  return user.get().data.settings.autoplayNext && followingEpisode() ? Math.max(1, Math.ceil(left)) : null;
}

/** "Cancel" on the announcement: the episode plays to its end, then the player closes. */
export function cancelNext(): boolean {
  if (player.get().nextIn === null) return false;
  if (nextTimer) stop(); // it has ended already
  else {
    nextCancelled = true;
    player.set({ nextIn: null });
  }
  return true;
}

function getEngine(): PlayerEngine {
  const native = user.get().data.settings.playerEngine === 'native';
  const want = native && avplayAvailable() ? 'native' : native && exoAvailable() ? 'exo' : 'html5';
  AvPlayEngine.minimalSurface = user.get().data.settings.videoSurface !== 'full';
  if (engine && engineKind === want) return engine;
  if (engine) engine.destroy();
  engine = want === 'native' ? new AvPlayEngine(events) : want === 'exo' ? new ExoEngine(events) : new Html5Engine(events);
  engineKind = want;
  if (player.get().aspect !== 'fit') engine.setAspect(player.get().aspect);
  player.set({ engine: engine.name });
  return engine;
}

function applyTrackPreferences(audio: Track[], text: Track[]) {
  const s = user.get().data.settings;
  if (!engine) return;
  // Loaded again (reconnect, other buffer): the tracks chosen by hand come back.
  if (pickedAudio && wantAudio !== engine.currentAudio() && audio.some((t) => t.index === wantAudio)) {
    engine.selectAudio(wantAudio);
    player.set({ audioIndex: wantAudio });
  }
  if (pickedText && wantText !== engine.currentText() && (wantText < 0 || text.some((t) => t.index === wantText))) {
    engine.selectText(wantText);
    player.set({ textIndex: wantText });
  }
  // Subtitles are off unless the user wants them, whatever the file or the TV starts with.
  if (!pickedText && !s.subtitlesAuto && engine.currentText() >= 0) {
    engine.selectText(-1);
    player.set({ textIndex: -1, subtitle: '' });
  }
  const pick = (tracks: Track[], lang: string) =>
    lang ? tracks.find((t) => languageName(t.language) === languageName(lang) || t.label.toLowerCase().indexOf(languageName(lang).toLowerCase()) >= 0) : undefined;
  const a = pick(audio, s.audioLanguage);
  if (!pickedAudio && a && a.index !== engine.currentAudio()) engine.selectAudio(a.index);
  if (!pickedText && s.subtitlesAuto && engine.currentText() < 0) {
    const t = pick(text, s.subtitleLanguage) || text[0];
    if (t) {
      engine.selectText(t.index);
      player.set({ textIndex: t.index });
    }
  }
}

function urlFor(target: PlaybackTarget, altFormat = false): string {
  if (target.kind === 'live') {
    const fmt = user.get().data.settings.liveFormat;
    return streamUrl(target.channel, altFormat ? (fmt === 'ts' ? 'm3u8' : 'ts') : fmt);
  }
  if (target.kind === 'catchup') {
    const fmt = user.get().data.settings.liveFormat;
    const { start, end } = target.programme;
    return catchupUrl(target.channel, start + catchupBase * 1000, end, altFormat ? (fmt === 'ts' ? 'm3u8' : 'ts') : fmt);
  }
  if (target.kind === 'movie') return streamUrl(target.movie);
  return episodeUrl(target.series, target.episode);
}

function resumeKey(target: PlaybackTarget): string | null {
  if (target.kind === 'movie') return target.movie.key;
  if (target.kind === 'episode') return target.episode.key;
  return null;
}

export async function play(target: PlaybackTarget, opts: { startAt?: number; windowed?: Rect | null; zapped?: boolean } = {}): Promise<void> {
  saveProgress();
  clearPending();
  triedAltFormat = false;
  serversTried = 0;
  playedThisSession = false;
  pickedAudio = false;
  pickedText = false;
  stalls = [];
  drops = 0;
  dropAt = 0;
  catchupBase = 0;
  nextCancelled = false;
  health = { stalls: 0, stalledMs: 0, reloads: 0 };
  stalledAt = 0;
  setPlaying(true);
  clearTimeout(scrubTimer);
  const e = getEngine();
  player.set({
    target, status: 'loading', time: 0, duration: 0, subtitle: '', error: '', audio: [], text: [],
    audioIndex: -1, textIndex: -1, windowed: !!opts.windowed, reconnecting: 0, bufferPercent: null, serverNote: null, scrub: null, speed: 1, nextIn: null,
  });
  e.setRect(opts.windowed || null);
  windowKey = rectKey(opts.windowed);
  windowRect = opts.windowed || null;
  currentUrl = urlFor(target);
  if (target.kind === 'live') {
    const record = () => recordHistory({ key: target.channel.key, kind: 'live' });
    if (opts.zapped) historyTimer = setTimeout(record, ZAP_HISTORY_DELAY);
    else record();
  }
  else if (target.kind === 'movie') recordHistory({ key: target.movie.key, kind: 'movie' });
  else if (target.kind === 'episode') recordHistory({ key: target.series.key, kind: 'series', episodeKey: target.episode.key });
  setScreenSaver(false);
  startTimers();
  await load(opts.startAt);
}

/** Where to continue a movie or episode after loading it again. */
function position(): number | undefined {
  const st = player.get();
  if (!st.target || st.target.kind === 'live') return undefined;
  // The jump to the starting point hasn't happened: the time shown is not where the user was.
  if (loadStart && st.time < loadStart - 30 && (!playedSinceLoad || Date.now() - loadedAt < 20000)) return loadStart;
  return st.time > 5 ? st.time : undefined;
}

async function load(startAt?: number) {
  const st = player.get();
  if (!st.target || !engine) return;
  clearTimeout(reconnectTimer);
  clearTimeout(stallTimer);
  loadGen++;
  reloadFrom = null;
  reloadOnPlay = false;
  if (st.target.kind === 'catchup') {
    // Addresses are to the minute.
    catchupBase = Math.floor((startAt || 0) / 60) * 60;
    startAt = undefined;
    currentUrl = urlFor(st.target, triedAltFormat);
    player.set({ time: catchupBase, duration: videoDuration() });
  }
  lastProgressAt = Date.now();
  lastTime = -1;
  loadStart = startAt || 0;
  loadedAt = seekedAt = Date.now();
  playedSinceLoad = false;
  speedToApply = st.speed !== 1;
  try {
    await engine.load(playableUrl(currentUrl), { live: st.target.kind === 'live', startAt, bufferSeconds: bufferFor(st.target) });
  } catch {
    /* reported through events.error */
  }
}

function sourceOf(target: PlaybackTarget): string {
  return target.kind === 'live' || target.kind === 'catchup' ? target.channel.sourceId : target.kind === 'movie' ? target.movie.sourceId : target.series.sourceId;
}

/** Next backup server URL for this stream, if any is left untried. True when switched. */
function tryNextServer(st: PlayerState): boolean {
  if (!st.target) return false;
  const sid = sourceOf(st.target);
  const total = sourceServers(sid).length;
  if (total < 2 || serversTried >= total - 1) return false;
  const sw = switchServer(sid, true);
  if (!sw) return false;
  serversTried++;
  triedAltFormat = false;
  currentUrl = urlFor(st.target);
  player.set({ status: 'buffering', serverNote: { n: sw.n, total: sw.total } });
  load(position());
  return true;
}

function onError(message: string) {
  const st = player.get();
  if (!st.target) return;
  // One failure often arrives as two errors (media error + rejected play()): handle it once.
  if (handledGen === loadGen) return;
  handledGen = loadGen;
  // Live: an Xtream stream that fails as .ts often works as .m3u8 (and the other way round).
  if ((st.target.kind === 'live' || st.target.kind === 'catchup') && !triedAltFormat && st.target.channel.sourceId && /\/(live|timeshift)\//.test(currentUrl)) {
    triedAltFormat = true;
    currentUrl = urlFor(st.target, true);
    load(position());
    return;
  }
  // The server may be down: try the source's backup URLs before giving up.
  if (tryNextServer(st)) return;
  if (st.target.kind === 'live' && st.reconnecting < 5) {
    reconnect();
    return;
  }
  player.set({ status: 'error', error: message });
}

function reconnect() {
  const st = player.get();
  if (!st.target) return;
  const n = st.reconnecting + 1;
  // A live stream that keeps stalling: its server may be failing, move to a backup URL.
  if (n >= 3 && tryNextServer(st)) return;
  health.reloads++;
  player.set({ reconnecting: n, status: 'buffering' });
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    if (player.get().target === st.target) load(position());
  }, Math.min(8000, 1000 * n));
}

/** Stops trying: closes the stream, so it can't start behind the error message. */
function giveUp(message: string) {
  clearTimeout(reconnectTimer);
  if (engine) engine.stop();
  player.set({ status: 'error', error: message });
}

function startTimers() {
  clearInterval(watchdog);
  clearInterval(resumeTimer);
  // Auto-reconnect: a stream that stops moving is reloaded (live after 15 s, movies after 45 s, or
  // 12 s when they are not even waiting for data).
  watchdog = setInterval(() => {
    const st = player.get();
    if (!st.target || zapTarget || document.hidden) return;
    const live = st.target.kind === 'live';
    const waited = Date.now() - lastProgressAt;
    // Filling a big buffer takes that much longer.
    const extra = bufferFor(st.target) * 1000;
    // "Playing" with a clock that stands still, not waiting for data: the TV's decoder got stuck.
    const stuck =
      !live && st.status === 'playing' && playedSinceLoad && waited > 12000 && Date.now() - seekedAt > 30000 && st.duration - st.time > 30;
    if (st.status === 'loading' && waited > (live ? 20000 : 45000) + extra) {
      // The server never answered: same steps as an error (other format, backup URL, retries).
      lastProgressAt = Date.now();
      onError('TIMEOUT');
      if (player.get().status === 'error') giveUp('TIMEOUT');
    } else if ((st.status === 'playing' || st.status === 'buffering') && (stuck || waited > (live ? 15000 : 45000) + extra)) {
      lastProgressAt = Date.now();
      if (st.reconnecting < 10) reconnect();
      else giveUp('TIMEOUT');
    }
  }, 3000);
  resumeTimer = setInterval(saveProgress, 10000);
}

/**
 * Saves the resume point. Only once the video has really played in this session: backing out while
 * it is still loading (position 0) used to erase the resume point (under 30 s counts as "not
 * started").
 */
function saveProgress() {
  const st = player.get();
  if (!st.target || !engine || !playedThisSession) return;
  const key = resumeKey(st.target);
  // Closed in the background: where it was, or where the user moved it since.
  const dur = reloadFrom !== null ? st.duration : engine.duration();
  const pos = reloadFrom !== null ? reloadFrom : engine.time();
  if (!key || !(dur > 0) || !(pos >= 0)) return;
  // Still before the position we started from: the jump to it hasn't happened yet.
  if (loadStart > 30 && pos < loadStart - 30 && Date.now() - loadedAt < 60000) return;
  saveResume(key, pos, dur);
}

/**
 * A connection that drops can look like the end of the file. Far from the end, load again from
 * there; three times without getting further means the file really stops there.
 */
function droppedEarly(st: PlayerState): boolean {
  if (!st.target || st.target.kind === 'live' || !playedThisSession) return false;
  const dur = videoDuration();
  if (!(dur > 0) || st.time > dur * 0.9 || dur - st.time < 30) return false;
  drops = st.time > dropAt + 30 ? 1 : drops + 1;
  dropAt = st.time;
  return drops <= 3;
}

function onEnded() {
  const st = player.get();
  saveProgress();
  // A programme still on air, watched from its start, ends where live TV is: carry on live.
  if (st.target && st.target.kind === 'catchup' && playedThisSession) {
    const { channel, programme } = st.target;
    if (programme.end > Date.now() && programme.start + st.time * 1000 > Date.now() - 180000) {
      play({ kind: 'live', channel, list: [channel] }).catch((e) => console.warn('play failed', e));
      return;
    }
  }
  if (droppedEarly(st)) return reconnect();
  if (!st.target) return;
  if (user.get().data.settings.autoplayNext && !nextCancelled && followingEpisode()) {
    if (st.nextIn !== null) nextEpisode();
    else countDownToNext(); // ended sooner than its length said
    return;
  }
  if (st.target.kind === 'live') return reconnect();
  // Nothing left to play: close, which takes the player screen back to where it was opened.
  playedThisSession = false; // saved above; some engines report position 0 once ended
  stop();
}

function countDownToNext() {
  playedThisSession = false; // saved already
  player.set({ nextIn: NEXT_UP });
  clearInterval(nextTimer);
  nextTimer = setInterval(() => {
    if (document.hidden) return;
    const left = (player.get().nextIn || 0) - 1;
    if (left > 0) player.set({ nextIn: left });
    else nextEpisode();
  }, 1000);
}

/** Stream details and what went wrong so far, for the "stream info" panel. */
export function playbackInfo(): StreamInfo & PlaybackHealth {
  const waiting = stalledAt ? Date.now() - stalledAt : 0;
  return { ...(engine && engine.info ? engine.info() : {}), ...health, stalledMs: health.stalledMs + waiting };
}

export function toggleInfo(): void {
  player.set({ info: !player.get().info });
}

export function stop(): void {
  saveProgress();
  clearPending();
  clearInterval(watchdog);
  clearInterval(resumeTimer);
  if (engine) engine.stop();
  setScreenSaver(true);
  windowKey = null;
  windowRect = null;
  reloadFrom = null;
  setPlaying(false);
  player.set({ target: null, status: 'idle', subtitle: '', windowed: false, nextIn: null });
}

/** Position the engine was last given, so screens can call setWindow on every render for free. */
let windowKey: string | null = null;
let windowRect: Rect | null = null;
const rectKey = (r: Rect | null | undefined) => (r ? [r.x, r.y, r.w, r.h].join() : 'full');

export function setWindow(rect: Rect | null): void {
  const key = rectKey(rect);
  if (key === windowKey) return;
  windowKey = key;
  windowRect = rect;
  if (engine) engine.setRect(rect);
  player.set({ windowed: !!rect });
}

export const SPEEDS = [1, 1.25, 1.5, 2, 4, 10];

/** Sets the playback speed (movies and episodes); returns the speed the engine actually uses. */
export function setSpeed(rate: number): number {
  const st = player.get();
  if (!engine || !st.target || st.target.kind === 'live') return 1;
  const applied = engine.setSpeed(rate);
  player.set({ speed: applied });
  return applied;
}

export function togglePause(): void {
  if (!engine) return;
  lastProgressAt = Date.now();
  if (reloadFrom !== null) load(reloadFrom || undefined);
  else if (player.get().status === 'paused') engine.play();
  else engine.pause();
}

// ---- Scrubbing: Left/Right move a target, one seek when you stop ------------------------------
// Each seek on an IPTV stream reconnects and buffers (2-3 s), so seeking on every press made going
// to the middle of a movie take minutes. Presses now move a marker, faster the longer you hold, and
// the player seeks once.

let scrubTimer: ReturnType<typeof setTimeout> | undefined;
let lastScrubKeyAt = 0;
let scrubRun = 0;

const SCRUB_STEPS = [10, 10, 10, 30, 30, 30, 60, 60, 60, 60, 120, 120, 120, 120, 300];

function scrubbable(): boolean {
  const st = player.get();
  return !!engine && !!st.target && st.target.kind !== 'live' && videoDuration() > 0;
}

/** Moves the scrub target one step back (-1) or forward (1); steps grow while the key is held. */
export function scrubStep(dir: 1 | -1): void {
  if (!scrubbable()) return;
  const now = Date.now();
  scrubRun = now - lastScrubKeyAt < 700 ? scrubRun + 1 : 0;
  lastScrubKeyAt = now;
  const step = SCRUB_STEPS[Math.min(scrubRun, SCRUB_STEPS.length - 1)];
  const st = player.get();
  const from = st.scrub !== null ? st.scrub : videoTime();
  scrubSet(from + dir * step);
}

/** Jumps the scrub target to a fraction of the duration (number keys: 0 = start, 5 = half). */
export function scrubToFraction(f: number): void {
  if (!scrubbable()) return;
  scrubSet(videoDuration() * f);
}

function scrubSet(t: number): void {
  const { target } = player.get();
  let max = videoDuration() - 3;
  // A programme still on: up to what has been broadcast.
  if (target && target.kind === 'catchup') max = Math.min(max, (Date.now() - target.programme.start) / 1000 - 60);
  player.set({ scrub: Math.max(0, Math.min(max, t)) });
  clearTimeout(scrubTimer);
  scrubTimer = setTimeout(commitScrub, 1000);
}

/** Seeks to the scrub target now (OK, or one second after the last press). */
export function commitScrub(): boolean {
  clearTimeout(scrubTimer);
  const t = player.get().scrub;
  if (t === null) return false;
  player.set({ scrub: null });
  seekTo(t);
  return true;
}

export function cancelScrub(): boolean {
  clearTimeout(scrubTimer);
  if (player.get().scrub === null) return false;
  player.set({ scrub: null });
  return true;
}

export function seekBy(seconds: number): void {
  if (!engine || !player.get().target || player.get().target!.kind === 'live') return;
  seekTo(Math.max(0, Math.min(videoDuration() - 2, videoTime() + seconds)));
}

export function seekTo(seconds: number): void {
  if (!engine) return;
  // From here on the user's choice counts, not where the video was started.
  loadStart = 0;
  lastProgressAt = seekedAt = Date.now();
  const { target, status } = player.get();
  // Going back in an episode that has ended: the next one no longer starts by itself.
  clearInterval(nextTimer);
  nextTimer = undefined;
  if (player.get().nextIn !== null) player.set({ nextIn: null });
  if (reloadFrom !== null) {
    // Closed in the background and paused: Play opens it from there.
    reloadFrom = seconds;
    player.set({ time: seconds });
    return;
  }
  if ((target && target.kind === 'catchup') || status === 'ended') {
    load(seconds);
    return;
  }
  engine.seek(seconds);
  player.set({ time: seconds });
}

export function retry(): void {
  player.set({ reconnecting: 0, error: '' });
  load(position());
}

export function nextEpisode(dir = 1): boolean {
  const { target } = player.get();
  const next = followingEpisode(dir);
  if (!next || !target || target.kind !== 'episode') return false;
  play({ kind: 'episode', series: target.series, episode: next, episodes: target.episodes });
  return true;
}

/**
 * Channel up/down within the list the channel was opened from. The name shows at once; only the
 * channel you stop on is opened. Channels locked by the PIN are skipped.
 */
export function zap(dir: number): Channel | null {
  const st = player.get();
  if (!st.target || st.target.kind !== 'live') return null;
  const list = st.target.list;
  if (!list.length) return null;
  const i = list.findIndex((c) => c.key === (st.target as { channel: Channel }).channel.key);
  const step = dir < 0 ? -1 : 1;
  let at = i < 0 && step < 0 ? 0 : i;
  let next: Channel | null = null;
  for (let n = 0; n < list.length && !next; n++) {
    at = (at + step + list.length) % list.length;
    if (!isItemLocked(list[at])) next = list[at];
  }
  if (!next) return null;
  clearPending();
  const target: PlaybackTarget = { kind: 'live', channel: next, list };
  zapTarget = target;
  player.set({
    target, status: 'loading', time: 0, duration: 0, subtitle: '', error: '', audio: [], text: [],
    audioIndex: -1, textIndex: -1, reconnecting: 0, bufferPercent: null, serverNote: null,
  });
  zapTimer = setTimeout(openZapped, ZAP_DELAY);
  return next;
}

function openZapped() {
  const target = zapTarget;
  // Back may have moved the picture to the preview window meanwhile.
  if (target) play(target, { windowed: windowRect, zapped: true });
}

/** Back to the channel watched before this one; pressed again, it returns. Null when there is none. */
export function recallChannel(): Channel | null {
  const { target } = player.get();
  if (!target || target.kind !== 'live') return null;
  for (const h of user.get().data.history) {
    if (h.kind !== 'live' || h.key === target.channel.key) continue;
    const ch = itemByKey(h.key);
    if (!ch || ch.kind !== 'live' || isItemLocked(ch)) continue;
    // Up and down then go through its own category, when it isn't in the list being watched.
    let list = target.list;
    if (!list.some((c) => c.key === ch.key)) {
      const view = viewOfItem(ch);
      list = view ? (itemsInView(view) as Channel[]) : [ch];
    }
    play({ kind: 'live', channel: ch, list }, { windowed: null });
    return ch;
  }
  return null;
}

export function selectAudio(index: number): void {
  if (!engine) return;
  pickedAudio = true;
  wantAudio = index;
  engine.selectAudio(index);
  player.set({ audioIndex: index });
}

export function selectText(index: number): void {
  if (!engine) return;
  pickedText = true;
  wantText = index;
  engine.selectText(index);
  player.set({ textIndex: index });
}

/** Settings changed while watching: use them now. Some need the video to be opened again. */
export function applySettings(before: ProfileSettings): void {
  const now = user.get().data.settings;
  const { target } = player.get();
  if (!target || !engine) return;
  const changed = (...keys: Array<keyof ProfileSettings>) => keys.some((k) => before[k] !== now[k]);
  if (changed('audioLanguage')) pickedAudio = false;
  if (changed('subtitlesAuto', 'subtitleLanguage')) {
    pickedText = false;
    if (now.subtitlesAuto) engine.selectText(-1); // so the language is looked up again
  }
  if (changed('buffer')) biggerBuffer.clear();
  if (changed('buffer', 'playerEngine', 'videoSurface') || (changed('liveFormat') && (target.kind === 'live' || target.kind === 'catchup'))) {
    const from = position();
    getEngine().setRect(null);
    triedAltFormat = false;
    currentUrl = urlFor(target);
    // The other engine numbers its tracks its own way.
    if (changed('playerEngine')) pickedAudio = pickedText = false;
    player.set({ reconnecting: 0, error: '', subtitle: '' });
    load(from);
  } else if (changed('audioLanguage', 'subtitlesAuto', 'subtitleLanguage')) events.tracks();
}

export function setAspect(mode: Aspect): void {
  player.set({ aspect: mode });
  if (engine) engine.setAspect(mode);
}

// Pause/resume with the app (Home button, input switch).
document.addEventListener('visibilitychange', () => {
  if (!engine || !player.get().target) return;
  if (document.hidden) {
    commitScrub(); // a jump still waiting must not open the stream later, in the background
    saveProgress();
    // Neither a reconnect nor a channel change may start the stream in the background.
    clearTimeout(reconnectTimer);
    clearTimeout(zapTimer);
    const { status } = player.get();
    if (player.get().target!.kind === 'live') engine.stop();
    else if (status === 'ended' || (status === 'error' && engine.closeInBackground)) return;
    else if (!engine.closeInBackground && ['playing', 'paused', 'error'].indexOf(status) >= 0) engine.pause();
    else {
      // Still loading: pausing does nothing yet, and it would start playing in the background.
      reloadFrom = position() || 0;
      reloadOnPlay = status === 'paused';
      engine.stop();
      if (reloadOnPlay) player.set({ status: 'paused' });
    }
  } else if (reloadFrom !== null) {
    if (!reloadOnPlay) load(reloadFrom || undefined);
  } else if (player.get().target!.kind === 'live') {
    if (zapTarget) openZapped();
    else load();
  }
});
