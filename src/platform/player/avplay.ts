// Samsung AVPlay engine: hardware decoding of HLS, MPEG-TS, MP4, MKV and DASH on the TV.
// Docs: https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html

import { languageName } from '@/core/languages';
import type { LoadOptions, PlayerEngine, PlayerEvents, Rect, StreamInfo, Track } from './types';

declare const webapis: any;

export function avplayAvailable(): boolean {
  return typeof webapis !== 'undefined' && !!webapis.avplay;
}

/**
 * Track details from AVPlay's `extra_info`. Depending on the firmware it is a JSON string or an
 * object, and the language key is `language`, `track_lang` or something close.
 */
function parseExtra(extra: unknown): { language: string; label: string } {
  let j: Record<string, unknown> = {};
  if (extra && typeof extra === 'object') j = extra as Record<string, unknown>;
  else if (typeof extra === 'string') {
    try {
      j = JSON.parse(extra);
    } catch {
      const m = /lang\w*"?\s*[:=]\s*"?([A-Za-z]{2,3}(?:[-_][A-Za-z]{2})?)/i.exec(extra);
      if (m) j = { language: m[1] };
    }
  }
  let lang = String(j.language || j.track_lang || j.lang || '').trim();
  if (!lang) for (const k in j) if (/lang/i.test(k) && j[k]) lang = String(j[k]).trim();
  return { language: lang, label: String(j.label || j.title || '').trim() };
}

export class AvPlayEngine implements PlayerEngine {
  /**
   * Keep the AVPlay <object> at 1x1 px. The video's position comes from setDisplayRect, not from
   * the element; at full size some TVs draw a small placeholder mark at its center, which showed as
   * a white dot in the middle of the video. Settings > Player can turn this off (if a firmware
   * needs the element at the video's size).
   */
  static minimalSurface = true;
  readonly name = 'AVPlay';
  readonly closeInBackground = true;
  private av = webapis.avplay;
  private obj: HTMLObjectElement;
  /** Counts loads: a delayed resume retry must not seek a stream that replaced this one. */
  private loads = 0;
  private rect: Rect | null = null;
  private audio = -1;
  private text = -1;
  private lastTime = 0;
  /** Changes when a delayed close (see stop) no longer applies. */
  private closeId = 0;
  private subTimer: ReturnType<typeof setTimeout> | undefined;
  private aspect: 'fit' | 'fill' | 'stretch' = 'fit';

  constructor(private ev: PlayerEvents) {
    let obj = document.getElementById('av-player') as HTMLObjectElement | null;
    if (!obj) {
      obj = document.createElement('object');
      obj.id = 'av-player';
      obj.setAttribute('type', 'application/avplayer');
      document.body.insertBefore(obj, document.body.firstChild);
    }
    this.obj = obj;
    // Never focusable, no outline: a focused <object> can get a focus mark drawn over the video.
    obj.setAttribute('tabindex', '-1');
    obj.style.outline = 'none';
    obj.style.display = 'block';
    // The HTML5 engine's <video> stays in the page: hide it so it can't show anything on top.
    const html5 = document.getElementById('html5-player');
    if (html5) html5.style.display = 'none';
    this.applyRect();
  }

