// Run: node scripts/check-web-feeds.ts
// The phone's own readers for the Hacker News, exchange rates and crypto tiles, fed saved answers.
import assert from 'node:assert/strict';
import { ago, clock, coins, currencies, markets, rates, story } from '../phone-app/src/web-feeds.ts';

assert.deepEqual(story({ title: 'Show HN: X', url: 'https://www.example.com/a', score: 120, descendants: 33 }), { title: 'Show HN: X', url: 'https://www.example.com/a', score: 120, comments: 33, host: 'example.com' });
assert.equal(story({ title: 'Ask HN: Y', score: 5 })?.host, 'news.ycombinator.com');
assert.equal(story({ title: 'Z', url: 'javascript:alert(1)' })?.url, undefined);
assert.equal(story({ deleted: true }), null);
assert.equal(story(null), null);

assert.deepEqual(currencies('usd, gbp eur xx usd', 'EUR'), ['USD', 'GBP']);
assert.deepEqual(currencies('', 'USD'), ['GBP', 'JPY']);
const fx = rates({ rates: { '2026-12-02': { USD: 1.1, GBP: 0.85 }, '2026-12-01': { USD: 1.0, GBP: 0.85 }, junk: {} } }, ['USD', 'GBP', 'JPY']);
assert.equal(fx?.day, '2026-12-02');
assert.equal(fx?.rates[0].value, 1.1);
assert.ok(Math.abs((fx?.rates[0].change ?? 0) - 10) < 1e-9);
assert.equal(fx?.rates[1].change, 0);
assert.ok(Number.isNaN(fx?.rates[2].value));
assert.equal(rates({ rates: {} }, ['USD']), null);
assert.equal(rates('nope', ['USD']), null);

assert.deepEqual(coins('Bitcoin, ethereum ../x'), ['bitcoin', 'ethereum']);
assert.deepEqual(coins(undefined), ['bitcoin', 'ethereum', 'solana']);
const coinList = markets([{ symbol: 'btc', current_price: 90000, price_change_percentage_24h: -1.5, sparkline_in_7d: { price: [1, 2, null, 3] } }, { symbol: 'bad' }]);
assert.deepEqual(coinList, [{ symbol: 'BTC', value: 90000, change: -1.5, series: [1, 2, 3] }]);
assert.equal(markets({ error: 'rate limited' }), null);

assert.equal(ago(0, 30_000), 'now');
assert.equal(ago(0, 5 * 60_000), '5m');
assert.equal(ago(0, 3 * 3600_000), '3h');
assert.equal(clock(3723), '1:02:03');
assert.equal(clock(65), '1:05');
console.log('web feeds ok');
