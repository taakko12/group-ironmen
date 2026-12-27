// What the group burned and produced over the day, as a net +/- per item.
//
// There is no bank history to diff against: skills have skills_day/week/month
// /year aggregate tables, items have nothing but `members.bank` as it stands
// right now. storage_log is no substitute either -- it only records shared
// storage movements that Dink announced, so someone making potions out of
// their own bank logs nothing at all. So this takes its own snapshot each day
// and diffs against the previous one.
//
// The snapshot lives on the Railway volume beside reminders.json and
// recap.json. Losing it costs one day's report, not the feature, so it is not
// worth a migration until someone wants trends over weeks.
//
// "Only the important ones": there is deliberately no curated supply list.
// A hand-maintained list of herbs/brews/runes rots, and silently misses
// whatever nobody thought to add. Instead every item is diffed and ranked by
// |delta x GE price|, which sorts 24 brews and 40 ranarrs above 2,000 iron
// arrows without anyone tuning anything, and cannot miss a category. Add an
// ignore list later from a week of real output rather than guessing now.

const fs = require('fs');
const path = require('path');
const itemData = require('./itemData');
const { gePrices, groupBanks, itemPairs, short } = require('./groupData');
const { localNow } = require('./dailyRecap');

const POLL_MS = 5 * 60 * 1000;
const POST_HOUR = Number(process.env.SUPPLY_HOUR ?? 7);
const CHANNEL_ID = process.env.SUPPLY_CHANNEL_ID || process.env.RECAP_CHANNEL_ID;
// Below this the line is noise. Tunable because the right floor depends on
// what the group is actually doing in a day, which only real output shows.
const MIN_GP = Number(process.env.SUPPLY_MIN_GP ?? 50000);
const TOP_N = Number(process.env.SUPPLY_TOP_N ?? 8);
const STALE_HOURS = 48;
const FILE =
  process.env.SUPPLY_FILE || path.join(path.dirname(process.env.COMMANDS_FILE || __dirname), 'supplies.json');

// shared_bank is deliberately absent: get-group-data never selects it (it is
// the plugin's write-only input channel). Group storage arrives as the
// @SHARED pseudo-member's own `bank`, so iterating members already counts it
// exactly once.
const CONTAINERS = ['bank', 'inventory', 'equipment', 'rune_pouch', 'seed_vault', 'potion_storage'];

/** group-wide { itemId: qty } plus per-member totals, for attribution. */
function totals(members) {
  const group = new Map();
  const byMember = new Map();

  for (const member of members || []) {
    const mine = new Map();
    for (const container of CONTAINERS) {
      for (const [id, qty] of itemPairs(member[container])) {
        group.set(id, (group.get(id) ?? 0) + qty);
        mine.set(id, (mine.get(id) ?? 0) + qty);
      }
    }
    byMember.set(member.name, mine);
  }

  return { group, byMember };
}

/** Members whose bank has not reported recently enough to trust a zero. */
function staleMembers(members, now = Date.now()) {
  return (members || [])
    .filter((member) => {
      if (member.name === '@SHARED') return false;
      if (!member.last_updated) return true;
      return now - new Date(member.last_updated).getTime() > STALE_HOURS * 3600 * 1000;
    })
    .map((member) => member.name);
}

/**
 * Net movement per item, ranked by what it is worth.
 *
 * Ranking on |delta| alone would put 2,000 arrows above 24 brews; ranking on
 * value puts the day's real story first regardless of stack size.
 */
function movements(previous, current, prices, { minGp = MIN_GP } = {}) {
  const ids = new Set([...previous.keys(), ...current.keys()].map(Number));
  const out = [];

  for (const id of ids) {
    const delta = (current.get(id) ?? 0) - (previous.get(id) ?? 0);
    if (delta === 0) continue;
    const price = prices?.[id]?.high ?? prices?.[id]?.low ?? 0;
    // No price means nothing to rank it by. Skipped outright rather than
    // scored as zero: with a floor of 0 every untradeable in five banks
    // would otherwise land in the report sorted below everything real.
    if (price <= 0) continue;
    const worth = Math.abs(delta) * price;
    if (worth < minGp) continue;
    out.push({ id, delta, worth });
  }

  return out.sort((a, b) => b.worth - a.worth);
}

