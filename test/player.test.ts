// Playback rules, with a fake engine and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const doc = { hidden: false, onVisibility: () => {}, addEventListener: (_: string, fn: () => void) => (doc.onVisibility = fn) };
  (globalThis as any).document = doc;
  const engine = { events: null as any, loads: [] as string[], starts: [] as number[], speeds: [] as number[], stops: 0, pos: 0, dur: 100 };
  return { doc, engine, locked: new Set<string>(), history: [] as string[], resume: [] as unknown[] };
});

vi.mock('@/platform/player/avplay', () => ({ avplayAvailable: () => false, AvPlayEngine: class {} }));
vi.mock('@/platform/player/exoplayer', () => ({ exoAvailable: () => false, ExoEngine: class {} }));
vi.mock('@/platform/player/html5', () => ({
  Html5Engine: class {
    name = 'fake';
    constructor(ev: unknown) { h.engine.events = ev; }
    load(url: string, o: { startAt?: number }) { h.engine.loads.push(url); h.engine.starts.push(o.startAt || 0); h.engine.events.status('loading'); return Promise.resolve(); }
    stop() { h.engine.stops++; h.engine.events.status('idle'); }
    setRect() {} play() {} pause() {} seek() {} destroy() {}
    time() { return h.engine.pos; }
    duration() { return h.engine.dur; }
    setSpeed(r: number) { h.engine.speeds.push(r); return r; } setAspect() {}
  },
}));
vi.mock('@/platform/tv', () => ({ setScreenSaver: () => {} }));
vi.mock('@/state/library', () => ({
  streamUrl: (i: { key: string }) => i.key, episodeUrl: (_s: unknown, e: { key: string }) => e.key, playableUrl: (u: string) => u,
  sourceServers: () => [], switchServer: () => null, isItemLocked: (i: { key: string }) => h.locked.has(i.key),
}));
vi.mock('@/state/user', () => ({
  BUFFER_SECONDS: {}, recordHistory: (e: { key: string }) => h.history.push(e.key), saveResume: (...a: unknown[]) => h.resume.push(a),
  user: { get: () => ({ data: { settings: { playerEngine: 'html5', liveFormat: 'ts', autoplayNext: true } } }) },
}));

import { play, player, retry, seekTo, setAspect, setSpeed, stop, zap } from '@/state/player';

const list = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, sourceId: 's' })) as any[];
const live = (i: number) => play({ kind: 'live', channel: list[i], list });
const shown = () => (player.get().target as any)?.channel.key;

