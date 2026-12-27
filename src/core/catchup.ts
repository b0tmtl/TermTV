// Catch-up TV addresses: playing a past programme of a channel whose provider keeps recordings.

const two = (n: number) => (n < 10 ? '0' : '') + n;

/** "2024-01-31:20-05" at the server's own time, which Xtream timeshift addresses are written in. */
export function serverTime(at: number, timezone?: string, offsetMin?: number): string {
  if (timezone) {
    try {
      const s = new Date(at).toLocaleString('en-US', {
        timeZone: timezone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      });
      const m = /(\d+)\/(\d+)\/(\d+)\D+(\d+):(\d+)/.exec(s);
      // Some engines write midnight as 24:00.
      if (m) return `${m[3]}-${two(Number(m[1]))}-${two(Number(m[2]))}:${two(Number(m[4]) % 24)}-${m[5]}`;
    } catch {
      /* time zone unknown to this TV */
    }
  }
  if (offsetMin !== undefined) {
    const d = new Date(at + offsetMin * 60000);
    return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}:${two(d.getUTCHours())}-${two(d.getUTCMinutes())}`;
  }
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}:${two(d.getHours())}-${two(d.getMinutes())}`;
}

function fill(template: string, start: number, end: number, now: number): string {
  const sec = (ms: number) => Math.floor(ms / 1000);
  const d = new Date(start);
  const date: Record<string, string> = {
    Y: String(d.getFullYear()), m: two(d.getMonth() + 1), d: two(d.getDate()), H: two(d.getHours()), M: two(d.getMinutes()), S: two(d.getSeconds()),
  };
  const values: Record<string, number> = {
    utc: sec(start), start: sec(start), utcend: sec(end), end: sec(end), lutc: sec(now), now: sec(now), timestamp: sec(now),
    duration: sec(end - start), offset: sec(now - start),
  };
  return template.replace(/\$?\{(\w+)(?::([^}]+))?\}/g, (all, name: string, arg?: string) => {
    if (date[name]) return date[name];
    if (values[name] === undefined) return all;
    // {duration:60} = in minutes; {utc:YmdHMS} = as a date.
    if (arg && /^\d+$/.test(arg) && Number(arg) > 0) return String(Math.floor(values[name] / Number(arg)));
    if (arg && (name === 'utc' || name === 'start')) return arg.replace(/[YmdHMS]/g, (c) => date[c]);
    return String(values[name]);
  });
}

/**
 * Address of a past programme on an M3U channel. `spec` is "type|template" from the playlist's
 * `catchup` and `catchup-source` attributes. Null when the kind of catch-up isn't known.
 */
export function m3uCatchupUrl(url: string, spec: string, start: number, end: number, now = Date.now()): string | null {
  const bar = spec.indexOf('|');
  const type = spec.slice(0, bar < 0 ? undefined : bar).toLowerCase();
  const source = bar < 0 ? '' : spec.slice(bar + 1);
  if (type === 'append') return source ? url + fill(source, start, end, now) : null;
  if (type === 'flussonic' || type === 'flussonic-hls' || type === 'flussonic-ts' || type === 'fs') {
    const at = Math.floor(start / 1000);
    const out = url
      .replace(/\/(index|video|mono)\.m3u8/, `/$1-${at}-${Math.floor((end - start) / 1000)}.m3u8`)
      .replace(/\/mpegts(?=\?|$)/, `/timeshift_abs-${at}.ts`);
    return out === url ? null : out;
  }
  if (type === 'xc') {
    const m = /^(https?:\/\/[^/]+)\/(?:live\/)?([^/]+)\/([^/]+)\/(\d+)(?:\.\w+)?$/.exec(url);
    return m ? `${m[1]}/timeshift/${m[2]}/${m[3]}/${Math.ceil((end - start) / 60000)}/${serverTime(start)}/${m[4]}.ts` : null;
  }
  if (source) return fill(/^https?:/i.test(source) ? source : url + source, start, end, now);
  if (type === 'shift' || type === 'timeshift' || type === '') return url + (url.indexOf('?') < 0 ? '?' : '&') + fill('utc={utc}&lutc={lutc}', start, end, now);
  return null;
}
