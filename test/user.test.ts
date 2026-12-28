import { beforeEach, describe, expect, it } from 'vitest';
import { defaultProfileData, moveFavorite, removeFromHistory, user } from '@/state/user';

const favorites = () => user.get().data.favorites;

beforeEach(() => {
  user.set({
    data: {
      ...defaultProfileData(),
      // Channels a to d, with a movie between them.
      favorites: ['a', 'film', 'b', 'c', 'd'],
      history: [{ key: 'show', kind: 'series', episodeKey: 'ep2', at: 3 }, { key: 'film', kind: 'movie', at: 2 }, { key: 'a', kind: 'live', at: 1 }],
      resume: { ep2: { pos: 60, dur: 600, at: 3 }, film: { pos: 90, dur: 900, at: 2 } },
    },
  });
});

describe('favorites in the order the user gives them', () => {
  const channels = ['a', 'b', 'c', 'd'];

  it('moves one among the channels shown, whatever sits between them', () => {
    moveFavorite('c', 'up', channels);
    expect(favorites()).toEqual(['a', 'film', 'c', 'b', 'd']);
    moveFavorite('c', 'down', ['a', 'c', 'b', 'd']);
    expect(favorites()).toEqual(['a', 'film', 'b', 'c', 'd']);
    moveFavorite('d', 'top', channels);
    expect(favorites()).toEqual(['d', 'a', 'film', 'b', 'c']);
  });

  it('leaves the ends where they are', () => {
    moveFavorite('a', 'up', channels);
    moveFavorite('a', 'top', channels);
    moveFavorite('d', 'down', channels);
    moveFavorite('gone', 'up', channels);
    expect(favorites()).toEqual(['a', 'film', 'b', 'c', 'd']);
  });
});

describe('remove from history', () => {
  it('takes the title and its resume point out of "Continue watching"', () => {
    removeFromHistory('show');
    removeFromHistory('a');
    const d = user.get().data;
    expect(d.history.map((h) => h.key)).toEqual(['film']);
    expect(Object.keys(d.resume)).toEqual(['film']);
    removeFromHistory('film');
    expect(user.get().data.resume).toEqual({});
  });
});