/** Whoever moved the most of this item, so a line names a person. */
function attribute(id, previousByMember, currentByMember) {
  let best = null;
  for (const [name, items] of currentByMember) {
    if (name === '@SHARED') continue;
    const before = previousByMember?.[name]?.[id] ?? 0;
    const delta = (items.get(id) ?? 0) - before;
    if (delta !== 0 && (best === null || Math.abs(delta) > Math.abs(best.delta))) best = { name, delta };
  }
  return best;
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`[supplies] could not read ${FILE}: ${err.message}`);
    return null;
  }
}

function writeState(state) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch (err) {
    console.error(`[supplies] could not write ${FILE}: ${err.message}`);
  }
}

/** Map -> plain object, since JSON has no Map. */
const toObject = (map) => Object.fromEntries(map);

function line({ id, delta }, who) {
  const name = itemData.getItemName(id) || `item ${id}`;
  const sign = delta > 0 ? '+' : '';
  const blame = who && who.name ? ` _(${who.name})_` : '';
  return `\`${sign}${short(delta)}\` ${name}${blame}`;
}

function format(moves, previousByMember, currentByMember, stale) {
  const used = moves.filter((move) => move.delta < 0).slice(0, TOP_N);
  const gained = moves.filter((move) => move.delta > 0).slice(0, TOP_N);

  const parts = [];
  if (used.length) {
    parts.push('**Used**');
    parts.push(...used.map((move) => line(move, attribute(move.id, previousByMember, currentByMember))));
  }
  if (gained.length) {
    if (parts.length) parts.push('');
    parts.push('**Gained**');
    parts.push(...gained.map((move) => line(move, attribute(move.id, previousByMember, currentByMember))));
  }
  if (!parts.length) parts.push('Nothing moved far enough to mention.');
  if (stale.length) {
    parts.push('');
    parts.push(`_No fresh bank data from ${stale.join(', ')} — their side of this may be wrong._`);
  }

  return parts.join('\n');
}

/** Exported so the report can be built without waiting for tomorrow. */
async function buildReport() {
  const [members, prices] = await Promise.all([groupBanks(), gePrices()]);
  const { group, byMember } = totals(members);
  const state = readState();

  const snapshot = {
    date: localNow().date,
    totals: toObject(group),
    byMember: Object.fromEntries([...byMember].map(([name, items]) => [name, toObject(items)])),
  };

  if (!state) return { snapshot, text: null, reason: 'no previous snapshot — baseline recorded' };

  const previous = new Map(Object.entries(state.totals ?? {}).map(([id, qty]) => [Number(id), qty]));
  const moves = movements(previous, group, prices);
  return {
    snapshot,
    text: `Supplies since ${state.date}\n\n${format(moves, state.byMember, byMember, staleMembers(members))}`,
  };
}

async function tick(client) {
  const state = readState();
  const now = localNow();
  if (now.hour < POST_HOUR || state?.date === now.date) return;

  const { snapshot, text, reason } = await buildReport();
  // Written before posting: a Discord failure must not leave this retrying
  // every 5 minutes for the rest of the day, the same reason dailyRecap does
  // it in this order.
  writeState(snapshot);

  if (!text) {
    console.log(`[supplies] ${reason}`);
    return;
  }

  const channel = await client.channels.fetch(CHANNEL_ID);
  await channel.send({ content: text.slice(0, 1900), allowedMentions: { parse: [] } });
  console.log(`[supplies] posted for ${snapshot.date}`);
}

function start(client) {
  if (!CHANNEL_ID) {
    console.warn('[supplies] SUPPLY_CHANNEL_ID and RECAP_CHANNEL_ID are both unset -- the supply ledger is off');
    return;
  }
  const run = () => tick(client).catch((err) => console.error(`[supplies] ${err.message}`));
  run();
  setInterval(run, POLL_MS);
  console.log(`[supplies] scheduled for ${POST_HOUR}:00, floor ${short(MIN_GP)} gp`);
}

module.exports = { start, buildReport, totals, movements, staleMembers, format, attribute };
