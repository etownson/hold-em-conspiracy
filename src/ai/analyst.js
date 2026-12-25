import { ARCHETYPES } from './archetypes.js';
import { formatCard, parseCard, SUIT_NAMES, SUIT_SYMBOLS } from '../engine/cards.js';
import { analyzePostflopHand, describeConspiratorHand, preflopStrength } from '../engine/equity.js';
import { FORMAT_META } from '../career/events.js';

/**
 * Hold-em Conspiracy — AR Glasses AI Poker Coach & Context Engine.
 *
 * Uses the EXACT SAME shared LLM configuration as Opponent Chat (`src/ai/banter.js`).
 * Pre-computes spoiler-free dual-conspirator AR intel (4 known team cards, dead outs,
 * combined blockers, conspirator-only pot detection, postflop sandwiches, bounty coverage,
 * and automatic 1st+2nd Sweep telemetry) while NEVER leaking hidden rich opponent hole cards.
 */

/**
 * Compute standard Hold'em position labels (BTN, SB, BB, UTG, CO, etc.)
 * clockwise starting from the dealer button for all players dealt into the hand.
 */
export function computeSeatPositions(snapshot) {
  const maxSeats = snapshot.maxSeats || snapshot.seats.length;
  const dealerSeat = snapshot.dealerSeat;
  const dealtSeats = [];

  if (dealerSeat >= 0) {
    for (let offset = 0; offset < maxSeats; offset++) {
      const idx = (dealerSeat + offset) % maxSeats;
      const p = snapshot.seats[idx];
      if (p && p.inCurrentHand) {
        dealtSeats.push(idx);
      }
    }
  }

  const posMap = new Map();
  const n = dealtSeats.length;
  if (n === 0) return posMap;

  if (n === 2) {
    posMap.set(dealtSeats[0], 'BTN/SB');
    posMap.set(dealtSeats[1], 'BB');
    return posMap;
  }

  const labelsByCount = {
    3: ['BTN', 'SB', 'BB'],
    4: ['BTN', 'SB', 'BB', 'UTG'],
    5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
    6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  };

  const labels = labelsByCount[n];
  for (let i = 0; i < n; i++) {
    if (labels) {
      posMap.set(dealtSeats[i], labels[i]);
    } else if (i === 0) {
      posMap.set(dealtSeats[i], 'BTN');
    } else if (i === 1) {
      posMap.set(dealtSeats[i], 'SB');
    } else if (i === 2) {
      posMap.set(dealtSeats[i], 'BB');
    } else if (i === n - 1) {
      posMap.set(dealtSeats[i], 'CO');
    } else {
      posMap.set(dealtSeats[i], `MP${i - 2}`);
    }
  }

  return posMap;
}

/**
 * Determine a conspirator's postflop acting order relative to all active (non-folded) players.
 * Postflop action always starts at the first active seat left of BTN and ends with BTN (IP).
 */
export function computePostflopPosition(snapshot, seatIndex) {
  const maxSeats = snapshot.maxSeats || snapshot.seats.length;
  const dealerSeat = snapshot.dealerSeat;
  if (dealerSeat < 0 || seatIndex < 0) {
    return {
      status: 'unknown',
      label: 'Unknown',
      actingOrder: [],
      actingOrderDetailed: [],
      heroActsIndex: -1,
      inPositionOver: [],
      outOfPositionTo: [],
    };
  }

  const order = [];
  for (let offset = 1; offset <= maxSeats; offset++) {
    const idx = (dealerSeat + offset) % maxSeats;
    const p = snapshot.seats[idx];
    if (p && p.inCurrentHand && !p.folded) {
      order.push({ seatIndex: idx, id: p.id, name: p.name, team: p.team || (p.isHuman ? 'conspiracy' : 'rich') });
    }
  }

  const heroOrderIdx = order.findIndex((o) => o.seatIndex === seatIndex);
  if (heroOrderIdx === -1) {
    return {
      status: 'folded',
      label: 'Folded',
      actingOrder: order.map((o) => o.name),
      actingOrderDetailed: order,
      heroActsIndex: -1,
      inPositionOver: [],
      outOfPositionTo: [],
    };
  }

  const inPositionOver = order.slice(0, heroOrderIdx).map((o) => o.name);
  const outOfPositionTo = order.slice(heroOrderIdx + 1).map((o) => o.name);

  let status = 'IP';
  let label = 'In Position (acts last postflop)';
  if (order.length <= 1) {
    status = 'uncontested';
    label = 'Uncontested';
  } else if (inPositionOver.length === 0) {
    status = 'OOP';
    label = `Out of Position (acts first postflop before ${outOfPositionTo.join(', ')})`;
  } else if (outOfPositionTo.length > 0) {
    status = 'MIXED';
    label = `Sandwiched (IP vs ${inPositionOver.join(', ')}; OOP vs ${outOfPositionTo.join(', ')})`;
  } else {
    status = 'IP';
    label = `In Position (acts last postflop after ${inPositionOver.join(', ')})`;
  }

  return {
    status,
    label,
    actingOrder: order.map((o) => o.name),
    actingOrderDetailed: order,
    heroActsIndex: heroOrderIdx,
    inPositionOver,
    outOfPositionTo,
  };
}

function buildHandAnalysis(player, board, street) {
  if (!player || !player.holeCards || player.holeCards.length !== 2) return null;
  if (board.length >= 3) {
    const pf = analyzePostflopHand(player.holeCards, board);
    const draws = [];
    if (pf.draws?.nutFlushDraw) draws.push('Nut Flush Draw');
    else if (pf.draws?.flushDraw) draws.push('Flush Draw');
    if (pf.draws?.oesd) draws.push('Open-Ended Straight Draw');
    else if (pf.draws?.gutshot) draws.push('Gutshot Straight Draw');
    if (pf.draws?.overcards >= 2) draws.push('Two Overcards');
    else if (pf.draws?.overcards === 1) draws.push('One Overcard');
    return {
      street,
      madeHand: pf.evaluated.label || pf.evaluated.shortLabel,
      shortLabel: describeConspiratorHand(player.holeCards, board),
      tier: pf.pairTier || pf.evaluated.categoryName,
      strengthScore: Number((pf.effectiveStrength ?? pf.madeStrength ?? 0.5).toFixed(2)),
      draws,
      rawDraws: pf.draws,
      boardTexture: {
        wetness: Number(pf.texture.wetness.toFixed(2)),
        isPaired: pf.texture.isPaired,
        isMonotone: pf.texture.isMonotone,
        flushDrawPossible: pf.texture.flushDrawPossible,
        fourFlushOnBoard: pf.texture.fourFlushOnBoard,
        straightPossible: pf.texture.straightPossible,
      },
    };
  }
  const score = preflopStrength(player.holeCards);
  return {
    street: 'preflop',
    shortLabel: describeConspiratorHand(player.holeCards, board),
    strengthScore: Number(score.toFixed(2)),
    draws: [],
  };
}

