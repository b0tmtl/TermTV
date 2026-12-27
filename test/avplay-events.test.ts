import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const el = { style: {}, setAttribute: () => {} };
  const av: any = { state: 'PLAYING', listeners: [], silent: [], closes: 0, buffers: [], ready: [], plays: 0 };
  Object.assign(av, {
    open() {}, close: () => av.closes++, stop() {},
    setBufferingParam: (o: string, _u: string, n: number) => { if (n < 4) throw new Error('InvalidValuesError'); av.buffers.push(o.slice(18) + ':' + n); }, setDisplayRect() {}, setDisplayMethod() {}, getTotalTrackInfo: () => [],
    play: () => av.plays++, setSilentSubtitle: (v: boolean) => av.silent.push(v), setSelectTrack() {}, getState: () => av.state, seekTo() {},
    setListener: (l: unknown) => av.listeners.push(l), prepareAsync: (ok: () => void) => av.ready.push(ok),
  });
  Object.assign(globalThis, { webapis: { avplay: av }, document: { getElementById: (id: string) => (id === 'av-player' ? el : null) }, window: { innerWidth: 1920 } });
  return { av };
});
import { AvPlayEngine } from '@/platform/player/avplay';

let log: string[];
let e: AvPlayEngine;
const rec = (n: string) => (v?: unknown) => log.push(n + ':' + v);
beforeEach(() => {
  vi.useFakeTimers();
  log = [];
  h.av.listeners.length = h.av.ready.length = h.av.plays = h.av.silent.length = h.av.buffers.length = 0;
  h.av.state = 'PLAYING';
  e = new AvPlayEngine({ status: rec('status'), time: rec('time'), subtitle: rec('sub'), error: rec('error'), tracks: rec('tracks'), buffering: rec('buf') } as any);
  e.load('one', { live: true });
});
afterEach(() => vi.useRealTimers());

describe('AVPlay events', () => {
  it('ignores callbacks of a stream that was replaced or stopped', () => {
    e.load('two', { live: true });
    log = [];
    const old = h.av.listeners[0];
    old.onerror('x');
    old.oncurrentplaytime(1000);
    old.onstreamcompleted();
    old.onsubtitlechange(1000, 'old');
    h.av.ready[0]();
    expect(log).toEqual([]);
    expect(h.av.plays).toBe(0);
    e.stop();
    h.av.ready[1]();
    expect(h.av.plays).toBe(0);
  });

  it('shows no subtitles until a track is chosen', () => {
    h.av.ready[0]();
    expect(h.av.silent).toEqual([true]);
    log = [];
    h.av.listeners[0].onsubtitlechange(1000, 'Hello');
    expect(log).toEqual([]);
    e.selectText(3);
    expect(h.av.silent).toEqual([true, false]);
    h.av.listeners[0].onsubtitlechange(1000, 'Hello');
    expect(log).toEqual(['sub:Hello']);
  });

  it('asks for buffers AVPlay accepts', () => {
    const asked = (o: object) => {
      h.av.buffers.length = 0;
      e.load('u', o as any);
      return h.av.buffers.join(' ');
    };
    expect(asked({ live: true })).toBe('PLAY:4 RESUME:5');
    expect(asked({ live: true, bufferSeconds: 2 })).toBe('PLAY:4 RESUME:5');
    expect(asked({ live: true, bufferSeconds: 20 })).toBe('PLAY:20 RESUME:20');
    expect(asked({ live: false })).toBe('');
    expect(asked({ live: false, bufferSeconds: 20 })).toBe('PLAY:20 RESUME:30');
  });

  it('closes a little after stop, or at once when hidden or replaced', () => {
    h.av.closes = 0;
    e.stop();
    expect(h.av.closes).toBe(0);
    vi.advanceTimersByTime(200);
    expect(h.av.closes).toBe(1);
    e.stop();
    e.load('next', { live: true });
    expect(h.av.closes).toBe(2);
    vi.advanceTimersByTime(1000);
    expect(h.av.closes).toBe(2); // the new stream stays open
    (document as any).hidden = true;
    e.stop();
    expect(h.av.closes).toBe(3);
    (document as any).hidden = false;
  });

  it('removes a subtitle after its duration, not while paused', () => {
    e.selectText(0);
    const sub = h.av.listeners[0].onsubtitlechange;
    log = [];
    sub('2000', 'Hello');
    vi.advanceTimersByTime(1900);
    expect(log).toEqual(['sub:Hello']);
    h.av.state = 'PAUSED';
    vi.advanceTimersByTime(5000);
    expect(log).toEqual(['sub:Hello']);
    h.av.state = 'PLAYING';
    vi.advanceTimersByTime(600);
    expect(log).toEqual(['sub:Hello', 'sub:']);
  });

  it('keeps a line without a usable duration, and a new line restarts the clock', () => {
    e.selectText(0);
    const sub = h.av.listeners[0].onsubtitlechange;
    log = [];
    sub(0, 'A');
    vi.advanceTimersByTime(60000);
    sub(1000, 'B');
    vi.advanceTimersByTime(900);
    sub(1000, 'C');
    vi.advanceTimersByTime(900);
    expect(log).toEqual(['sub:A', 'sub:B', 'sub:C']);
  });
});
