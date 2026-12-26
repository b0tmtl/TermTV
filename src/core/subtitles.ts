/** Subtitle text as plain lines: <br> and \N become line breaks, other markup is removed. */
export function cleanSubtitle(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/&lt;(\/?[a-z][^&]*?)&gt;/gi, '<$1>')
    .replace(/<br\s*\/?\s*>|\\N/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}
