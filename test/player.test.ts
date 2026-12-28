// Playback rules, with a fake engine and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const doc = { hidden: false, onVisibility: () => {}, addEventListener: (_: string, fn: () => void) => (doc.onVisibility = fn) };
  (globalThis as any).document = doc;
  const engine = { events: null as any, loads: [] as string[], starts: [] as number[], buffers: [] as number[], text: -1, tracks: [] as any[], speeds: [] as number[], stops: 0, pos: 0, dur: 100 };
  const settings: any = { playerEngine: 'html5', liveFormat: 'ts', autoplayNext: true, buffer: 'auto' };
  return { settings, doc, engine, locked: new Set<string>(), history: [] as string[], watched: [] as any[], closeInBackground: false, resume: [] as unknown[] };
});

vi.mock('@/platform/player/avplay', () => ({ avplayAvailable: () => false, AvPlayEngine: class {} }));
vi.mock('@/platform/player/exoplayer', () => ({ exoAvailable: () => false, ExoEngine: class {} }));
vi.mock('@/platform/player/html5', () => ({
  Html5Engine: class {
    name = 'fake';
    get closeInBackground() { return h.closeInBackground; }
    constructor(ev: unknown) { h.engine.events = ev; }
    audioTracks() { return []; } textTracks() { return h.engine.tracks; } currentAudio() { return -1; } currentText() { return h.engine.text; } selectText(i: number) { h.engine.text = i; }
    load(url: string, o: { startAt?: number; bufferSeconds: number }) { h.engine.buffers.push(o.bufferSeconds); h.engine.text = -1; h.engine.loads.push(url); h.engine.starts.push(o.startAt || 0); h.engine.events.status('loading'); return Promise.resolve(); }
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
  catchupUrl: (c: { key: string }, start: number, end: number) => `${c.key}/timeshift/${start / 1000}-${end / 1000}`,
  itemByKey: (k: string) => ({ key: k, kind: 'live', sourceId: 's' }), viewOfItem: () => undefined, itemsInView: () => [],
  sourceServers: () => [], switchServer: () => null, isItemLocked: (i: { key: string }) => h.locked.has(i.key),
}));
vi.mock('@/state/user', () => ({
  BUFFER_SECONDS: { auto: 0, max: 20 }, recordHistory: (e: { key: string }) => h.history.push(e.key), saveResume: (...a: unknown[]) => h.resume.push(a),
  user: { get: () => ({ data: { settings: h.settings, history: h.watched } }) },
}));

import { applySettings, cancelNext, play, playbackInfo, player, recallChannel, retry, scrubStep, selectText, seekBy, seekTo, setAspect, setSpeed, stop, togglePause, zap } from '@/state/player';

const list = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, sourceId: 's' })) as any[];
const live = (i: number) => play({ kind: 'live', channel: list[i], list });
const shown = () => (player.get().target as any)?.channel.key;

