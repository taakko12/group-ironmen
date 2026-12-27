// Group-wide fetches that change slowly, cached rather than re-fetched.
//
// textCommands.js carries its own copy of gePrices/groupBanks/itemPairs with
// its own cache. That duplication is deliberate: nothing in bot/ has test
// coverage and the husky hook only lints site/src, so refactoring 13 working
// commands to save 25 lines would ship any mistake silently. Migrate it the
// next time that file is touched for another reason.

const BACKEND_URL = process.env.BACKEND_URL;

const cache = new Map();
async function cached(key, ttlMs, fetcher) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fetcher();
  cache.set(key, { at: Date.now(), value });
  return value;
}

const gePrices = () =>
  cached('ge', 10 * 60 * 1000, async () => {
    const response = await fetch(`${BACKEND_URL}/api/ge-prices`);
    if (!response.ok) throw new Error(`ge-prices returned ${response.status}`);
    return response.json();
  });

/**
 * Every member with their full bank and potion storage.
 *
 * include_heavy defaults to true server-side, but both it and heavy_from_time
 * are spelled out here: the heavy columns sit behind their own cutoff, so a
 * caller that only backdates from_time still gets NULL banks.
 */
const groupBanks = () =>
  cached('banks', 60 * 1000, async () => {
    const from = '2000-01-01T00:00:00Z';
    const response = await fetch(
      `${BACKEND_URL}/api/group/${process.env.GROUP_NAME}/get-group-data` +
        `?from_time=${from}&include_heavy=true&heavy_from_time=${from}`,
      { headers: { Authorization: process.env.GROUP_TOKEN } }
    );
    if (!response.ok) throw new Error(`get-group-data returned ${response.status}`);
    return response.json();
  });

/** [id, qty, id, qty, ...] as the backend stores it. */
function itemPairs(pairs) {
  const out = [];
  for (let i = 0; pairs && i < pairs.length; i += 2) if (pairs[i] > 0) out.push([pairs[i], pairs[i + 1]]);
  return out;
}

function short(n) {
  const sign = n < 0 ? '-' : '';
  const v = Math.abs(n);
  if (v >= 1_000_000_000) return `${sign}${(v / 1_000_000_000).toFixed(2)}b`;
  if (v >= 1_000_000) return `${sign}${(v / 1_000_000).toFixed(1)}m`;
  if (v >= 1000) return `${sign}${(v / 1000).toFixed(1)}k`;
  return `${sign}${v}`;
}

module.exports = { gePrices, groupBanks, itemPairs, short };
