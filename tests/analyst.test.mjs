import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONSPIRACY_COACH_SYSTEM_PROMPT,
  buildAnalystContext,
  computePostflopPosition,
  computeSeatPositions,
  formatContextBriefing,
  generateOfflineAnalysis,
  parseStreamingContent,
} from '../src/ai/analyst.js';
import {
  getLLMConnectionLabel,
  isLLMConfigured,
  streamLLMChatCompletion,
} from '../src/ai/banter.js';
import { TableHUD } from '../src/ai/hud.js';

function makeFiveMaxConspiracySnapshot(overrides = {}) {
  // 5-max: Seat 0 = You (p1, CO), Seat 1 = Rich1 (BTN), Seat 2 = Partner (p2, SB), Seat 3 = Rich2 (BB), Seat 4 = Rich3 (UTG)
  return {
    handNumber: 7,
    inHand: true,
    street: 'flop',
    maxSeats: 5,
    smallBlind: 500,
    bigBlind: 1000,
    ante: 0,
    dealerSeat: 1,
    sbSeat: 2,
    bbSeat: 3,
    actionSeat: 0,
    currentBet: 4000,
    minRaiseIncrement: 4000,
    totalPot: 12000,
    board: ['Ks', '9s', '2d'],
    seats: [
      {
        id: 'p1',
        name: 'You',
        isHuman: true,
        team: 'conspiracy',
        inCurrentHand: true,
        folded: false,
        allIn: false,
        stack: 96000,
        streetBet: 0,
        holeCards: ['As', '7s'],
      },
      {
        id: 'rich_1',
        name: 'Preston Sterling III',
        isHuman: false,
        team: 'rich',
        inCurrentHand: true,
        folded: false,
        allIn: false,
        stack: 48000,
        streetBet: 4000,
        bountyAmount: 25000,
        holeCards: ['Kh', 'Qd'], // MUST NEVER leak while inHand!
        archetypeId: 'vip_whale',
      },
      {
        id: 'p2',
        name: 'Partner',
        isHuman: true,
        team: 'conspiracy',
        inCurrentHand: true,
        folded: false,
        allIn: false,
        stack: 102000,
        streetBet: 0,
        holeCards: ['Qs', '4s'],
      },
      {
        id: 'rich_2',
        name: 'Sloane Vance',
        isHuman: false,
        team: 'rich',
        inCurrentHand: true,
        folded: true,
        allIn: false,
        stack: 80000,
        streetBet: 0,
        bountyAmount: 25000,
        holeCards: ['Jh', 'Tc'],
        archetypeId: 'nit',
      },
      {
        id: 'rich_3',
        name: 'Chadwick Mercer',
        isHuman: false,
        team: 'rich',
        inCurrentHand: true,
        folded: true,
        allIn: false,
        stack: 90000,
        streetBet: 0,
        bountyAmount: 25000,
        holeCards: ['8c', '5h'],
        archetypeId: 'maniac',
      },
    ],
    actionLog: [
      { street: 'preflop', kind: 'action', text: 'You raise to $30' },
      { street: 'preflop', kind: 'action', text: 'Preston Sterling III calls $30' },
      { street: 'preflop', kind: 'action', text: 'Partner calls $25' },
      { street: 'flop', kind: 'street', text: '--- FLOP: K♠ 9♠ 2♦ ---' },
      { street: 'flop', kind: 'action', text: 'Partner checks' },
      { street: 'flop', kind: 'action', text: 'Preston Sterling III bets $40' },
    ],
    handSummary: null,
    ...overrides,
  };
}

test('5-max seat positions and postflop acting order identify positional geometry accurately', () => {
  const snap = makeFiveMaxConspiracySnapshot();
  const posMap = computeSeatPositions(snap);
  assert.equal(posMap.get(1), 'BTN');
  assert.equal(posMap.get(2), 'SB');
  assert.equal(posMap.get(3), 'BB');
  assert.equal(posMap.get(4), 'UTG');
  assert.equal(posMap.get(0), 'CO');

  // Postflop order left of BTN (seat 1): seat 2 (Partner), seat 0 (You), seat 1 (Preston)
  const pfYou = computePostflopPosition(snap, 0);
  assert.equal(pfYou.status, 'MIXED');
  assert.deepEqual(pfYou.actingOrder, ['Partner', 'You', 'Preston Sterling III']);
});