beforeEach(() => {
  vi.useFakeTimers();
  h.locked.clear();
  h.doc.hidden = false;
  live(0);
  h.engine.events.status('playing');
  h.engine.loads.length = h.history.length = h.resume.length = h.engine.starts.length = h.engine.speeds.length = h.engine.stops = h.engine.buffers.length = h.engine.tracks.length = 0;
  Object.assign(h.settings, { buffer: 'auto', subtitlesAuto: false });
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

const movie = () => {
  h.engine.dur = 6000;
  play({ kind: 'movie', movie: { key: 'm', sourceId: 's' } as any });
  h.engine.events.status('playing');
  h.engine.events.time(1000);
  h.engine.events.time(1001);
  h.engine.loads.length = h.engine.starts.length = h.engine.buffers.length = 0;
};

describe('buffering', () => {
  const freeze = (ms: number) => {
    h.engine.events.status('buffering');
    vi.advanceTimersByTime(ms);
    h.engine.events.status('playing');
  };
  const channel = (key: string) => {
    play({ kind: 'live', channel: { key, sourceId: 's' } as any, list });
    h.engine.buffers.length = 0;
    h.engine.events.status('playing');
    h.engine.events.time(1);
    h.engine.events.time(2);
  };

  it('shows the percentage only while loading', () => {
    h.engine.events.status('buffering');
    expect(player.get().bufferPercent).toBe(null);
    h.engine.events.buffering(41.6);
    expect(player.get().bufferPercent).toBe(42);
    h.engine.events.status('playing');
    expect(player.get().bufferPercent).toBe(null);
  });

  it('opens a channel with a bigger buffer after its second freeze, and remembers it', () => {
    channel('f1');
    freeze(2000);
    expect(h.engine.buffers).toEqual([]);
    freeze(2000);
    expect(h.engine.buffers).toEqual([10]);
    play({ kind: 'live', channel: { key: 'f1', sourceId: 's' } as any, list });
    expect(h.engine.buffers).toEqual([10, 10]);
    live(1);
    expect(h.engine.buffers).toEqual([10, 10, 0]);
  });

  it('leaves channels with short or rare freezes alone', () => {
    channel('f2');
    for (let i = 0; i < 4; i++) freeze(500);
    freeze(2000);
    vi.advanceTimersByTime(1000);
    for (let t = 3; t < 400; t++) (h.engine.events.time(t), vi.advanceTimersByTime(1000));
    freeze(2000);
    expect(h.engine.buffers).toEqual([]);
  });

  it('waits while a big buffer is still filling, not when it is stuck', () => {
    h.settings.buffer = 'max';
    movie();
    h.engine.events.status('buffering');
    for (let p = 1; p <= 10; p++) (vi.advanceTimersByTime(20000), h.engine.events.buffering(p));
    expect(h.engine.loads).toEqual([]);
    vi.advanceTimersByTime(75000);
    expect(h.engine.loads).toEqual(['m']);
  });
});

describe('a movie whose picture gets stuck', () => {
  it('is loaded again at the same place after about 12 s', () => {
    movie();
    for (let t = 1002; t < 1040; t++) (h.engine.events.time(t), vi.advanceTimersByTime(1000));
    expect(h.engine.loads).toEqual([]);
    vi.advanceTimersByTime(17000);
    expect(h.engine.loads).toEqual(['m']);
    expect(h.engine.starts).toEqual([1039]);
  });

  it('is left alone while paused', () => {
    movie();
    vi.advanceTimersByTime(31000);
    h.engine.events.time(1002);
    h.engine.events.status('paused');
    vi.advanceTimersByTime(600000);
    expect(h.engine.loads).toEqual([]);
  });
});

describe('subtitles', () => {
  const en = { index: 4, language: 'en', label: 'English' };
  it('are off by default, even when the file starts with some', () => {
    movie();
    h.engine.tracks = [en];
    h.engine.text = 4;
    h.engine.events.tracks();
    expect(h.engine.text).toBe(-1);
    expect(player.get().textIndex).toBe(-1);
  });

  it('chosen by hand come back after a reconnect', () => {
    movie();
    h.engine.tracks = [en];
    h.engine.events.tracks();
    selectText(4);
    retry();
    expect(h.engine.text).toBe(-1);
    h.engine.events.tracks();
    expect(h.engine.text).toBe(4);
  });
});

describe('settings changed while watching', () => {
  const change = (patch: object) => {
    const before = { ...h.settings };
    Object.assign(h.settings, patch);
    applySettings(before);
  };
  it('a new buffer opens the movie again at the same place', () => {
    movie();
    change({ buffer: 'max' });
    expect(h.engine.loads).toEqual(['m']);
    expect(h.engine.starts).toEqual([1001]);
    expect(h.engine.buffers).toEqual([20]);
  });

  it('subtitles turn on and off at once; other settings disturb nothing', () => {
    movie();
    h.engine.tracks = [{ index: 4, language: 'en', label: 'English' }];
    change({ subtitlesAuto: true });
    expect(h.engine.text).toBe(4);
    change({ subtitlesAuto: false });
    expect(h.engine.text).toBe(-1);
    change({ liveFormat: 'm3u8', autoplayNext: false });
    expect(h.engine.loads).toEqual([]);
    Object.assign(h.settings, { liveFormat: 'ts', autoplayNext: true });
  });
});

describe('next episode', () => {
  const eps = [1, 2].map((n) => ({ key: 'e' + n, season: 1, episode: n, title: '' })) as any[];
  const start = () => {
    h.engine.dur = 1000;
    play({ kind: 'episode', series: { key: 'x', sourceId: 's' } as any, episode: eps[0], episodes: eps });
    h.engine.events.status('playing');
    h.engine.events.time(900);
    h.engine.events.time(901);
  };
  const at = (t: number) => ((h.engine.pos = t), h.engine.events.time(t));
  const episode = () => (player.get().target as any)?.episode.key;

  it('is announced for the last 10 seconds, then starts', () => {
    start();
    expect(player.get().nextIn).toBeNull();
    at(991.5);
    expect(player.get().nextIn).toBe(9);
    h.engine.events.status('ended');
    expect(episode()).toBe('e2');
    expect(player.get().nextIn).toBeNull();
  });

  it('can be cancelled: the episode plays to its end and the player closes', () => {
    start();
    at(992);
    expect(cancelNext()).toBe(true);
    at(993);
    expect(player.get().nextIn).toBeNull();
    h.engine.events.status('ended');
    expect(player.get().target).toBeNull();
  });

  it('counts down after an end that came early, but not in the background', () => {
    start();
    at(960);
    h.engine.events.status('ended');
    expect(player.get().nextIn).toBe(10);
    vi.advanceTimersByTime(4000);
    expect(player.get().nextIn).toBe(6);
    h.doc.hidden = true;
    vi.advanceTimersByTime(60000);
    expect(episode()).toBe('e1');
    h.doc.hidden = false;
    vi.advanceTimersByTime(6000);
    expect(episode()).toBe('e2');
  });

  it('does not start a second countdown when the player reports the full length before the end', () => {
    start();
    for (let t = 990; t <= 1000; t++) at(t);
    expect(player.get().nextIn).toBe(1);
    h.engine.events.status('ended');
    expect(episode()).toBe('e2');
  });

  it('is not announced for the rest of an episode longer than the player said', () => {
    start();
    for (const t of [995, 1002, 1010, 1300]) at(t);
    expect(player.get().nextIn).toBeNull();
    expect(episode()).toBe('e1');
  });

  it('stays on the episode when the user goes back during the countdown', () => {
    start();
    at(960);
    h.engine.events.status('ended');
    expect(player.get().nextIn).toBe(10);
    seekTo(800);
    expect(player.get().nextIn).toBeNull();
    // It had ended: opened again from there.
    expect(h.engine.starts[h.engine.starts.length - 1]).toBe(800);
    h.engine.events.status('playing');
    at(801);
    vi.advanceTimersByTime(15000);
    expect(episode()).toBe('e1');
  });

  it('is not announced for the last one', () => {
    start();
    play({ kind: 'episode', series: { key: 'x', sourceId: 's' } as any, episode: eps[1], episodes: eps });
    at(995);
    expect(player.get().nextIn).toBeNull();
  });
});

describe('last channel', () => {
  it('goes back to the one watched before, not to one passed while zapping', () => {
    h.watched = [{ key: 'a', kind: 'live' }, { key: 'm', kind: 'movie' }, { key: 'd', kind: 'live' }];
    expect(recallChannel()?.key).toBe('d');
    live(2); // passed too quickly to be in the history
    expect(recallChannel()?.key).toBe('a');
    h.locked.add('a').add('d');
    expect(recallChannel()).toBeNull();
    h.watched = [];
  });
});

describe('catch-up', () => {
  const programme = { channelEpgId: 'x', start: 0, end: 3600000, title: 'News' };
  beforeEach(() => {
    vi.setSystemTime(86400000);
    play({ kind: 'catchup', channel: list[0], programme });
    h.engine.events.status('playing');
  });

  it('jumps by opening the stream again from there', () => {
    expect(h.engine.loads).toEqual(['a/timeshift/0-3600']);
    h.engine.events.time(5);
    expect(player.get()).toMatchObject({ time: 5, duration: 3600 });
    seekTo(610);
    expect(h.engine.loads[1]).toBe('a/timeshift/600-3600');
    h.engine.events.time(4);
    expect(player.get().time).toBe(604);
  });

  it('carries on with live TV when a programme still on air catches up with it', () => {
    stop();
    const now = 86400000;
    play({ kind: 'catchup', channel: list[0], programme: { channelEpgId: 'x', start: now - 1800000, end: now + 1800000, title: 'Match' } });
    h.engine.events.status('playing');
    h.engine.events.time(5);
    h.engine.events.time(40);
    // Far from live: the connection dropped, it is opened again there.
    h.engine.events.status('ended');
    expect(player.get().target!.kind).toBe('catchup');
    // Jumped near the end of what was broadcast, and it ends: that is live.
    seekTo(1700);
    h.engine.events.status('playing');
    h.engine.events.time(5);
    h.engine.events.time(40);
    h.engine.events.status('ended');
    expect(player.get().target).toMatchObject({ kind: 'live', channel: { key: 'a' } });
  });

  it('leaves no history or resume point', () => {
    h.engine.events.time(100);
    h.engine.events.time(200);
    stop();
    expect(h.history).toEqual([]);
    expect(h.resume).toEqual([]);
  });
});

describe('in the background, with a player the TV may shut down', () => {
  const leave = (hidden: boolean) => ((h.doc.hidden = hidden), h.doc.onVisibility());
  beforeEach(() => {
    h.closeInBackground = true;
    h.engine.dur = 6000;
    play({ kind: 'movie', movie: { key: 'm', sourceId: 's' } as any });
    h.engine.events.status('playing');
    h.engine.events.time(1799);
    h.engine.events.time(1800);
    h.engine.starts.length = 0;
  });
  afterEach(() => (h.closeInBackground = false));

  it('opens the movie again at the same place', () => {
    leave(true);
    expect(h.engine.stops).toBe(1);
    leave(false);
    expect(h.engine.starts).toEqual([1800]);
  });

  it('waits for Play when it was paused', () => {
    h.engine.events.status('paused');
    leave(true);
    leave(false);
    expect(h.engine.starts).toEqual([]);
    expect(player.get().status).toBe('paused');
    togglePause();
    expect(h.engine.starts).toEqual([1800]);
  });

  it('can be moved while it waits: the closed player knows no length', () => {
    h.engine.events.status('paused');
    leave(true);
    h.engine.dur = h.engine.pos = 0;
    leave(false);
    scrubStep(1);
    expect(player.get().scrub).toBe(1810);
    vi.advanceTimersByTime(1000);
    seekBy(60);
    expect(player.get().time).toBe(1870);
    expect(h.engine.starts).toEqual([]);
    togglePause();
    expect(h.engine.starts).toEqual([1870]);
  });

  it('applies a jump that was still waiting, without opening the stream in the background', () => {
    h.engine.pos = 1800;
    scrubStep(1);
    leave(true);
    vi.advanceTimersByTime(5000);
    expect(h.engine.starts).toEqual([]);
    leave(false);
    expect(h.engine.starts).toEqual([1810]);
  });
});

it('counts the waits for data, not the one after a jump', () => {
  h.engine.events.time(1);
  h.engine.events.time(2);
  vi.advanceTimersByTime(11000);
  h.engine.events.status('buffering');
  vi.advanceTimersByTime(1000);
  h.engine.events.status('playing');
  expect(playbackInfo()).toMatchObject({ stalls: 1, stalledMs: 1000, reloads: 0 });
});
