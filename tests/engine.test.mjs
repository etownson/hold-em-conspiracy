import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHand, HAND_CATEGORIES } from '../src/engine/evaluator.js';
import { buildPots, distributePots } from '../src/engine/pots.js';
import { PokerTable } from '../src/engine/table.js';
import { decideAIAction } from '../src/ai/decision.js';

function makeSeededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('Hand evaluator ranks Royal Flush > Quads > Full House > Wheel Straight > High Card', () => {
  const royal = evaluateHand(['As', 'Ks', 'Qs', 'Js', 'Ts', '2c', '3d']);
  const quads = evaluateHand(['Ah', 'Ad', 'Ac', 'As', 'Kh', '7d', '2s']);
  const fullHouse = evaluateHand(['Kh', 'Kd', 'Kc', '9s', '9d', '2c', '3h']);
  const wheel = evaluateHand(['As', '2d', '3c', '4h', '5s', 'Kd', '9c']);
  const high = evaluateHand(['As', 'Kd', '9c', '7h', '4s', '2d', '3c']);

  assert.equal(royal.category, HAND_CATEGORIES.STRAIGHT_FLUSH);
  assert.equal(royal.label, 'Royal Flush');
  assert.ok(royal.score > quads.score);
  assert.ok(quads.score > fullHouse.score);
  assert.ok(fullHouse.score > wheel.score);
  assert.ok(wheel.score > high.score);
});

test('Side pots & uncalled bet refund distribute chips with exact integer conservation', () => {
  const participants = [
    { id: 'short', totalContributed: 100, folded: false },
    { id: 'mid', totalContributed: 300, folded: false },
    { id: 'deep', totalContributed: 500, folded: false },
    { id: 'folder', totalContributed: 50, folded: true },
  ];
  const { pots, refunds } = buildPots(participants);
  assert.deepEqual(refunds, [{ id: 'deep', amount: 200 }]);
  assert.equal(pots.length, 2);
  assert.equal(pots[0].amount, 350); // 100*3 + 50 dead
  assert.equal(pots[1].amount, 400); // 200*2

  const handResults = new Map([
    ['short', { score: 900, label: 'Trips', cards: [] }],
    ['mid', { score: 500, label: 'Two Pair', cards: [] }],
    ['deep', { score: 800, label: 'Flush', cards: [] }],
  ]);

  const { payoutsByPlayer } = distributePots(pots, handResults, ['short', 'mid', 'deep']);
  assert.equal(payoutsByPlayer.get('short'), 350);
  assert.equal(payoutsByPlayer.get('deep'), 400);
  assert.equal(payoutsByPlayer.get('mid') || 0, 0);
});

test('5-max table seats dual conspirators (p1 & p2) against 3 rich players and tracks bounty eliminators', () => {
  const table = new PokerTable({
    maxSeats: 5,
    smallBlind: 25,
    bigBlind: 50,
    rng: makeSeededRng(777),
  });

  table.seatPlayer({ id: 'p1', name: 'You', isHuman: true, team: 'conspiracy', stack: 2000 }, 0);
  table.seatPlayer({ id: 'r1', name: 'Rich 1', isHuman: false, team: 'rich', archetypeId: 'maniac', stack: 150, bountyAmount: 50000 }, 1);
  table.seatPlayer({ id: 'p2', name: 'Partner', isHuman: true, team: 'conspiracy', stack: 2000 }, 2);
  table.seatPlayer({ id: 'r2', name: 'Rich 2', isHuman: false, team: 'rich', archetypeId: 'nit', stack: 2000, bountyAmount: 50000 }, 3);
  table.seatPlayer({ id: 'r3', name: 'Rich 3', isHuman: false, team: 'rich', archetypeId: 'tag', stack: 2000, bountyAmount: 50000 }, 4);

  const initialTotal = table.getSeatedPlayers().reduce((s, p) => s + p.stack, 0);
  table.startHand();

  // Play out hand until complete using AI for rich players and simple calls/allins for conspirators
  let safety = 0;
  while (table.inHand && safety++ < 40) {
    const snap = table.getSnapshot();
    const actor = snap.seats[snap.actionSeat];
    if (actor.team === 'conspiracy') {
      const legal = snap.legalActions;
      if (legal.canRaise || legal.canBet) {
        table.act(actor.id, { type: 'allin' });
      } else if (legal.canCall) {
        table.act(actor.id, { type: 'call' });
      } else {
        table.act(actor.id, { type: 'check' });
      }
    } else {
      const dec = decideAIAction(snap, actor.id, { rng: makeSeededRng(safety + 9) });
      table.act(actor.id, dec);
    }
  }

  assert.equal(table.inHand, false);
  const finalTotal = table.getSeatedPlayers().reduce((s, p) => s + p.stack, 0);
  assert.equal(finalTotal, initialTotal, 'Total chips must be conserved across every hand');
  assert.ok(table.handSummary, 'Hand summary must be populated');
  for (const b of table.handSummary.busted) {
    assert.ok(Array.isArray(b.eliminatedByIds) && b.eliminatedByIds.length >= 1, 'Busted player must have eliminator attribution');
  }
});

test('Short all-in raise does NOT reopen betting for players who already acted at lastFullBet', () => {
  const table = new PokerTable({
    maxSeats: 5,
    smallBlind: 10,
    bigBlind: 20,
    rng: makeSeededRng(202),
  });
  table.seatPlayer({ id: 'p1', name: 'You', isHuman: true, stack: 1000 }, 0);
  table.seatPlayer({ id: 'r1', name: 'Rich 1', isHuman: false, stack: 1000 }, 1);
  table.seatPlayer({ id: 'p2', name: 'Partner', isHuman: true, stack: 130 }, 2);

  table.startHand();
  table.act('p1', { type: 'raise', amount: 100 });
  table.act('r1', { type: 'call' });
  const afterShort = table.act('p2', { type: 'allin' });

  assert.equal(afterShort.actionSeat, 0);
  const p1Legal = table.getLegalActions('p1');
  assert.equal(p1Legal.canCall, true);
  assert.equal(p1Legal.canRaise, false);
});
