import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const el = { style: {}, setAttribute: () => {} };
  const av: any = { state: 'PLAYING', listeners: [], ready: [], plays: 0 };
  Object.assign(av, {
    open() {}, close() {}, stop() {}, setBufferingParam() {}, setDisplayRect() {}, setDisplayMethod() {}, getTotalTrackInfo: () => [],
    play: () => av.plays++, getState: () => av.state, seekTo() {},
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
  h.av.listeners.length = h.av.ready.length = h.av.plays = 0;
  h.av.state = 'PLAYING';
  e = new AvPlayEngine({ status: rec('status'), time: rec('time'), subtitle: rec('sub'), error: rec('error'), tracks: rec('tracks') } as any);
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

  it('removes a subtitle after its duration, not while paused', () => {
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
