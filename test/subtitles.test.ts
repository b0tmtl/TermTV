import { describe, expect, it } from 'vitest';
import { cleanSubtitle } from '@/core/subtitles';

describe('cleanSubtitle', () => {
  it('turns every kind of line break into a new line', () => {
    for (const s of ['a<br>b', 'a<br/>b', 'a<BR />b', 'a&lt;br&gt;b', 'a\\Nb', 'a\r\nb', 'a<br>\nb']) expect(cleanSubtitle(s)).toBe('a\nb');
  });
  it('removes styling but keeps the text', () => {
    expect(cleanSubtitle('{\\an8}<i>Tom</i> &amp; <font color="#fff">Jerry</font>')).toBe('Tom & Jerry');
    expect(cleanSubtitle('1 < 2 && 3 > 2')).toBe('1 < 2 && 3 > 2');
    expect(cleanSubtitle('')).toBe('');
  });
});