  load(url: string, opts: LoadOptions): Promise<void> {
    const loadId = ++this.loads;
    this.close();
    this.ev.status('loading');
    this.audio = -1;
    this.text = -1;
    // Callbacks of a stream that was closed can still arrive: they must not touch the next one.
    const current = () => loadId === this.loads;
    return new Promise((resolve, reject) => {
      try {
        this.av.open(url);
        this.av.setListener({
          onbufferingstart: () => current() && this.ev.status('buffering'),
          onbufferingprogress: (p: number) => current() && this.ev.buffering && this.ev.buffering(Number(p)),
          onbufferingcomplete: () => current() && this.ev.status(this.state() === 'PAUSED' ? 'paused' : 'playing'),
          oncurrentplaytime: (ms: number) => {
            if (!current()) return;
            this.lastTime = ms / 1000;
            this.ev.time(this.lastTime);
          },
          onstreamcompleted: () => current() && this.ev.status('ended'),
          onerror: (e: string) => current() && this.ev.error(String(e)),
          // The TV starts a file's own subtitle track by itself: only show the one that was chosen.
          onsubtitlechange: (duration: number, text: string) => current() && this.text >= 0 && this.showSubtitle(text || '', Number(duration)),
          onevent: () => undefined,
        });
        // Before playing, and after a stall ("resume"). More = fewer stalls on shaky streams, slower
        // start. AVPlay refuses less than 4 s. Movies on Auto keep Samsung's own default.
        if (opts.live || opts.bufferSeconds) {
          const play = Math.max(4, opts.bufferSeconds || 0);
          // Live streams arrive no faster than they play: asking for more would only freeze longer.
          this.setBuffer('PLAYER_BUFFER_FOR_PLAY', play);
          this.setBuffer('PLAYER_BUFFER_FOR_RESUME', opts.live ? Math.max(5, play) : Math.min(30, play * 2));
        }
        this.applyRect();
        this.av.prepareAsync(
          () => {
            if (!current()) return resolve();
            this.av.play();
            this.silenceSubtitles(true);
            this.ev.status('playing');
            this.ev.tracks();
            resolve();
            // Resume: seek once playing. A seekTo before play() is ignored by some firmware (the
            // movie restarted at 0:00); check that it landed and try again once.
            if (opts.startAt && opts.startAt > 5 && !opts.live) {
              const target = Math.floor(opts.startAt * 1000);
              const landed = () => this.time() * 1000 >= target - 15000;
              const seek = (retry: boolean) => {
                if (loadId !== this.loads) return;
                try {
                  this.av.seekTo(
                    target,
                    () => (this.lastTime = target / 1000),
                    () => retry && setTimeout(() => seek(false), 1500),
                  );
                } catch {
                  if (retry) setTimeout(() => seek(false), 1500);
                }
              };
              seek(true);
              setTimeout(() => {
                if (loadId === this.loads && !landed()) seek(false);
              }, 4000);
            }
          },
          (err: unknown) => {
            if (!current()) return resolve();
            const msg = typeof err === 'string' ? err : 'PLAYER_ERROR';
            this.ev.error(msg);
            reject(new Error(msg));
          },
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.ev.error(msg);
        reject(new Error(msg));
      }
    });
  }

  private setBuffer(option: string, seconds: number) {
    try {
      this.av.setBufferingParam(option, 'PLAYER_BUFFER_SIZE_IN_SECOND', seconds);
    } catch {
      /* older firmware */
    }
  }

  private silenceSubtitles(off: boolean) {
    try {
      this.av.setSilentSubtitle(off);
    } catch {
      /* older firmware, or no subtitles */
    }
  }

  /** Shows a line for its duration (ms). Not every TV sends an empty line when it ends. */
  private showSubtitle(text: string, duration: number) {
    clearTimeout(this.subTimer);
    this.ev.subtitle(text);
    // Missing or meaningless durations: the line stays until the next one, as before.
    if (!text || !(duration >= 100)) return;
    const clear = () => {
      // Paused in the middle of a line: keep it.
      if (this.state() === 'PAUSED') this.subTimer = setTimeout(clear, 500);
      else this.ev.subtitle('');
    };
    this.subTimer = setTimeout(clear, duration);
  }

  private state(): string {
    try {
      return this.av.getState();
    } catch {
      return 'NONE';
    }
  }

  play() {
    const st = this.state();
    if (st === 'PAUSED' || st === 'READY') {
      this.av.play();
      this.ev.status('playing');
    }
  }

  pause() {
    if (this.state() === 'PLAYING') {
      this.av.pause();
      this.ev.status('paused');
    }
  }

  /**
   * Closing a stream can block the whole page for seconds while the TV lets go of the connection.
   * Let the previous screen appear first: two timers, so it is drawn even when it is slow to build.
   */
  stop() {
    this.loads++;
    clearTimeout(this.subTimer);
    if (document.hidden) this.close();
    else {
      const id = ++this.closeId;
      const ifStillWanted = (fn: () => void) => () => id === this.closeId && fn();
      setTimeout(ifStillWanted(() => setTimeout(ifStillWanted(() => this.close()), 100)), 50);
    }
    this.ev.status('idle');
  }

  private close() {
    this.closeId++;
    clearTimeout(this.subTimer);
    try {
      const st = this.state();
      if (st !== 'NONE' && st !== 'IDLE') this.av.stop();
      if (st !== 'NONE') this.av.close();
    } catch {
      /* ignore */
    }
  }

  seek(seconds: number) {
    const ms = Math.max(0, Math.floor(seconds * 1000));
    this.showSubtitle('', 0);
    try {
      this.av.seekTo(ms, () => undefined, () => undefined);
      this.lastTime = ms / 1000;
    } catch {
      /* not seekable */
    }
  }

  time() {
    try {
      return this.av.getCurrentTime() / 1000;
    } catch {
      return this.lastTime;
    }
  }

  duration() {
    try {
      const d = this.av.getDuration() / 1000;
      return isFinite(d) && d > 0 ? d : 0;
    } catch {
      return 0;
    }
  }

  setRect(rect: Rect | null) {
    this.rect = rect;
    this.applyRect();
  }

  private applyRect() {
    const r = this.rect || { x: 0, y: 0, w: 1920, h: 1080 };
    const s = this.obj.style;
    const tiny = AvPlayEngine.minimalSurface;
    s.position = 'fixed';
    s.left = (tiny ? 0 : r.x) + 'px';
    s.top = (tiny ? 0 : r.y) + 'px';
    s.width = (tiny ? 1 : r.w) + 'px';
    s.height = (tiny ? 1 : r.h) + 'px';
    s.zIndex = '0';
    try {
      // AVPlay uses a 1920x1080 coordinate space regardless of the UI resolution.
      const scale = 1920 / window.innerWidth;
      this.av.setDisplayRect(Math.round(r.x * scale), Math.round(r.y * scale), Math.round(r.w * scale), Math.round(r.h * scale));
      this.av.setDisplayMethod(
        this.aspect === 'stretch' ? 'PLAYER_DISPLAY_MODE_FULL_SCREEN' : this.aspect === 'fill' ? 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO' : 'PLAYER_DISPLAY_MODE_LETTER_BOX',
      );
    } catch {
      /* not open yet */
    }
  }

  setAspect(mode: 'fit' | 'fill' | 'stretch') {
    this.aspect = mode;
    this.applyRect();
  }

  private tracksOf(type: 'AUDIO' | 'TEXT'): Track[] {
    try {
      const all: Array<{ index: number; type: string; extra_info: unknown }> = this.av.getTotalTrackInfo();
      const list = all
        .filter((t) => t.type === type)
        .map((t, i) => {
          const x = parseExtra(t.extra_info);
          const name = languageName(x.language);
          const label = x.label && name && x.label.toLowerCase() !== x.language.toLowerCase() ? name + ' · ' + x.label : x.label || name;
          return { index: t.index, language: x.language, label: label || (type === 'AUDIO' ? 'Audio ' : 'Subtitle ') + (i + 1) };
        });
      // Two tracks in the same language: "French", "French 2".
      const seen: Record<string, number> = {};
      for (const t of list) {
        seen[t.label] = (seen[t.label] || 0) + 1;
        if (seen[t.label] > 1) t.label += ' ' + seen[t.label];
      }
      return list;
    } catch {
      return [];
    }
  }

  audioTracks() {
    return this.tracksOf('AUDIO');
  }

  textTracks() {
    return this.tracksOf('TEXT');
  }

  selectAudio(index: number) {
    try {
      this.av.setSelectTrack('AUDIO', index);
      this.audio = index;
    } catch {
      /* ignore */
    }
  }

  selectText(index: number) {
    try {
      if (index < 0) {
        this.av.setSilentSubtitle(true);
        this.ev.subtitle('');
      } else {
        this.av.setSelectTrack('TEXT', index);
        this.av.setSilentSubtitle(false);
      }
      this.text = index;
    } catch {
      /* ignore */
    }
  }

  currentAudio() {
    if (this.audio >= 0) return this.audio;
    try {
      const cur = this.av.getCurrentStreamInfo().filter((t: { type: string }) => t.type === 'AUDIO')[0];
      return cur ? cur.index : -1;
    } catch {
      return -1;
    }
  }

  currentText() {
    return this.text;
  }

  info(): StreamInfo {
    const out: StreamInfo = {};
    const n = (v: unknown) => (Number(v) > 0 ? Number(v) : undefined);
    try {
      for (const s of this.av.getCurrentStreamInfo() as Array<{ type: string; extra_info: unknown }>) {
        const raw = typeof s.extra_info === 'string' ? JSON.parse(s.extra_info) : s.extra_info || {};
        // Key names change case from one firmware to another.
        const x: Record<string, unknown> = {};
        for (const k in raw) x[k.toLowerCase()] = raw[k];
        const codec = String(x.fourcc || x.codec || '').trim() || undefined;
        if (s.type === 'VIDEO') {
          out.video = codec;
          out.width = n(x.width);
          out.height = n(x.height);
          out.bitrate = n(x.bit_rate || x.bitrate);
        } else if (s.type === 'AUDIO') out.audio = codec;
      }
    } catch {
      /* not known (yet) */
    }
    try {
      out.bandwidth = n(this.av.getStreamingProperty('CURRENT_BANDWIDTH'));
    } catch {
      /* not for this kind of stream */
    }
    return out;
  }

  /**
   * AVPlay's setSpeed takes whole numbers only (trick play: typically 1, 2, 4, 8, 16 depending on
   * the stream). Fractional rates fall back to 1; others to the nearest rate the stream accepts.
   */
  setSpeed(rate: number): number {
    const tryRate = (r: number) => {
      try {
        this.av.setSpeed(r);
        return true;
      } catch {
        return false;
      }
    };
    if (rate !== Math.floor(rate)) {
      tryRate(1);
      return 1;
    }
    const candidates = [rate].concat([2, 4, 8, 16].filter((r) => r !== rate).sort((a, b) => Math.abs(a - rate) - Math.abs(b - rate)));
    for (const r of candidates) if (tryRate(r)) return r;
    tryRate(1);
    return 1;
  }

  destroy() {
    this.loads++;
    this.close();
    this.obj.style.display = 'none';
  }
}
