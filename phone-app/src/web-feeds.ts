// Key-less public feeds the phone reads itself for its info tiles: Hacker News, exchange rates (the ECB's, through
// Frankfurter) and crypto prices (CoinGecko). Pure, so scripts/check-web-feeds.ts feeds them saved answers.

export type Story = { title: string; url?: string; score: number; comments: number; host: string };
export type Rate = { symbol: string; value: number; change?: number; series: number[] };

/** One Hacker News item, or null for a deleted or dead one. */
export function story(item: unknown): Story | null {
  const it = item as { title?: unknown; url?: unknown; score?: unknown; descendants?: unknown; deleted?: unknown; dead?: unknown } | null;
  if (!it || typeof it.title !== 'string' || it.deleted || it.dead) return null;
  const url = typeof it.url === 'string' && /^https?:\/\//.test(it.url) ? it.url : undefined;
  let host = 'news.ycombinator.com';
  try { if (url) host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* the default */ }
  return { title: it.title.slice(0, 300), url, score: Number(it.score) || 0, comments: Number(it.descendants) || 0, host };
}

/** A currency code list as typed ("usd, gbp try"), at most 8, without the base. */
export const currencies = (text: string | undefined, base: string, fallback = ['USD', 'GBP', 'JPY']) => {
  const list = (text ?? '').split(/[,\s]+/).map((code) => code.toUpperCase()).filter((code) => /^[A-Z]{3}$/.test(code) && code !== base);
  return (list.length ? [...new Set(list)] : fallback.filter((code) => code !== base)).slice(0, 8);
};

/** Frankfurter's time series (`/v1/<from>..?base=&symbols=`): each symbol's last rate, its change since the day before in %, and the month. */
export function rates(answer: unknown, symbols: string[]): { day: string; rates: Rate[] } | null {
  const data = (answer as { rates?: Record<string, Record<string, unknown>> } | null)?.rates;
  if (!data || typeof data !== 'object') return null;
  const days = Object.keys(data).filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort();
  if (!days.length) return null;
  return {
    day: days[days.length - 1],
    rates: symbols.map((symbol) => {
      const series = days.map((day) => Number(data[day]?.[symbol])).filter((value) => Number.isFinite(value) && value > 0);
      const last = series[series.length - 1];
      const before = series[series.length - 2];
      return { symbol, value: last ?? NaN, change: before ? ((last - before) / before) * 100 : undefined, series };
    }),
  };
}

/** CoinGecko coin ids as typed ("bitcoin, ethereum"), at most 8. */
export const coins = (text: string | undefined) => {
  const list = (text ?? '').split(/[,\s]+/).map((id) => id.toLowerCase()).filter((id) => /^[a-z0-9-]{1,60}$/.test(id));
  return (list.length ? [...new Set(list)] : ['bitcoin', 'ethereum', 'solana']).slice(0, 8);
};

/** CoinGecko's /coins/markets with sparkline: symbol, price, 24 h change and the week's prices. */
export function markets(answer: unknown): Rate[] | null {
  if (!Array.isArray(answer)) return null;
  return answer.filter((coin) => coin && typeof coin.symbol === 'string' && Number.isFinite(coin.current_price)).map((coin) => ({
    symbol: String(coin.symbol).toUpperCase().slice(0, 10),
    value: coin.current_price,
    change: Number.isFinite(coin.price_change_percentage_24h) ? coin.price_change_percentage_24h : undefined,
    series: (Array.isArray(coin.sparkline_in_7d?.price) ? coin.sparkline_in_7d.price : []).filter((value: unknown) => Number.isFinite(value)),
  }));
}

/** "3m", "2h", "5d" ago. */
export function ago(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

/** Seconds as "1:02:03" or "2:03". */
export function clock(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