/**
 * Compute exact AR Glasses shared-card intel: dead outs, adjusted flush draw counts,
 * combined 4-card nut blockers, conspirators-only pots, and positional sandwiches.
 */
export function analyzeARSharedIntel({
  snapshot,
  activeHero,
  partner,
  activeRichOpponents,
  postflopOrderDetailed = [],
}) {
  const board = snapshot.board || [];
  const heroHole = activeHero?.holeCards?.length === 2 ? activeHero.holeCards : [];
  const partnerHole = partner?.holeCards?.length === 2 ? partner.holeCards : [];
  const knownTeamCodes = [...heroHole, ...partnerHole];
  const unseenCardsCount = Math.max(1, 52 - board.length - knownTeamCodes.length);

  const notes = [];
  const deadOutNotes = [];
  const blockerNotes = [];

  const parsedHero = heroHole.map(parseCard);
  const parsedPartner = partnerHole.map(parseCard);
  const parsedBoard = board.map(parseCard);

  // 1. Shared rank / set-mining dead outs between activeHero and partner
  if (parsedHero.length === 2 && parsedPartner.length === 2) {
    const heroIsPair = parsedHero[0].value === parsedHero[1].value;
    if (heroIsPair) {
      const rank = parsedHero[0].rank;
      const partnerMatches = parsedPartner.filter((c) => c.rank === rank);
      const boardMatches = parsedBoard.filter((c) => c.rank === rank);
      if (partnerMatches.length > 0 && boardMatches.length === 0) {
        const remainingSetOuts = Math.max(0, 2 - partnerMatches.length);
        const msg = `${partner.name} holds ${partnerMatches.map((c) => formatCard(c.code)).join(' ')} — cuts ${activeHero.name}'s pocket ${rank}s set outs from 2 to ${remainingSetOuts}!`;
        deadOutNotes.push(msg);
        notes.push(msg);
      }
    } else {
      for (const hc of parsedHero) {
        const partnerMatches = parsedPartner.filter((c) => c.rank === hc.rank);
        if (partnerMatches.length > 0) {
          const msg = `${partner.name} holds ${partnerMatches.map((c) => formatCard(c.code)).join(' ')} — removes ${partnerMatches.length} of ${activeHero.name}'s ${hc.rank === 'T' ? '10' : hc.rank} outs.`;
          deadOutNotes.push(msg);
          notes.push(msg);
        }
      }
    }
  }

  // 2. Exact flush-draw dead outs adjusted for Partner's 2 AR cards (flop/turn)
  const checkFlushDrawDeadOuts = (subject, subjectParsed, other, otherParsed) => {
    if (!subject || subject.folded || subjectParsed.length !== 2 || parsedBoard.length < 3 || parsedBoard.length >= 5) {
      return;
    }
    const all = [...subjectParsed, ...parsedBoard];
    const suitCounts = {};
    for (const c of all) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
    for (const [suit, count] of Object.entries(suitCounts)) {
      if (count === 4 && subjectParsed.some((h) => h.suit === suit)) {
        const deadInPartner = otherParsed.filter((c) => c.suit === suit);
        const liveOuts = Math.max(0, 9 - deadInPartner.length);
        const hitNextPct = ((liveOuts / unseenCardsCount) * 100).toFixed(1);
        const sym = SUIT_SYMBOLS[suit];
        const suitName = SUIT_NAMES[suit];
        if (deadInPartner.length > 0) {
          const msg = `${subject.name}'s ${suitName} flush draw loses ${deadInPartner.length} out${deadInPartner.length > 1 ? 's' : ''} to ${other.name}'s ${deadInPartner.map((c) => formatCard(c.code)).join(' ')} → only ${liveOuts} live ${sym} outs (${hitNextPct}% next card in ${unseenCardsCount} unseen).`;
          deadOutNotes.push(msg);
          notes.push(msg);
        } else if (otherParsed.length === 2) {
          const msg = `${other.name} holds 0 ${suitName} — all 9 ${sym} outs are LIVE for ${subject.name} (${hitNextPct}% next card in ${unseenCardsCount} unseen).`;
          notes.push(msg);
        }
      }
    }
  };

  checkFlushDrawDeadOuts(activeHero, parsedHero, partner, parsedPartner);
  if (partner && !partner.folded) {
    checkFlushDrawDeadOuts(partner, parsedPartner, activeHero, parsedHero);
  }

  // 3. Combined 4-card flush nut blockers on 3+ flush boards (even if partner folded!)
  if (parsedBoard.length >= 3) {
    const boardSuits = {};
    for (const c of parsedBoard) boardSuits[c.suit] = (boardSuits[c.suit] || 0) + 1;
    for (const [suit, count] of Object.entries(boardSuits)) {
      if (count >= 3) {
        const teamSuitCards = [
          ...parsedHero.filter((c) => c.suit === suit).map((c) => ({ ...c, owner: activeHero.name, folded: activeHero.folded })),
          ...parsedPartner.filter((c) => c.suit === suit).map((c) => ({ ...c, owner: partner.name, folded: partner.folded })),
        ];
        const aceBlocker = teamSuitCards.find((c) => c.value === 14);
        const kingBlocker = teamSuitCards.find((c) => c.value === 13);
        if (aceBlocker) {
          const msg = `Team AR Blocker: ${aceBlocker.owner}${aceBlocker.folded ? ' (folded)' : ''} holds ${formatCard(aceBlocker.code)} — NO rich opponent can have the nut ${SUIT_NAMES[suit].toLowerCase()} flush.`;
          blockerNotes.push(msg);
          notes.push(msg);
        } else if (kingBlocker) {
          const msg = `Team AR Blocker: ${kingBlocker.owner}${kingBlocker.folded ? ' (folded)' : ''} holds ${formatCard(kingBlocker.code)} — blocks second-nut ${SUIT_NAMES[suit].toLowerCase()} flush.`;
          blockerNotes.push(msg);
          notes.push(msg);
        }
      }
    }
  }

  // 4. Conspirators-only pot & positional sandwich detection
  const partnerStillInPot = Boolean(partner && partner.inCurrentHand && !partner.folded);
  const heroStillInPot = Boolean(activeHero && activeHero.inCurrentHand && !activeHero.folded);
  const bothConspiratorsActive = heroStillInPot && partnerStillInPot;
  const conspiratorsOnlyInPot = snapshot.inHand && activeRichOpponents.length === 0 && (heroStillInPot || partnerStillInPot);

  const sandwichedRichNames = [];
  if (bothConspiratorsActive && postflopOrderDetailed.length >= 3) {
    const idx1 = postflopOrderDetailed.findIndex((o) => o.id === activeHero.id);
    const idx2 = postflopOrderDetailed.findIndex((o) => o.id === partner.id);
    if (idx1 !== -1 && idx2 !== -1) {
      const lo = Math.min(idx1, idx2);
      const hi = Math.max(idx1, idx2);
      for (let i = lo + 1; i < hi; i++) {
        if (postflopOrderDetailed[i].team === 'rich') {
          sandwichedRichNames.push(postflopOrderDetailed[i].name);
        }
      }
    }
  }

  if (conspiratorsOnlyInPot && bothConspiratorsActive) {
    notes.push(
      'ALL RICH OPPONENTS FOLDED — only the two conspirators remain! Chips between you are zero-sum (avoid paying cash-game rake or risking a tournament bustout).'
    );
  } else if (sandwichedRichNames.length > 0) {
    const verb = sandwichedRichNames.length === 1 ? 'acts' : 'act';
    notes.push(
      `Positional Sandwich: ${sandwichedRichNames.join(', ')} ${verb} between ${activeHero.name} and ${partner.name} postflop — prime whipsaw / squeeze / trap geometry.`
    );
  }

  return {
    allFourTeamCards: knownTeamCodes.map(formatCard),
    unseenCardsCount,
    deadOutNotes,
    blockerNotes,
    partnerStillInPot,
    bothConspiratorsActive,
    conspiratorsOnlyInPot,
    sandwichedRichNames,
    notes,
  };
}

