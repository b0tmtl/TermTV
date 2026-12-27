import { expect, it, vi } from 'vitest';

it('a movie left while loading does not move the next one to its resume point', async () => {
  const on: Record<string, Array<() => void>> = {};
  const v: any = {
    style: {}, currentTime: 0, textTracks: { length: 0, addEventListener() {} }, setAttribute() {}, removeAttribute() {}, load() {}, pause() {}, canPlayType: () => '', play: () => Promise.resolve(),
    addEventListener: (n: string, f: () => void) => (on[n] = on[n] || []).push(f), removeEventListener: (n: string, f: () => void) => (on[n] = (on[n] || []).filter((x) => x !== f)),
  };
  vi.stubGlobal('document', { getElementById: (id: string) => (id === 'html5-player' ? v : null) });
  vi.stubGlobal('window', { innerWidth: 1920, innerHeight: 1080 });
  const { Html5Engine } = await import('@/platform/player/html5');
  const opened = () => (on.loadedmetadata || []).slice().forEach((f) => f());
  const e = new Html5Engine({ status() {}, time() {}, subtitle() {}, error() {}, tracks() {} });
  await e.load('http://x/a.mp4', { live: false, startAt: 1800 });
  e.stop();
  await e.load('http://x/b.mp4', { live: false });
  opened();
  expect(v.currentTime).toBe(0);
  await e.load('http://x/a.mp4', { live: false, startAt: 1800 });
  opened();
  expect(v.currentTime).toBe(1800);
  vi.unstubAllGlobals();
});
