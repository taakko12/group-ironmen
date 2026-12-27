// Plain node:assert, run with `node supplyLedger.test.js` -- bot/ has no test
// framework and this does not need one.
const assert = require('node:assert');
const { totals, movements, staleMembers, attribute } = require('./supplyLedger');

// Containers are summed together, and @SHARED is an ordinary member row whose
// bank IS the group storage -- counted once, not doubled.
{
  const members = [
    { name: 'Tru', bank: [139, 10], inventory: [139, 2], seed_vault: [5295, 3] },
    { name: '@SHARED', bank: [139, 100] },
  ];
  const { group, byMember } = totals(members);
  assert.strictEqual(group.get(139), 112, 'bank + inventory + shared storage');
  assert.strictEqual(group.get(5295), 3, 'seed vault counted');
  assert.strictEqual(byMember.get('Tru').get(139), 12, 'per-member excludes shared');
}

// shared_bank must be ignored: get-group-data never returns it, and if it ever
// did, counting it would double every item already on @SHARED.
{
  const { group } = totals([{ name: 'Tru', bank: [139, 10], shared_bank: [139, 999] }]);
  assert.strictEqual(group.get(139), 10, 'shared_bank is not counted');
}

// The whole point of ranking by value: 2,000 iron arrows must not outrank
// 24 brews just because the stack is bigger.
{
  const previous = new Map([[6685, 24], [884, 2000]]);
  const current = new Map([[6685, 0], [884, 0]]);
  const prices = { 6685: { high: 5000 }, 884: { high: 5 } };
  const moves = movements(previous, current, prices, { minGp: 0 });
  assert.strictEqual(moves[0].id, 6685, 'brews rank above arrows');
  assert.strictEqual(moves[0].delta, -24);
  assert.strictEqual(moves[1].worth, 10000, 'arrows still scored, just lower');
}

// Anything under the floor never reaches the report.
{
  const moves = movements(new Map([[884, 2000]]), new Map([[884, 0]]), { 884: { high: 5 } }, { minGp: 50000 });
  assert.deepStrictEqual(moves, [], '10k gp of arrows is below a 50k floor');
}

// An unpriced item must not crash the ranking.
{
  const moves = movements(new Map([[99999, 5]]), new Map(), {}, { minGp: 0 });
  assert.deepStrictEqual(moves, [], 'no price means no value means not worth a line');
}

// A zero from someone whose plugin stopped reporting is not a real zero.
{
  const fresh = new Date().toISOString();
  const old = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
  const stale = staleMembers(
    [
      { name: 'Tru', last_updated: fresh },
      { name: 'Effiqy', last_updated: old },
      { name: 'Nomad', last_updated: null },
      { name: '@SHARED', last_updated: old },
    ],
    Date.now()
  );
  assert.deepStrictEqual(stale, ['Effiqy', 'Nomad'], '@SHARED never has its own plugin');
}

// The line should name whoever actually moved it.
{
  const current = new Map([
    ['Tru', new Map([[6685, 0]])],
    ['Effiqy', new Map([[6685, 10]])],
  ]);
  const who = attribute(6685, { Tru: { 6685: 24 }, Effiqy: { 6685: 10 } }, current);
  assert.strictEqual(who.name, 'Tru', 'Tru burned 24, Effiqy burned none');
  assert.strictEqual(who.delta, -24);
}

console.log('supplyLedger: all checks passed');