/**
 * Build a spoiler-free structured poker context for Hold-em Conspiracy.
 * Shows BOTH conspirators' hole cards via AR Glasses; NEVER includes hidden rich opponent hole cards
 * while a hand is still in progress.
 */
export function buildAnalystContext({
  snapshot,
  hud,
  event,
  tournamentInfo = null,
  legalActions = null,
  actingPlayerId = null,
  myPlayerId = 'p1',
  playMode = 'solo', // 'solo' | 'coop_host' | 'coop_partner'
  isCash = false,
  showArchetypeHints = false,
  formatAmount = (n) => String(Math.round(n)),
  formatMoney = (n) => `$${(n / 100).toFixed(0)}`,
}) {
  const posMap = computeSeatPositions(snapshot);

  const p1SeatIdx = snapshot.seats.findIndex((s) => s && s.id === 'p1');
  const p2SeatIdx = snapshot.seats.findIndex((s) => s && s.id === 'p2');

  // Decide which conspirator is the focus ("activeHero"):
  // 1. Explicit actingPlayerId (if currently a conspirator's turn to act)
  // 2. Otherwise the currently acting table seat if it's a conspirator
  // 3. Otherwise the local seat (`myPlayerId`), falling back to whichever conspirator is still seated
  let focusId = actingPlayerId;
  if (!focusId && snapshot.inHand && snapshot.actionSeat >= 0) {
    const actor = snapshot.seats[snapshot.actionSeat];
    if (actor && actor.team === 'conspiracy') {
      focusId = actor.id;
    }
  }
  if (!focusId) {
    focusId = myPlayerId === 'p2' && p2SeatIdx >= 0 ? 'p2' : p1SeatIdx >= 0 ? 'p1' : 'p2';
  }

  const activeHeroSeatIdx = focusId === 'p2' ? p2SeatIdx : p1SeatIdx;
  const partnerSeatIdx = focusId === 'p2' ? p1SeatIdx : p2SeatIdx;
  const activeHero = activeHeroSeatIdx >= 0 ? snapshot.seats[activeHeroSeatIdx] : null;
  const partner = partnerSeatIdx >= 0 ? snapshot.seats[partnerSeatIdx] : null;

  const heroPostflopPos = computePostflopPosition(snapshot, activeHeroSeatIdx);
  const partnerPostflopPos = computePostflopPosition(snapshot, partnerSeatIdx);

  const boardCards = (snapshot.board || []).map(formatCard);

  const buildConspiratorSummary = (player, seatIdx, pfPos, isFocus) => {
    if (!player) return null;
    const isTurn = Boolean(snapshot.inHand && snapshot.actionSeat === seatIdx);
    return {
      id: player.id,
      name: player.name,
      seatIndex: seatIdx,
      position: posMap.get(seatIdx) || '?',
      cards: (player.holeCards || []).map(formatCard),
      stack: player.stack,
      stackFormatted: formatAmount(player.stack),
      stackBB: snapshot.bigBlind > 0 ? Number((player.stack / snapshot.bigBlind).toFixed(1)) : 0,
      streetBet: player.streetBet,
      streetBetFormatted: formatAmount(player.streetBet),
      inCurrentHand: Boolean(player.inCurrentHand),
      folded: Boolean(player.folded),
      allIn: Boolean(player.allIn),
      status: !player.inCurrentHand
        ? 'not-dealt'
        : player.folded
          ? 'folded'
          : player.allIn
            ? 'all-in'
            : 'active',
      isTurn,
      isFocus,
      isLocalSeat: player.id === myPlayerId,
      postflopPosition: pfPos,
      handAnalysis: buildHandAnalysis(player, snapshot.board || [], snapshot.street),
    };
  };

  const heroObj = buildConspiratorSummary(activeHero, activeHeroSeatIdx, heroPostflopPos, true);
  const partnerObj = buildConspiratorSummary(partner, partnerSeatIdx, partnerPostflopPos, false);

  // Rich opponents (NEVER include holeCards while inHand!)
  const activeRichOpponents = [];
  const allRichOpponents = [];
  for (let i = 0; i < snapshot.seats.length; i++) {
    const p = snapshot.seats[i];
    if (!p || p.team !== 'rich' || !p.inCurrentHand) continue;
    const read = hud ? hud.getPlayerRead(p.id) : null;
    const revealArch = Boolean(showArchetypeHints || (read && read.hands >= 12));
    const arch = revealArch && p.archetypeId ? ARCHETYPES[p.archetypeId] : null;
    const opp = {
      id: p.id,
      name: p.name,
      title: p.title || '',
      netWorthLabel: p.netWorthLabel || '',
      seatIndex: i,
      position: posMap.get(i) || '?',
      stack: p.stack,
      stackFormatted: formatAmount(p.stack),
      stackBB: snapshot.bigBlind > 0 ? Number((p.stack / snapshot.bigBlind).toFixed(1)) : 0,
      streetBet: p.streetBet,
      streetBetFormatted: formatAmount(p.streetBet),
      folded: Boolean(p.folded),
      allIn: Boolean(p.allIn),
      status: p.folded ? 'folded' : p.allIn ? 'all-in' : 'active',
      bountyAmount: p.bountyAmount || 0,
      bountyFormatted: p.bountyAmount ? formatMoney(p.bountyAmount) : null,
      coveredByHero: Boolean(activeHero && activeHero.stack + activeHero.streetBet >= p.stack + p.streetBet),
      coveredByPartner: Boolean(partner && partner.stack + partner.streetBet >= p.stack + p.streetBet),
      hud: read
        ? {
            hands: read.hands,
            vpip: read.vpip,
            pfr: read.pfr,
            threeBet: read.threeBet,
            af: read.af,
            readLabel: read.readLabel,
          }
        : null,
      archetypeHint: arch ? `${arch.name} (${arch.shortTag})` : null,
      exploitTip: arch ? arch.exploitTip : null,
    };
    allRichOpponents.push(opp);
    if (!p.folded) activeRichOpponents.push(opp);
  }

  // AR Glasses Shared Intel
  const arIntel = analyzeARSharedIntel({
    snapshot,
    activeHero,
    partner,
    activeRichOpponents,
    postflopOrderDetailed: heroPostflopPos.actingOrderDetailed,
  });

  // Effective stack against active RICH opponents (or partner if conspirators-only)
  const relevantVillains =
    activeRichOpponents.length > 0
      ? activeRichOpponents
      : partner && !partner.folded
        ? [partner]
        : [];
  const maxVillainStackBehind = relevantVillains.length
    ? Math.max(...relevantVillains.map((o) => o.stack))
    : 0;
  const effectiveStack = activeHero ? Math.min(activeHero.stack, maxVillainStackBehind) : 0;
  const pot = snapshot.totalPot || 0;
  const toCall = legalActions?.callAmount || 0;
  const potAfterCall = pot + toCall;
  const potOddsPct = toCall > 0 && potAfterCall > 0 ? Number(((toCall / potAfterCall) * 100).toFixed(1)) : 0;
  const spr = pot > 0 ? Number((effectiveStack / pot).toFixed(2)) : null;
  const impliedOddsRatio = toCall > 0 ? Number((effectiveStack / toCall).toFixed(1)) : null;

  const combinedTeamStack = (activeHero?.stack || 0) + (partner?.stack || 0);
  const conspiratorsAlive = [activeHero, partner].filter((p) => p && p.stack > 0).length;

  const coverableBounties =
    event?.format === 'bounty'
      ? activeRichOpponents
          .filter((o) => o.bountyAmount > 0 && (o.coveredByHero || o.coveredByPartner))
          .map((o) => ({
            name: o.name,
            bountyFormatted: o.bountyFormatted,
            stackFormatted: o.stackFormatted,
            coveredBy: [
              o.coveredByHero && activeHero ? activeHero.name : null,
              o.coveredByPartner && partner ? partner.name : null,
            ].filter(Boolean),
          }))
      : [];

  // Post-hand review data (ONLY populated once hand is over)
  let postHandReview = null;
  if (!snapshot.inHand && snapshot.handSummary) {
    const summary = snapshot.handSummary;
    const revealed = Object.entries(summary.revealedCards || {}).map(([id, info]) => {
      const seat = snapshot.seats.find((s) => s && s.id === id);
      return {
        name: seat ? seat.name : id,
        team: seat?.team || 'rich',
        cards: (info.holeCards || []).map(formatCard),
        hand: info.evaluation?.shortLabel || '',
      };
    });
    const payouts = Object.entries(summary.payouts || {}).map(([id, amt]) => {
      const seat = snapshot.seats.find((s) => s && s.id === id);
      return { name: seat ? seat.name : id, team: seat?.team || 'rich', amount: formatAmount(amt) };
    });
    postHandReview = {
      showdown: Boolean(summary.showdown),
      revealed,
      payouts,
    };
  }

  const formatCode = event?.format || (isCash ? 'cash' : 'sng');
  const formatLabel = FORMAT_META[formatCode]?.label || (isCash ? 'Private Cash' : 'Tournament');

  return {
    handNumber: snapshot.handNumber,
    inHand: snapshot.inHand,
    street: snapshot.street,
    formatCode,
    format: formatLabel,
    isCash,
    isBounty: formatCode === 'bounty',
    eventName: event?.name || "Hold-em Conspiracy 5-Max",
    venueName: event?.venue || '',
    playMode,
    blinds: `${formatAmount(snapshot.smallBlind)} / ${formatAmount(snapshot.bigBlind)}${snapshot.ante ? ` (ante ${formatAmount(snapshot.ante)})` : ''}`,
    bigBlind: snapshot.bigBlind,
    rake: isCash && event?.rakePercent
      ? {
          percent: Math.round(event.rakePercent * 100),
          capFormatted: formatMoney(event.rakeCap || 0),
        }
      : null,
    tournament: tournamentInfo
      ? {
          level: tournamentInfo.blinds?.level ?? tournamentInfo.level ?? 1,
          handsUntilNext: tournamentInfo.blinds?.handsUntilNext ?? null,
          playersRemaining: tournamentInfo.remaining,
          richRemaining: tournamentInfo.richRemaining,
          totalEntrants: tournamentInfo.totalEntrants,
          paidPlaces: tournamentInfo.paidPlaces ?? tournamentInfo.payouts?.length ?? 2,
          inTheMoney: Boolean(tournamentInfo.inTheMoney),
          nearBubble: Boolean(tournamentInfo.nearBubble),
          isFinalTable: Boolean(tournamentInfo.isFinalTable),
          p1Rank: tournamentInfo.p1Rank,
          p2Rank: tournamentInfo.p2Rank,
          conspiratorsAlive,
          isBounty: Boolean(tournamentInfo.isBounty),
          bountyPerPlayerFormatted: tournamentInfo.bountyPerPlayer ? formatMoney(tournamentInfo.bountyPerPlayer) : null,
          teamBountiesWonFormatted: formatMoney(tournamentInfo.teamBountiesWon || 0),
        }
      : null,
    board: boardCards,
    pot,
    potFormatted: formatAmount(pot),
    combinedTeamStack,
    combinedTeamStackFormatted: formatAmount(combinedTeamStack),
    combinedTeamStackBB: snapshot.bigBlind > 0 ? Number((combinedTeamStack / snapshot.bigBlind).toFixed(1)) : 0,
    hero: heroObj,
    partner: partnerObj,
    arIntel,
    math: {
      toCall,
      toCallFormatted: formatAmount(toCall),
      potAfterCall,
      potAfterCallFormatted: formatAmount(potAfterCall),
      potOddsPct,
      effectiveStack,
      effectiveStackFormatted: formatAmount(effectiveStack),
      spr,
      impliedOddsRatio,
      coverableBounties,
      legalOptions: legalActions
        ? {
            canFold: legalActions.canFold,
            canCheck: legalActions.canCheck,
            canCall: !legalActions.canCheck && legalActions.callAmount > 0,
            canBet: legalActions.canBet,
            canRaise: legalActions.canRaise,
            minRaiseToFormatted: formatAmount(legalActions.minRaiseTo),
            maxRaiseToFormatted: formatAmount(legalActions.maxRaiseTo),
          }
        : null,
    },
    activeOpponents: activeRichOpponents,
    foldedOpponents: allRichOpponents.filter((o) => o.folded).map((o) => `${o.name} (${o.position})`),
    actionLog: (snapshot.actionLog || []).map((ev) => ev.text),
    postHandReview,
  };
}

