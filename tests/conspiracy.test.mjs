import test from 'node:test';
import assert from 'node:assert/strict';
import { PokerTable } from '../src/engine/table.js';
import { EVENT_CATALOG } from '../src/career/events.js';
import { TournamentManager, computePayoutSchedule } from '../src/career/mtt.js';
import { loadOpponentCatalog } from '../src/career/opponents.js';
import {
  HEIST_CONFIG,
  applyBailoutReload,
  createInitialCareerState,
  exportSaveBundle,
  parseImportedSave,
  recordEventResult,
} from '../src/career/state.js';

function makeSeededRng(seed = 99) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('Starting combined bankroll is $10,000 and reaching $1,000,000 completes the heist', () => {
  const state = createInitialCareerState({ p1Name: 'Alex', p2Name: 'Sam' });
  assert.equal(state.bankroll, 1000000); // $10,000
  assert.equal(HEIST_CONFIG.targetBankroll, 100000000); // $1,000,000
  assert.equal(state.heistCompleted, false);

  const res = recordEventResult(state, {
    event: EVENT_CATALOG.mtt_apex_main_event,
    totalBuyIn: 20000000,
    cashOut: 120000000,
    handsPlayed: 45,
    bestPlace: 1,
    totalEntrants: 25,
    swept: true,
  });

  assert.equal(res.justCompletedHeist, true);
  assert.equal(state.heistCompleted, true);
  assert.ok(state.bankroll >= 100000000);
});

test('Bailout triggers only below $1,000 combined bankroll', () => {
  const state = createInitialCareerState();
  assert.equal(applyBailoutReload(state), false);
  state.bankroll = 50000; // $500
  assert.equal(applyBailoutReload(state), true);
  assert.equal(state.bankroll, 550000); // +$5,000
  assert.equal(state.bailoutsTaken, 1);
});

test('Dual-conspirator SNG: busting 1 conspirator continues; eliminating all 3 rich players triggers automatic 1st+2nd Sweep', async () => {
  const { opponents } = await loadOpponentCatalog();
  const ev = EVENT_CATALOG.sng_golf_veranda;
  const tm = new TournamentManager(ev, { rng: makeSeededRng(123), opponentCatalog: opponents });
  const blinds = tm.getCurrentBlinds();

  const table = new PokerTable({
    maxSeats: 5,
    smallBlind: blinds.sb,
    bigBlind: blinds.bb,
    ante: blinds.ante,
    rng: makeSeededRng(123),
  });

  const initialSeats = tm.initializeField({ p1Name: 'You', p2Name: 'Partner' });
  assert.equal(initialSeats.length, 5);
  for (const { seatIndex, player } of initialSeats) {
    table.seatPlayer(player, seatIndex);
  }

  // Verify 3 distinct rich opponents from the 50-opponent catalog were seated
  const rich = table.getRichOpponents();
  assert.equal(rich.length, 3);
  assert.equal(new Set(rich.map((r) => r.opponentId)).size, 3);

  // Simulate eliminating all 3 rich opponents while both conspirators survive
  for (const r of rich) r.stack = 0;
  table.handSummary = {
    handNumber: 1,
    showdown: true,
    busted: rich.map((r) => ({
      id: r.id,
      name: r.name,
      isHuman: false,
      team: 'rich',
      opponentId: r.opponentId,
      bountyAmount: 0,
      startingStack: 3000,
      eliminatedByIds: ['p1'],
    })),
  };

  const outcome = tm.onHandComplete(table);
  assert.equal(outcome.finished, true);
  assert.equal(outcome.swept, true);
  assert.equal(outcome.teamWon, true);
  assert.equal(outcome.bestPlace, 1);

  const expectedPool = computePayoutSchedule(ev).reduce((a, b) => a + b, 0);
  assert.equal(outcome.payout, expectedPool, 'Sweep must award 100% of Top-2 prize pool');
});

test('Bounty KO event awards instant cash bounties when conspirators bust rich opponents', async () => {
  const { opponents } = await loadOpponentCatalog();
  const ev = EVENT_CATALOG.bounty_vc_hunt; // $1,500 bounty per KO
  const tm = new TournamentManager(ev, { rng: makeSeededRng(55), opponentCatalog: opponents });
  const table = new PokerTable({ maxSeats: 5, smallBlind: 25, bigBlind: 50, rng: makeSeededRng(55) });

  for (const { seatIndex, player } of tm.initializeField({ p1Name: 'You', p2Name: 'Partner' })) {
    table.seatPlayer(player, seatIndex);
  }

  const rich = table.getRichOpponents();
  const target = rich[0];
  target.stack = 0;

  table.handSummary = {
    handNumber: 1,
    showdown: true,
    busted: [
      {
        id: target.id,
        name: target.name,
        isHuman: false,
        team: 'rich',
        opponentId: target.opponentId,
        bountyAmount: ev.bountyPerPlayer,
        startingStack: 4000,
        eliminatedByIds: ['p2'],
      },
    ],
  };

  const res = tm.onHandComplete(table);
  assert.equal(res.finished, false);
  assert.equal(res.bountiesWon, ev.bountyPerPlayer);
  assert.equal(res.knockouts, 1);
  assert.deepEqual(res.feltedOpponentIds, [target.opponentId]);
});

test('Anytime JSON export/import round-trips live mid-hand state and NEVER includes API keys', async () => {
  const { opponents } = await loadOpponentCatalog();
  const state = createInitialCareerState({ p1Name: 'Pia', p2Name: 'Alex' });
  state.apiKey = 'sk-should-be-stripped'; // ensure export strips accidental secret fields

  const ev = EVENT_CATALOG.cash_country_club;
  const table = new PokerTable({ maxSeats: 5, smallBlind: ev.smallBlind, bigBlind: ev.bigBlind, chipUnit: ev.chipUnit, rng: makeSeededRng(9) });
  table.seatPlayer({ id: 'p1', name: 'Pia', isHuman: true, team: 'conspiracy', stack: 100000 }, 0);
  table.seatPlayer({ id: 'p2', name: 'Alex', isHuman: true, team: 'conspiracy', stack: 100000 }, 2);
  table.seatPlayer({ id: 'r1', name: opponents[0].name, isHuman: false, team: 'rich', opponentId: opponents[0].id, stack: 100000 }, 1);
  table.startHand();

  const activeSession = {
    version: 1,
    event: ev,
    perSeatBuyIn: 100000,
    totalBuyInCents: 200000,
    table: table.serialize(),
  };

  const json = exportSaveBundle(state, activeSession);
  assert.equal(json.includes('sk-should-be-stripped'), false, 'Exported save must never leak API keys');

  const restored = parseImportedSave(json);
  assert.equal(restored.careerState.teamNames.p1, 'Pia');
  assert.equal(restored.careerState.bankroll, 1000000);
  assert.equal(restored.activeSession.table.inHand, true);
  assert.equal(restored.activeSession.table.seats[0].holeCards.length, 2);
  assert.equal(restored.activeSession.table.seats[2].holeCards.length, 2);
});
