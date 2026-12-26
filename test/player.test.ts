// Playback rules, with a fake engine and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const doc = { hidden: false, onVisibility: () => {}, addEventListener: (_: string, fn: () => void) => (doc.onVisibility = fn) };
  (globalThis as any).document = doc;
  const engine = { events: null as any, loads: [] as string[], stops: 0, pos: 0 };
  return { doc, engine, locked: new Set<string>(), history: [] as string[], resume: [] as unknown[] };
});

vi.mock('@/platform/player/avplay', () => ({ avplayAvailable: () => false, AvPlayEngine: class {} }));
vi.mock('@/platform/player/exoplayer', () => ({ exoAvailable: () => false, ExoEngine: class {} }));
vi.mock('@/platform/player/html5', () => ({
  Html5Engine: class {
    name = 'fake';
    constructor(ev: unknown) { h.engine.events = ev; }
    load(url: string) { h.engine.loads.push(url); h.engine.events.status('loading'); return Promise.resolve(); }
    stop() { h.engine.stops++; h.engine.events.status('idle'); }
    setRect() {} play() {} pause() {} seek() {} destroy() {}
    time() { return h.engine.pos; }
    duration() { return 100; }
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

import { play, player, stop, zap } from '@/state/player';

const list = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, sourceId: 's' })) as any[];
const live = (i: number) => play({ kind: 'live', channel: list[i], list });
const shown = () => (player.get().target as any)?.channel.key;

beforeEach(() => {
  vi.useFakeTimers();
  h.locked.clear();
  h.doc.hidden = false;
  live(0);
  h.engine.events.status('playing');
  h.engine.loads.length = h.history.length = h.resume.length = h.engine.stops = 0;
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