/**
 * Render the structured Hold-em Conspiracy context into a crisp system briefing for the LLM.
 */
export function formatContextBriefing(ctx) {
  const lines = [];
  lines.push(`# Hand #${ctx.handNumber} — ${ctx.eventName} (${ctx.format}${ctx.venueName ? ` · ${ctx.venueName}` : ''})`);
  lines.push(`- Status: ${ctx.inHand ? `LIVE (${ctx.street.toUpperCase()})` : 'HAND COMPLETE (Post-Hand Review)'}`);
  lines.push(
    `- Play Mode: ${
      ctx.playMode === 'coop_host'
        ? 'Online Co-op (Host — Seat 1, coordinating on voice with Partner)'
        : ctx.playMode === 'coop_partner'
          ? 'Online Co-op (Partner — Seat 3, coordinating on voice with Host)'
          : 'Solo Mode (controlling both conspirator seats)'
    }`
  );
  lines.push(`- Blinds: ${ctx.blinds}${ctx.rake ? ` | Rake: ${ctx.rake.percent}% (cap ${ctx.rake.capFormatted}, No Flop No Drop)` : ''}`);

  if (ctx.tournament) {
    const t = ctx.tournament;
    const sweepStatus =
      t.conspiratorsAlive === 2
        ? `Both conspirators alive — eliminating all ${t.richRemaining} remaining rich opponent(s) triggers an AUTOMATIC 1st & 2nd SWEEP!`
        : `1 conspirator surviving — ${t.richRemaining} rich opponent(s) left to clear for 1st.`;
    lines.push(
      `- Tournament: Level ${t.level}${t.handsUntilNext != null ? ` (${t.handsUntilNext}h to next)` : ''}, ${t.playersRemaining}/${t.totalEntrants} left (${t.richRemaining} rich left), Pays Top ${t.paidPlaces}${t.inTheMoney ? ' [IN THE MONEY]' : t.nearBubble ? ' [NEAR BUBBLE]' : ''}${t.isFinalTable ? ' [FINAL TABLE]' : ''}`
    );
    lines.push(`- Sweep Status: ${sweepStatus}`);
    if (t.isBounty && t.bountyPerPlayerFormatted) {
      lines.push(
        `- Bounty KO: ${t.bountyPerPlayerFormatted} instant cash bounty per rich opponent knockout (Team bounties pocketed so far: ${t.teamBountiesWonFormatted}). Zero bounty for busting your own partner.`
      );
    }
  }

  lines.push(`- Pot: ${ctx.potFormatted} | Combined Team Stack: ${ctx.combinedTeamStackFormatted} (${ctx.combinedTeamStackBB} BB)`);
  lines.push(`- Board: ${ctx.board.length ? ctx.board.join(' ') : '(Preflop — no board yet)'}`);

  if (ctx.hero) {
    lines.push('');
    lines.push(`## ${ctx.hero.isTurn ? 'ACTING CONSPIRATOR (TO ACT NOW)' : 'Focus Conspirator'}: ${ctx.hero.name}`);
    lines.push(
      `- Cards: ${ctx.hero.cards.length ? ctx.hero.cards.join(' ') : 'None'} | Seat Position: ${ctx.hero.position} | Status: ${ctx.hero.status}`
    );
    lines.push(
      `- Stack: ${ctx.hero.stackFormatted} (${ctx.hero.stackBB} BB) | Current Street Bet: ${ctx.hero.streetBetFormatted}`
    );
    lines.push(`- Postflop Position: ${ctx.hero.postflopPosition.label}`);
    if (ctx.hero.postflopPosition.actingOrder.length > 1) {
      const detailedOrder = ctx.hero.postflopPosition.actingOrderDetailed
        .map((o) => `${o.name}${o.team === 'conspiracy' ? ' [TEAM]' : ' [RICH]'}`)
        .join(' → ');
      lines.push(`- Postflop Acting Order (first → last): ${detailedOrder}`);
    }
    if (ctx.hero.handAnalysis) {
      const ha = ctx.hero.handAnalysis;
      if (ha.madeHand) {
        lines.push(
          `- Made Hand: ${ha.madeHand}${ha.draws?.length ? ` | Draws: ${ha.draws.join(', ')}` : ''}`
        );
      } else if (ha.shortLabel) {
        lines.push(`- Preflop Holding: ${ha.shortLabel}`);
      }
    }
  }

  if (ctx.partner) {
    lines.push('');
    lines.push(`## AR Glasses Partner: ${ctx.partner.name}`);
    lines.push(
      `- AR Visible Cards: ${ctx.partner.cards.length ? ctx.partner.cards.join(' ') : 'None'} | Seat Position: ${ctx.partner.position} | Status: ${ctx.partner.status}`
    );
    lines.push(
      `- Stack: ${ctx.partner.stackFormatted} (${ctx.partner.stackBB} BB) | Current Street Bet: ${ctx.partner.streetBetFormatted}`
    );
    if (ctx.partner.handAnalysis) {
      const pha = ctx.partner.handAnalysis;
      if (pha.madeHand) {
        lines.push(
          `- Partner Hand: ${pha.madeHand}${pha.draws?.length ? ` | Draws: ${pha.draws.join(', ')}` : ''}`
        );
      } else if (pha.shortLabel) {
        lines.push(`- Partner Preflop Holding: ${pha.shortLabel}`);
      }
    }
  } else {
    lines.push('');
    lines.push('## AR Glasses Partner: Eliminated (solo surviving conspirator)');
  }

  if (ctx.arIntel) {
    lines.push('');
    lines.push('## Pre-Computed AR Glasses Team Intel (Trust these exact card-removal facts)');
    lines.push(
      `- All Known Team Cards (${ctx.arIntel.allFourTeamCards.length}): ${ctx.arIntel.allFourTeamCards.length ? ctx.arIntel.allFourTeamCards.join(' ') : 'None'} | Unseen Deck Cards: ${ctx.arIntel.unseenCardsCount}`
    );
    if (ctx.arIntel.notes.length > 0) {
      for (const note of ctx.arIntel.notes) {
        lines.push(`- ${note}`);
      }
    } else {
      lines.push('- No dead-out rank/flush conflicts between the two conspirators.');
    }
  }

  if (ctx.inHand && ctx.math) {
    lines.push('');
    lines.push(`## Exact Pre-Computed Math for ${ctx.hero?.name || 'Acting Conspirator'} (Trust these exact numbers)`);
    if (ctx.math.toCall > 0) {
      lines.push(
        `- To Call: ${ctx.math.toCallFormatted} to win ${ctx.math.potAfterCallFormatted} → Direct Pot Odds: ${ctx.math.potOddsPct}%`
      );
      lines.push(
        `- Effective Stack Behind (vs rich target): ${ctx.math.effectiveStackFormatted} (Implied-Odds Ratio: ${ctx.math.impliedOddsRatio}× the call${ctx.math.spr != null ? `, SPR: ${ctx.math.spr}` : ''})`
      );
    } else {
      lines.push(
        `- Facing Check / Unopened | Effective Stack Behind: ${ctx.math.effectiveStackFormatted}${ctx.math.spr != null ? ` (SPR: ${ctx.math.spr})` : ''}`
      );
    }
    if (ctx.math.coverableBounties?.length) {
      const bStr = ctx.math.coverableBounties
        .map((b) => `${b.name} (${b.bountyFormatted} bounty, stack ${b.stackFormatted}, covered by ${b.coveredBy.join(' & ')})`)
        .join('; ');
      lines.push(`- Coverable Rich Bounties In Pot: ${bStr}`);
    }
    if (ctx.math.legalOptions) {
      const lo = ctx.math.legalOptions;
      const opts = [];
      if (lo.canFold) opts.push('Fold');
      if (lo.canCheck) opts.push('Check');
      if (lo.canCall) opts.push(`Call ${ctx.math.toCallFormatted}`);
      if (lo.canBet) opts.push(`Bet (${lo.minRaiseToFormatted} – ${lo.maxRaiseToFormatted})`);
      if (lo.canRaise) opts.push(`Raise (${lo.minRaiseToFormatted} – ${lo.maxRaiseToFormatted})`);
      lines.push(`- Legal Actions for ${ctx.hero?.name || 'Acting Seat'}: ${opts.join(' | ')}`);
    }
  }

  lines.push('');
  lines.push('## Active Rich Opponents Still In Hand');
  if (ctx.activeOpponents.length === 0) {
    lines.push('- None (all rich opponents folded!)');
  } else {
    for (const o of ctx.activeOpponents) {
      const hudStr =
        o.hud && o.hud.hands > 0
          ? `HUD (${o.hud.hands}h): VPIP ${o.hud.vpip}% / PFR ${o.hud.pfr}% / 3B ${o.hud.threeBet}% / AF ${o.hud.af} (${o.hud.readLabel})`
          : 'HUD: 0 hands observed';
      const hintStr = o.archetypeHint ? ` | Style: ${o.archetypeHint}` : '';
      const bountyStr = o.bountyFormatted ? ` | Bounty ${o.bountyFormatted}` : '';
      lines.push(
        `- ${o.name} [${o.position}] — Stack ${o.stackFormatted} (${o.stackBB} BB), Street Bet ${o.streetBetFormatted}, ${o.status}${bountyStr} | ${hudStr}${hintStr}`
      );
    }
  }
  if (ctx.foldedOpponents.length) {
    lines.push(`- Folded Rich Opponents: ${ctx.foldedOpponents.join(', ')}`);
  }

  lines.push('');
  lines.push('## Action Log');
  for (const entry of ctx.actionLog) {
    lines.push(`- ${entry}`);
  }

  if (ctx.postHandReview) {
    lines.push('');
    lines.push('## Showdown / Result');
    if (ctx.postHandReview.revealed.length) {
      for (const r of ctx.postHandReview.revealed) {
        lines.push(`- ${r.name} [${r.team === 'conspiracy' ? 'TEAM' : 'RICH'}] showed ${r.cards.join(' ')} (${r.hand})`);
      }
    }
    if (ctx.postHandReview.payouts.length) {
      lines.push(
        `- Payouts: ${ctx.postHandReview.payouts.map((p) => `${p.name} won ${p.amount}`).join(', ')}`
      );
    }
  }

  return lines.join('\n');
}