test('buildAnalystContext reveals BOTH AR conspirator hands, computes dead flush outs, and NEVER leaks hidden rich cards', () => {
  const snap = makeFiveMaxConspiracySnapshot();
  const hud = new TableHUD();
  const ctx = buildAnalystContext({
    snapshot: snap,
    hud,
    event: {
      name: 'Yacht Club Bounty KO',
      venue: 'St. Barths Marina',
      format: 'bounty',
      bountyPerPlayer: 25000,
    },
    tournamentInfo: {
      blinds: { level: 3, sb: 500, bb: 1000, ante: 100, handsUntilNext: 4 },
      remaining: 5,
      richRemaining: 3,
      totalEntrants: 5,
      paidPlaces: 2,
      inTheMoney: false,
      nearBubble: false,
      isFinalTable: true,
      isBounty: true,
      bountyPerPlayer: 25000,
      teamBountiesWon: 0,
      p1Rank: 2,
      p2Rank: 1,
    },
    legalActions: {
      canFold: true,
      canCheck: false,
      canBet: false,
      canRaise: true,
      callAmount: 4000,
      minRaiseTo: 8000,
      maxRaiseTo: 96000,
    },
    actingPlayerId: 'p1',
    myPlayerId: 'p1',
    playMode: 'solo',
    isCash: false,
    showArchetypeHints: true,
    formatAmount: (n) => `$${(n / 100).toFixed(0)}`,
    formatMoney: (n) => `$${(n / 100).toFixed(0)}`,
  });

  // Both conspirators' AR cards visible
  assert.deepEqual(ctx.hero.cards, ['A♠', '7♠']);
  assert.deepEqual(ctx.partner.cards, ['Q♠', '4♠']);
  assert.equal(ctx.arIntel.unseenCardsCount, 45); // 52 - 3 board - 4 team cards

  // Exact dead-out adjustment: Partner holds Q♠ 4♠ -> 7 live spade outs instead of 9
  assert.ok(
    ctx.arIntel.deadOutNotes.some((n) => n.includes('7 live ♠ outs')),
    `Expected 7 live spade outs note, got: ${JSON.stringify(ctx.arIntel.deadOutNotes)}`
  );

  // Exact pot odds: 4000 / (12000 + 4000) = 25.0%
  assert.equal(ctx.math.potOddsPct, 25);
  assert.equal(ctx.math.effectiveStack, 48000);
  assert.equal(ctx.math.coverableBounties.length, 1);
  assert.equal(ctx.math.coverableBounties[0].name, 'Preston Sterling III');

  // Strict spoiler-free check: Preston's K♥ Q♦ must NEVER appear in context or briefing
  const briefing = formatContextBriefing(ctx);
  assert.match(briefing, /AUTOMATIC 1st & 2nd SWEEP/);
  assert.match(briefing, /7 live ♠ outs/);
  assert.match(briefing, /Preston Sterling III/);
  assert.equal(briefing.includes('K♥'), false);
  assert.equal(briefing.includes('Q♦'), false);
  assert.equal(JSON.stringify(ctx).includes('Kh'), false);
  assert.equal(JSON.stringify(ctx).includes('Qd'), false);
});

test('AR intel detects set-mining dead outs, folded-partner nut blockers, and conspirators-only pots', () => {
  // Scenario A: You have 6♠ 6♦, Partner (folded) holds 6♥ A♥ on 3-heart flop
  const snapA = makeFiveMaxConspiracySnapshot({
    board: ['Kh', '9h', '4h'],
    seats: makeFiveMaxConspiracySnapshot().seats.map((s) => {
      if (s.id === 'p1') return { ...s, holeCards: ['6s', '6d'] };
      if (s.id === 'p2') return { ...s, folded: true, holeCards: ['6h', 'Ah'] };
      return s;
    }),
  });
  const ctxA = buildAnalystContext({
    snapshot: snapA,
    hud: new TableHUD(),
    event: { name: 'Country Club Cash', format: 'cash', rakePercent: 0.05, rakeCap: 500 },
    isCash: true,
    actingPlayerId: 'p1',
  });
  assert.ok(ctxA.arIntel.deadOutNotes.some((n) => n.includes('cuts You\'s pocket 6s set outs from 2 to 1')));
  assert.ok(ctxA.arIntel.blockerNotes.some((n) => n.includes('NO rich opponent can have the nut hearts flush')));

  // Scenario B: All rich opponents folded -> conspirators-only cash pot warns against paying rake
  const snapB = makeFiveMaxConspiracySnapshot({
    seats: makeFiveMaxConspiracySnapshot().seats.map((s) =>
      s.team === 'rich' ? { ...s, folded: true } : s
    ),
  });
  const ctxB = buildAnalystContext({
    snapshot: snapB,
    hud: new TableHUD(),
    event: { name: 'Country Club Cash', format: 'cash', rakePercent: 0.05, rakeCap: 500 },
    isCash: true,
    actingPlayerId: 'p1',
  });
  assert.equal(ctxB.arIntel.conspiratorsOnlyInPot, true);
  const offlineReply = generateOfflineAnalysis(ctxB, 'Analyze this spot');
  assert.match(offlineReply, /rake/i);
});