beforeEach(() => {
  vi.useFakeTimers();
  h.locked.clear();
  h.doc.hidden = false;
  live(0);
  h.engine.events.status('playing');
  h.engine.loads.length = h.history.length = h.resume.length = h.engine.starts.length = h.engine.speeds.length = h.engine.stops = 0;
  h.engine.dur = 100;
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe('zapping', () => {
  it('shows every channel at once and opens only the last one', () => {
    for (const want of ['b', 'c', 'd']) {
      zap(1);
      expect(shown()).toBe(want);
      vi.advanceTimersByTime(100);
    }
    expect(h.engine.loads).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(h.engine.loads).toEqual(['d']);
    expect(h.history).toEqual([]);
    vi.advanceTimersByTime(5000);
    expect(h.history).toEqual(['d']);
  });

  it('ignores events of the channel being left', () => {
    zap(1);
    h.engine.events.error('late');
    h.engine.events.status('playing');
    h.engine.events.subtitle('old');
    expect(player.get()).toMatchObject({ status: 'loading', subtitle: '', error: '' });
  });

  it('skips locked channels, both ways', () => {
    h.locked.add('b').add('e');
    zap(1);
    expect(shown()).toBe('c');
    zap(-1);
    zap(-1);
    expect(shown()).toBe('d');
    list.forEach((c) => h.locked.add(c.key));
    expect(zap(1)).toBeNull();
  });

  it('opens nothing after leaving', () => {
    zap(1);
    stop();
    vi.advanceTimersByTime(10000);
    expect(h.engine.loads).toEqual([]);
    expect(h.history).toEqual([]);
  });
});

describe('streams that fail', () => {
  it('retries a channel that never answers, then shows an error and closes it', () => {
    live(1);
    vi.advanceTimersByTime(25000);
    expect(h.engine.loads.length).toBeGreaterThan(1);
    vi.advanceTimersByTime(300000);
    expect(player.get().status).toBe('error');
    expect(h.engine.stops).toBeGreaterThan(0);
    const n = h.engine.loads.length;
    vi.advanceTimersByTime(60000);
    expect(h.engine.loads.length).toBe(n);
  });

  it('does not reconnect or zap in the background, and resumes when back', () => {
    h.engine.events.error('x');
    h.doc.hidden = true;
    h.doc.onVisibility();
    vi.advanceTimersByTime(60000);
    expect(h.engine.loads).toEqual([]);
    h.doc.hidden = false;
    h.doc.onVisibility();
    expect(h.engine.loads).toEqual(['a']);
    zap(1);
    h.doc.hidden = true;
    h.doc.onVisibility();
    vi.advanceTimersByTime(60000);
    expect(h.engine.loads).toEqual(['a']);
    h.doc.hidden = false;
    h.doc.onVisibility();
    expect(h.engine.loads).toEqual(['a', 'b']);
  });
});

describe('the end of a title', () => {
  const eps = [{ key: 'e1' }, { key: 'e2' }] as any[];
  const end = () => {
    h.engine.events.time(97);
    h.engine.events.time(98);
    h.engine.pos = 98;
    h.engine.events.status('ended');
  };
  it('closes after a movie, saving it as finished once', () => {
    play({ kind: 'movie', movie: { key: 'm', sourceId: 's' } as any });
    end();
    expect(player.get().target).toBeNull();
    expect(h.resume).toEqual([['m', 98, 100]]);
  });
  it('plays the next episode, and closes after the last', () => {
    play({ kind: 'episode', series: { key: 's', sourceId: 's' } as any, episode: eps[0], episodes: eps });
    end();
    expect((player.get().target as any).episode.key).toBe('e2');
    end();
    expect(player.get().target).toBeNull();
  });
});

describe('loading a movie again', () => {
  const movie = { kind: 'movie', movie: { key: 'm', sourceId: 's' } } as any;
  const at = (t: number) => {
    h.engine.pos = t;
    h.engine.events.time(t - 1);
    h.engine.events.time(t);
  };
  beforeEach(() => {
    h.engine.dur = 6000;
  });

  it('keeps the resume point when loading fails, even if the jump had not happened', () => {
    play(movie, { startAt: 1800 });
    h.engine.events.error('x');
    retry();
    h.engine.events.status('playing');
    at(3);
    h.engine.events.error('x');
    retry();
    expect(h.engine.starts).toEqual([1800, 1800, 1800]);
  });

  it('follows the user when they go back to the start', () => {
    play(movie, { startAt: 1800 });
    h.engine.events.status('playing');
    at(1801);
    seekTo(0);
    at(12);
    h.engine.events.error('x');
    retry();
    expect(h.engine.starts).toEqual([1800, 12]);
  });

  it('reconnects when the stream ends far from the end, and gives in after three tries', () => {
    play(movie);
    h.engine.events.status('playing');
    at(2400);
    for (let i = 0; i < 3; i++) {
      h.engine.events.status('ended');
      vi.advanceTimersByTime(3000);
      h.engine.events.status('playing');
      at(2401);
    }
    expect(h.engine.starts).toEqual([0, 2400, 2401, 2401]);
    h.engine.events.status('ended');
    expect(player.get().target).toBeNull();
  });

  it('reloads a movie that stalls, but not one that was paused for long', () => {
    play(movie);
    h.engine.events.status('playing');
    at(600);
    h.engine.events.status('paused');
    vi.advanceTimersByTime(600000);
    h.engine.events.status('buffering');
    vi.advanceTimersByTime(30000);
    expect(h.engine.starts).toEqual([0]);
    vi.advanceTimersByTime(25000);
    expect(h.engine.starts).toEqual([0, 600]);
  });

  it('applies the chosen speed again', () => {
    play(movie);
    h.engine.events.status('playing');
    setSpeed(2);
    h.engine.events.error('x');
    retry();
    h.engine.events.status('playing');
    expect(h.engine.speeds).toEqual([2, 2]);
    play(movie);
    h.engine.events.status('playing');
    expect(h.engine.speeds).toEqual([2, 2]);
    expect(player.get().speed).toBe(1);
  });

  it('does not start in the background, and loads from the same place on return', () => {
    play(movie, { startAt: 1800 });
    h.doc.hidden = true;
    h.doc.onVisibility();
    expect(h.engine.stops).toBe(1);
    vi.advanceTimersByTime(600000);
    h.doc.hidden = false;
    h.doc.onVisibility();
    expect(h.engine.starts).toEqual([1800, 1800]);
  });

  it('remembers the picture size', () => {
    setAspect('fill');
    stop();
    play(movie);
    expect(player.get().aspect).toBe('fill');
    setAspect('fit');
  });
});