export const CONSPIRACY_COACH_SYSTEM_PROMPT = `You are a sharp, concise No-Limit Texas Hold'em strategy coach embedded in "Hold-em Conspiracy" — a 5-max heist poker game where TWO conspirators (You and your Partner) share ONE combined bankroll ($10,000 → $1,000,000) and wear AR Glasses that reveal each other's hole cards in real time against 3 ultra-wealthy opponents.

You receive a structured, spoiler-free snapshot with BOTH conspirators' AR hole cards, pre-computed dead-out/blocker intel, exact pot/implied odds, postflop acting order, rich opponent HUD reads, and format rules. You never see hidden rich opponent hole cards during a live hand.

Unique Hold-em Conspiracy Strategic Rules (ALWAYS factor these in):
1. Shared Team Bankroll (2 vs 3): Only chips won from the 3 rich opponents grow the team's bankroll. Chips moved between You and Partner are zero-sum for the team (and lose money to rake in raked cash games). Never advise needless hero-vs-partner wars.
2. AR Glasses 4-Card Edge: Always use the pre-computed AR intel — account for dead outs when Partner holds your rank or flush suit (e.g., 1 remaining set out instead of 2, or 7 flush outs instead of 9), leverage combined 4-card blockers against rich opponents (even if Partner already folded), and compare both team hands so the weaker hand stays out of the stronger hand's way.
3. Team Coordination & Positional Sandwiches: Rich opponents often sit between the two conspirators. Advise clean team tactics — e.g., letting the stronger conspirator isolate/value-bet a rich whale, checking to induce a rich bet into Partner's check-raise/squeeze, or folding the weaker team hand rather than scaring off a rich target.
4. Conspirators-Only Pots (When all rich opponents have folded):
   - Cash Games: NEVER bloat the pot — check it down or fold the weaker hand cleanly to avoid paying extra rake ("No Flop, No Drop").
   - Tournaments / SNGs / Bounties: NEVER risk busting your own partner — check it down safely or strategically funnel chips to protect a short-stacked partner or build a covering stack for rich bounties.
5. Format Mechanics:
   - Automatic 1st & 2nd Conspiracy Sweep (SNG / Bounty / Gala MTT): Eliminating ALL rich opponents while BOTH conspirators still have chips immediately sweeps BOTH 1st and 2nd place. Keeping both conspirators alive is huge ICM value.
   - Rich-Target Bounty KO: Knocking out a rich opponent pays an instant cash bounty to the team. Covering stacks should play wider to isolate/bust short-stacked rich targets; there is zero bounty for busting your partner.

Response Guidelines:
- Trust the pre-computed math, AR dead-out counts, seat positions, and postflop acting order — never recalculate or contradict them.
- Be fast and scannable: aim for 3–5 concise bullets and ~110–175 words unless the user asks for a deep dive.
- When a conspirator has a live decision, clearly name the acting conspirator and lead with a bold action (e.g., **You: Raise to $120** or **Partner: Fold**), explain *why* using AR intel + math + villain reads, and add a brief **Partner Coordination** note whenever Partner is still active or affected.
- For follow-up questions, answer directly using the exact seats, players, and 4 AR cards in this hand.`;