test('CONSPIRACY_COACH_SYSTEM_PROMPT encodes all unique Hold-em Conspiracy considerations', () => {
  assert.match(CONSPIRACY_COACH_SYSTEM_PROMPT, /shared/i);
  assert.match(CONSPIRACY_COACH_SYSTEM_PROMPT, /AR Glasses/i);
  assert.match(CONSPIRACY_COACH_SYSTEM_PROMPT, /dead outs/i);
  assert.match(CONSPIRACY_COACH_SYSTEM_PROMPT, /Conspirators-Only Pots/i);
  assert.match(CONSPIRACY_COACH_SYSTEM_PROMPT, /Sweep/i);
  assert.match(CONSPIRACY_COACH_SYSTEM_PROMPT, /Bounty/i);
});

test('Offline coach answers AR intel, team coordination, and pot odds questions accurately', () => {
  const snap = makeFiveMaxConspiracySnapshot();
  const ctx = buildAnalystContext({
    snapshot: snap,
    hud: new TableHUD(),
    event: { name: 'Yacht Club Bounty KO', format: 'bounty', bountyPerPlayer: 25000 },
    legalActions: {
      canFold: true,
      canCheck: false,
      canBet: false,
      canRaise: true,
      callAmount: 4000,
      minRaiseTo: 8000,
      maxRaiseTo: 96000,
    },
    actingPlayerId: 'p1',
    formatAmount: (n) => `$${(n / 100).toFixed(0)}`,
    formatMoney: (n) => `$${(n / 100).toFixed(0)}`,
  });

  const arReply = generateOfflineAnalysis(ctx, 'Break down our AR intel and blockers');
  assert.match(arReply, /7 live ♠ outs/);
  assert.match(arReply, /45 cards remaining/);

  const oddsReply = generateOfflineAnalysis(ctx, 'What are the pot odds and bounties?');
  assert.match(oddsReply, /25%/);
  assert.match(oddsReply, /Preston Sterling III/);

  const analyzeReply = generateOfflineAnalysis(
    ctx,
    'Analyze this spot for our team and recommend the best play for the acting conspirator (plus any partner coordination).'
  );
  assert.match(analyzeReply, /Offline Lean:/);
  assert.match(analyzeReply, /25%/);
});

test('Shared LLM streaming client handles SSE chunks, reasoning tags, and non-streaming JSON using same settings', async () => {
  const sharedSettings = {
    provider: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'gemma-4',
    apiKey: '',
    frequency: 'normal',
    coachMaxTokens: 550,
  };
  assert.equal(isLLMConfigured(sharedSettings), true);
  assert.equal(getLLMConnectionLabel(sharedSettings), 'localhost:11434 · gemma-4');

  // Verify SSE streaming with reasoning_content + content chunks
  const encoder = new TextEncoder();
  const sseChunks = [
    `data: ${JSON.stringify({ model: 'gemma-4', choices: [{ delta: { reasoning_content: 'counting live spades...' } }] })}\n\n`,
    `data: ${JSON.stringify({ model: 'gemma-4', choices: [{ delta: { content: '**You: Call** ' } }] })}\n\n`,
    `data: ${JSON.stringify({ model: 'gemma-4', choices: [{ delta: { content: 'with 7 live spade outs.' } }] })}\n\n`,
    'data: [DONE]\n\n',
  ];

  const mockSSEFetch = async (url, init) => {
    assert.equal(url, 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.headers.Authorization, undefined);
    const body = JSON.parse(init.body);
    assert.equal(body.stream, true);
    assert.equal(body.model, 'gemma-4');
    assert.equal(body.max_tokens, 550);

    const stream = new ReadableStream({
      start(controller) {
        for (const c of sseChunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
  };

  let sawReasoning = false;
  let streamedText = '';
  const result = await streamLLMChatCompletion({
    settings: sharedSettings,
    messages: [{ role: 'user', content: 'Analyze spot' }],
    maxTokens: sharedSettings.coachMaxTokens,
    fetchImpl: mockSSEFetch,
    onDelta: ({ content, reasoning }) => {
      if (reasoning) sawReasoning = true;
      if (content) streamedText += content;
    },
  });

  assert.equal(sawReasoning, true);
  assert.equal(streamedText, '**You: Call** with 7 live spade outs.');
  assert.equal(result.content, '**You: Call** with 7 live spade outs.');

  // Verify parseStreamingContent strips <thought> and <think> tags
  assert.deepEqual(parseStreamingContent('<thought>checking AR blockers...'), {
    visible: '',
    isThinking: true,
  });
  assert.deepEqual(parseStreamingContent('<think>ok</think>\n**You: Raise** to isolate.'), {
    visible: '**You: Raise** to isolate.',
    isThinking: false,
  });
});
