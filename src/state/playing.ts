// Whether a video is open. Big downloads (library, guide) wait for the end of it: they would share
// the connection with the stream.

/** Time to pick another video before the waiting downloads start. */
const GRACE = 5000;
let playing = false;
let waiting: Array<() => void> = [];
let timer: ReturnType<typeof setTimeout> | undefined;

export function setPlaying(on: boolean): void {
  playing = on;
  clearTimeout(timer);
  if (on || !waiting.length) return;
  timer = setTimeout(() => {
    const run = waiting;
    waiting = [];
    run.forEach((fn) => fn());
  }, GRACE);
}

export function isPlaying(): boolean {
  return playing;
}

/** Runs `fn` now, or once no video has been open for a few seconds. */
export function whenNotPlaying(fn: () => void): void {
  if (playing) waiting.push(fn);
  else fn();
}