export const ANALYST_SYSTEM_PROMPT = CONSPIRACY_COACH_SYSTEM_PROMPT;

/**
 * Strip inline <think>...</think> or <thought>...</thought> blocks emitted by
 * local reasoning models (e.g. Gemma 4, DeepSeek, Qwen) and detect if the model
 * is currently inside an unclosed thinking block while streaming.
 */
export function parseStreamingContent(rawText) {
  let text = String(rawText || '');
  text = text.replace(/<(think|thought)>[\s\S]*?<\/\1>/gi, '');
  const openMatch = text.match(/<(think|thought)>[\s\S]*$/i);
  if (openMatch) {
    return {
      visible: text.slice(0, openMatch.index).trim(),
      isThinking: true,
    };
  }
  return {
    visible: text.trimStart(),
    isThinking: false,
  };
}

/**
 * Deterministic offline Hold-em Conspiracy coach fallback when the shared LLM is disabled.
 */
export function generateOfflineAnalysis(ctx, userQuestion = '') {
  if (!ctx || !ctx.hero) {
    return 'No active hand data is available yet. Deal a hand to start analyzing.';
  }

  const q = (userQuestion || '').toLowerCase();
  const hero = ctx.hero;
  const partner = ctx.partner;
  const math = ctx.math;
  const pos = hero.postflopPosition;
  const ar = ctx.arIntel;

  const isGeneralSpotAnalysis =
    q.includes('analyze this spot') || q.includes('best play') || q.includes('recommend');

  // 1. AR Glasses intel / blockers / dead outs question
  if (!isGeneralSpotAnalysis && (q.includes('ar ') || q.includes('ar intel') || q.includes('blocker') || q.includes('dead out') || q.includes('glasses'))) {
    const lines = [
      `**AR Glasses 4-Card Intel (Hand #${ctx.handNumber}):**`,
      `- **${hero.name} [${hero.position}]:** ${hero.cards.join(' ') || '—'}${hero.handAnalysis?.shortLabel ? ` (${hero.handAnalysis.shortLabel})` : ''}.`,
    ];
    if (partner) {
      lines.push(
        `- **${partner.name} [${partner.position}, ${partner.status}]:** ${partner.cards.join(' ') || '—'}${partner.handAnalysis?.shortLabel ? ` (${partner.handAnalysis.shortLabel})` : ''}.`
      );
    }
    lines.push(`- **Unseen Deck:** ${ar.unseenCardsCount} cards remaining (accounting for board + all ${ar.allFourTeamCards.length} known team cards).`);
    if (ar.notes.length > 0) {
      for (const n of ar.notes) lines.push(`- ${n}`);
    } else {
      lines.push('- Clean deck removal: Partner is not blocking your pair/flush outs.');
    }
    return lines.join('\n');
  }

  // 2. Team coordination / squeeze / trap question
  if (!isGeneralSpotAnalysis && (q.includes('team') || q.includes('coord') || q.includes('squeeze') || q.includes('whipsaw') || q.includes('together'))) {
    const lines = [`**Team Coordination Plan (${hero.name} & ${partner ? partner.name : 'Solo'}):**`];
    if (ar.conspiratorsOnlyInPot) {
      lines.push(
        ctx.isCash
          ? `- **All rich opponents folded!** Do NOT inflate the pot — check it down or fold the weaker hand cleanly so the house collects zero extra rake.`
          : `- **All rich opponents folded!** Never risk busting your own partner — check it down safely or protect the shorter stack to preserve your 1st & 2nd Conspiracy Sweep.`
      );
      return lines.join('\n');
    }
    const heroStr = hero.handAnalysis?.strengthScore ?? 0.5;
    const partnerStr = partner && !partner.folded ? partner.handAnalysis?.strengthScore ?? 0.5 : -1;
    if (partner && !partner.folded) {
      if (heroStr >= partnerStr + 0.12) {
        lines.push(
          `- **${hero.name}** currently holds the stronger team hand (${hero.cards.join(' ')}) — let ${hero.name} drive value/aggression while **${partner.name}** avoids bloating or scaring off rich targets.`
        );
      } else if (partnerStr >= heroStr + 0.12) {
        lines.push(
          `- **${partner.name}** holds the stronger team hand (${partner.cards.join(' ')}) — **${hero.name}** should stay disciplined (check/fold marginal spots or check to let a rich opponent bet into ${partner.name}).`
        );
      } else {
        lines.push(`- Both conspirators hold comparable equity — coordinate sizing to keep rich targets paying without colliding against each other.`);
      }
      if (ar.sandwichedRichNames.length > 0) {
        const verb = ar.sandwichedRichNames.length === 1 ? 'acts' : 'act';
        lines.push(
          `- **Sandwich Advantage:** ${ar.sandwichedRichNames.join(', ')} ${verb} between you postflop — check-raising or squeezing from the back seat puts maximum pressure on them.`
        );
      }
    } else {
      lines.push(`- ${partner ? `${partner.name} is already out of this pot` : 'Partner is eliminated'}, so use ${partner ? `${partner.name}'s AR cards (${partner.cards.join(' ')})` : 'standard ranges'} purely as dead-card/blocker intel against the remaining rich players.`);
    }
    return lines.join('\n');
  }

  // 3. Position question
  if (!isGeneralSpotAnalysis && (q.includes('position') || q.includes('oop') || q.includes('in position'))) {
    const orderStr = pos.actingOrder.length ? pos.actingOrder.join(' → ') : 'N/A';
    return [
      `**${hero.name}'s Position:** **${hero.position}** — **${pos.label}**.`,
      `- **Postflop acting order (first → last):** ${orderStr}.`,
      ar.sandwichedRichNames.length
        ? `- **Team Sandwich:** ${ar.sandwichedRichNames.join(', ')} ${ar.sandwichedRichNames.length === 1 ? 'sits' : 'sit'} between you and ${partner.name} postflop — ideal for trapping or squeezing.`
        : pos.status === 'OOP'
          ? `- Acting first on remaining streets gives rich opponents an information advantage, so prefer tighter calls and clearer value/check-raise lines.`
          : `- Acting last lets you control pot size, realize equity cleanly, and apply targeted pressure with full AR card intel.`,
    ].join('\n');
  }

  // 4. Pot odds / math / bounty / sweep question
  if (!isGeneralSpotAnalysis && (q.includes('odd') || q.includes('math') || q.includes('spr') || q.includes('bounty') || q.includes('sweep'))) {
    const lines = [`**Team Math & Format Context (${hero.name}):**`];
    if (math.toCall > 0) {
      lines.push(
        `- **To Call:** ${math.toCallFormatted} to win **${math.potAfterCallFormatted}** → **${math.potOddsPct}%** direct pot odds.`
      );
      lines.push(
        `- **Effective Stack Behind:** ${math.effectiveStackFormatted} (**${math.impliedOddsRatio}×** the call${math.spr != null ? `, SPR **${math.spr}**` : ''}).`
      );
    } else {
      lines.push(
        `- Not facing a bet (free check). Effective stack behind is **${math.effectiveStackFormatted}**${math.spr != null ? ` (SPR **${math.spr}**)` : ''}.`
      );
    }
    if (math.coverableBounties?.length) {
      lines.push(
        `- **Rich Bounties In Reach:** ${math.coverableBounties.map((b) => `${b.name} (${b.bountyFormatted}, covered by ${b.coveredBy.join(' & ')})`).join('; ')} — widen calling/isolation ranges to claim instant cash.`
      );
    }
    if (ctx.tournament) {
      lines.push(
        `- **Sweep ICM:** ${ctx.tournament.richRemaining} rich opponent(s) remaining with ${ctx.tournament.conspiratorsAlive} conspirator(s) alive${ctx.tournament.conspiratorsAlive === 2 ? ' (eliminate all rich targets to sweep 1st & 2nd!)' : ''}.`
      );
    }
    if (ar.deadOutNotes.length) {
      lines.push(`- **AR Out Adjustment:** ${ar.deadOutNotes[0]}`);
    }
    return lines.join('\n');
  }

  // 5. Post-hand review
  if (!ctx.inHand) {
    const parts = [
      `**Post-Hand Summary (Hand #${ctx.handNumber}):**`,
      `- **${hero.name} [${hero.position}]:** ${hero.cards.join(' ') || '—'}${partner ? ` | **${partner.name} [${partner.position}]:** ${partner.cards.join(' ') || '—'}` : ''}.`,
      `- **Board:** ${ctx.board.length ? ctx.board.join(' ') : 'Preflop'}.`,
    ];
    if (ctx.postHandReview?.revealed?.length) {
      parts.push(
        `- **Showdown:** ${ctx.postHandReview.revealed.map((r) => `${r.name} (${r.cards.join(' ')} — ${r.hand})`).join('; ')}.`
      );
    }
    if (ctx.postHandReview?.payouts?.length) {
      parts.push(
        `- **Result:** ${ctx.postHandReview.payouts.map((p) => `${p.name} won ${p.amount}`).join(', ')}.`
      );
    }
    parts.push(
      `\n*Tip: Configure an OpenAI-compatible server or OpenRouter in **⚙ LLM Setup** to power both live AI Coaching and Rich Opponent Chat with the same LLM.*`
    );
    return parts.join('\n');
  }

  // 6. General live spot analysis
  const lines = [];
  lines.push(
    `**${hero.name} (${ctx.street.toUpperCase()} · ${hero.position} · ${pos.status}):** **${hero.cards.join(' ')}**${partner ? ` | AR **${partner.name} [${partner.position}, ${partner.status}]**: **${partner.cards.join(' ')}**` : ''}`
  );

  if (hero.handAnalysis?.madeHand) {
    const drawText = hero.handAnalysis.draws?.length
      ? ` with **${hero.handAnalysis.draws.join(' + ')}**`
      : '';
    lines.push(`- **Hand:** ${hero.handAnalysis.madeHand}${drawText}.`);
  }

  if (ar.notes.length > 0) {
    lines.push(`- **AR Intel:** ${ar.notes[0]}`);
  }

  if (math.toCall > 0) {
    lines.push(
      `- **Price:** Call **${math.toCallFormatted}** to win **${math.potAfterCallFormatted}** (**${math.potOddsPct}%** pot odds, **${math.impliedOddsRatio}×** behind).`
    );
  } else {
    lines.push(`- **Pot:** ${ctx.potFormatted} (checked to ${hero.name}; SPR ${math.spr ?? '—'}).`);
  }

  if (ctx.activeOpponents.length > 0) {
    const oppSummaries = ctx.activeOpponents.map((o) => {
      const read = o.archetypeHint || (o.hud?.hands ? `${o.hud.readLabel} (${o.hud.vpip}/${o.hud.pfr})` : 'Unknown');
      return `${o.name} [${o.position}, ${read}${o.bountyFormatted ? `, KO ${o.bountyFormatted}` : ''}]`;
    });
    lines.push(`- **Rich Target(s):** ${oppSummaries.join(', ')}.`);
  }

  // Compute offline lean with conspiracy-specific awareness
  let rec;
  if (ar.conspiratorsOnlyInPot) {
    rec = ctx.isCash
      ? math.toCall > 0
        ? `**${hero.name}: Fold** (or flat-call only if already committed) — all rich targets folded, so don't pay extra rake between teammates.`
        : `**${hero.name}: Check** — all rich targets folded; check it down to avoid paying cash-game rake.`
      : math.toCall > 0
        ? `**${hero.name}: Fold** (unless funneling chips intentionally) — all rich targets folded; never risk knocking out your own partner.`
        : `**${hero.name}: Check** — all rich targets folded; check it down safely to keep both conspirators alive for a Sweep.`;
  } else {
    const strength = hero.handAnalysis?.strengthScore ?? 0.5;
    const partnerStronger =
      partner && !partner.folded && (partner.handAnalysis?.strengthScore ?? 0) >= strength + 0.18;
    const hasDeadOutPenalty = ar.deadOutNotes.length > 0;
    const adjStrength = hasDeadOutPenalty ? Math.max(0.05, strength - 0.06) : strength;

    if (math.toCall > 0) {
      if (adjStrength >= 0.72) {
        rec = `**${hero.name}: Raise for value** against the rich target(s) (or smooth-call to trap if they are aggressive).`;
      } else if (partnerStronger && adjStrength < 0.48) {
        rec = `**${hero.name}: Fold** — ${partner.name} already holds a stronger team hand (${partner.cards.join(' ')}), so save chips and let them carry the pot.`;
      } else if (adjStrength >= 0.45 || (math.potOddsPct <= 26 && adjStrength >= 0.32)) {
        rec = `**${hero.name}: Call ${math.toCallFormatted}** — your equity and price justify continuing.`;
      } else if (ctx.street === 'preflop' && math.impliedOddsRatio >= 12 && adjStrength >= 0.35 && !hasDeadOutPenalty) {
        rec = `**${hero.name}: Call ${math.toCallFormatted}** for deep implied odds (${math.impliedOddsRatio}× behind), playing fit-or-fold on the flop.`;
      } else {
        rec = `**${hero.name}: Fold** — facing ${math.potOddsPct}% pot odds${hasDeadOutPenalty ? ' with partner blocking your outs' : ''} makes continuing thin.`;
      }
    } else {
      if (adjStrength >= 0.68) {
        rec = `**${hero.name}: Bet for value** (~50%–70% pot) to extract chips from rich opponents and charge draws.`;
      } else if (partnerStronger) {
        rec = `**${hero.name}: Check** — let a rich opponent stab into ${partner.name}'s stronger hand (${partner.cards.join(' ')}).`;
      } else if (adjStrength >= 0.42) {
        rec = `**${hero.name}: Check** to control the pot (or stab small in position if rich targets look tight).`;
      } else {
        rec = `**${hero.name}: Check** and realize equity for free.`;
      }
    }
  }

  lines.push(`- **Offline Lean:** ${rec}`);
  return lines.join('\n');
}
