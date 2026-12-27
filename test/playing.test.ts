import { expect, it, vi } from 'vitest';
import { setPlaying, whenNotPlaying } from '@/state/playing';

it('downloads wait until no video has been open for a few seconds', () => {
  vi.useFakeTimers();
  const done: string[] = [];
  whenNotPlaying(() => done.push('now'));
  setPlaying(true);
  whenNotPlaying(() => done.push('later'));
  setPlaying(false);
  vi.advanceTimersByTime(3000);
  setPlaying(true); // another video right after
  vi.advanceTimersByTime(60000);
  expect(done).toEqual(['now']);
  setPlaying(false);
  vi.advanceTimersByTime(5000);
  expect(done).toEqual(['now', 'later']);
  vi.useRealTimers();
});
