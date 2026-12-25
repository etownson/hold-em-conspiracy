import { preflopStrength, analyzePostflopHand } from '../engine/equity.js';
import { ARCHETYPES } from './archetypes.js';

/**
 * Context-aware 5-Max No-Limit Texas Hold'em AI Decision Engine.
 */

function snapLegalAmount(rawAmount, legal, chipUnit = 1) {
  let snapped = Math.round(rawAmount / chipUnit) * chipUnit;
  if (snapped < legal.minRaiseTo) snapped = legal.minRaiseTo;
  if (snapped > legal.maxRaiseTo) snapped = legal.maxRaiseTo;
  if (legal.maxRaiseTo - snapped <= Math.max(chipUnit * 2, legal.maxRaiseTo * 0.12)) {
    snapped = legal.maxRaiseTo;
  }
  return snapped;
}

function getPositionScore(snapshot, seatIndex) {
  const activeSeats = [];
  for (let offset = 1; offset <= snapshot.maxSeats; offset++) {
    const idx = (snapshot.dealerSeat + offset) % snapshot.maxSeats;
    const p = snapshot.seats[idx];
    if (p && p.inCurrentHand && !p.folded) {
      activeSeats.push(idx);
    }
  }
  if (activeSeats.length <= 1) return 1.0;

  if (snapshot.street === 'preflop') {
    if (seatIndex === snapshot.dealerSeat) return 1.0;
    if (seatIndex === snapshot.sbSeat) return 0.25;
    if (seatIndex === snapshot.bbSeat) return 0.35;
    const nonBlinds = activeSeats.filter(
      (i) => i !== snapshot.sbSeat && i !== snapshot.bbSeat && i !== snapshot.dealerSeat
    );
    const pos = nonBlinds.indexOf(seatIndex);
    if (pos === -1) return 0.5;
    return 0.15 + ((pos + 1) / (nonBlinds.length + 1)) * 0.72;
  }

  const idxInOrder = activeSeats.indexOf(seatIndex);
  if (idxInOrder === -1) return 0.5;
  return activeSeats.length === 1 ? 1.0 : idxInOrder / (activeSeats.length - 1);
}

function countStreetRaises(snapshot) {
  const street = snapshot.street;
  let raises = 0;
  for (const ev of snapshot.actionLog) {
    if (ev.street !== street || ev.kind !== 'action') continue;
    if (/\b(raises?|bets?)\b|ALL-IN/.test(ev.text)) {
      raises++;
    }
  }
  return raises;
}

function wasPreflopAggressor(snapshot, playerId) {
  let lastAggId = null;
  for (const ev of snapshot.actionLog) {
    if (ev.street !== 'preflop' || ev.kind !== 'action') continue;
    if (/\braises?\b|ALL-IN/.test(ev.text)) {
      lastAggId = ev.playerId;
    }
  }
  return lastAggId === playerId;
}

function pickBetFraction(arch, strength, isBluff, texture, rng) {
  const jitter = (rng() - 0.5) * 0.16;

  if (arch.sizingStyle === 'small') {
    return Math.max(0.28, 0.38 + jitter);
  }
  if (arch.sizingStyle === 'large') {
    return Math.max(0.55, (isBluff ? 0.85 : 0.80) + jitter);
  }
  if (arch.sizingStyle === 'erratic') {
    const r = rng();
    if (r < 0.3) return 0.25 + rng() * 0.15;
    if (r < 0.7) return 0.75 + rng() * 0.35;
    return 1.25 + rng() * 0.5;
  }
  if (arch.sizingStyle === 'polarized') {
    if (strength >= 0.82 || isBluff) {
      return Math.max(0.65, 0.90 + jitter);
    }
    return Math.max(0.30, 0.42 + jitter);
  }
  const wetAdjust = texture.wetness > 0.55 ? 0.18 : -0.05;
  return Math.max(0.33, 0.56 + wetAdjust + jitter);
}

export function decideAIAction(snapshot, playerId, context = {}) {
  const rng = context.rng || Math.random;
  const chipUnit = context.chipUnit || 1;
  const legal = snapshot.legalActions;
  if (!legal || legal.playerId !== playerId) {
    throw new Error(`AI decision called when not ${playerId}'s turn`);
  }

  const player = snapshot.seats[legal.seatIndex];
  const arch = ARCHETYPES[player.archetypeId] || ARCHETYPES.abc_reg;
  const bb = snapshot.bigBlind || 1;
  const stackBB = (player.stack + player.streetBet) / bb;
  const posScore = getPositionScore(snapshot, legal.seatIndex);
  const activeCount = snapshot.seats.filter((s) => s && s.inCurrentHand && !s.folded).length;

  const tState = context.tournamentState || null;
  let icmTightenCall = 0;
  let icmStealBoost = 0;
  if (tState && tState.isTournament) {
    const nearBubble = tState.nearBubble || false;
    const isFinalTable = tState.isFinalTable || false;
    const avgStack = tState.averageStack || player.stack;
    const stackRatio = (player.stack + player.streetBet) / Math.max(1, avgStack);

    if (nearBubble) {
      if (stackRatio >= 1.35) {
        icmStealBoost = 0.14 * arch.icmAwareness;
      } else if (stackRatio <= 0.85 && stackBB > 6) {
        icmTightenCall = 0.12 * arch.icmAwareness;
      }
    } else if (isFinalTable) {
      icmTightenCall = 0.06 * arch.icmAwareness;
    }
  }

  const tiltEffect = (player.tilt || 0) * arch.tiltSensitivity;

  if (snapshot.street === 'preflop') {
    return decidePreflop({
      snapshot, player, arch, legal, bb, stackBB, posScore, activeCount,
      tiltEffect, icmTightenCall, icmStealBoost, chipUnit, rng,
    });
  }

  return decidePostflop({
    snapshot, player, arch, legal, bb, posScore, activeCount,
    tiltEffect, icmTightenCall, chipUnit, rng,
  });
}

function decidePreflop({
  snapshot, player, arch, legal, bb, stackBB, posScore, activeCount,
  tiltEffect, icmTightenCall, icmStealBoost, chipUnit, rng,
}) {
  const rawStrength = preflopStrength(player.holeCards);
  const noise = (rng() - 0.5) * 0.06;
  const posBonus = (posScore - 0.5) * 0.18 * arch.positionAware;
  const shortHandedBonus = activeCount <= 4 ? (5 - activeCount) * 0.045 : 0;
  const effStrength = Math.max(
    0.01,
    Math.min(1.0, rawStrength + posBonus + shortHandedBonus + tiltEffect * 0.14 + icmStealBoost + noise)
  );

  const toCallBB = legal.toCall / bb;
  const streetRaises = countStreetRaises(snapshot);
  const unopened = snapshot.currentBet <= bb && streetRaises === 0;
  const facingRaise = snapshot.currentBet > bb;
  const facing3Bet = streetRaises >= 2;

  if (stackBB <= 14 && (legal.canRaise || legal.canBet)) {
    const pushThreshold = Math.max(
      0.26,
      0.56 - (14 - stackBB) * 0.018 - posScore * 0.14 * arch.pushFoldSkill - icmStealBoost
    );
    if (unopened && effStrength >= pushThreshold && rng() < 0.45 + arch.pushFoldSkill * 0.5) {
      return { type: 'allin' };
    }
    if (facingRaise && effStrength >= pushThreshold + 0.10 + icmTightenCall) {
      return { type: 'allin' };
    }
  }

  if (legal.canCheck) {
    const isoThreshold = 0.72 - arch.preflopAggression * 0.18 - tiltEffect * 0.12;
    if (legal.canRaise && effStrength >= isoThreshold && rng() < arch.preflopAggression + 0.15) {
      const limpers = snapshot.seats.filter(
        (s) => s && s.inCurrentHand && !s.folded && s.streetBet >= bb
      ).length;
      const mult = 2.5 + Math.min(3, limpers * 0.7);
      const amt = snapLegalAmount(bb * mult, legal, chipUnit);
      return { type: 'raise', amount: amt };
    }
    return { type: 'check' };
  }

  if (unopened) {
    const playThreshold = Math.max(
      0.14,
      0.74 - arch.preflopLooseness * 0.62 - tiltEffect * 0.12
    );

    if (effStrength < playThreshold) {
      if (
        player.seatIndex === snapshot.sbSeat &&
        toCallBB <= 0.6 &&
        effStrength >= playThreshold - 0.14 &&
        rng() < arch.preflopLooseness
      ) {
        return { type: 'call' };
      }
      return { type: 'fold' };
    }

    const wantsSlowplayLimp =
      rawStrength >= 0.80 && rng() < arch.slowplayFreq * 0.45 && arch.limpFreq > 0.3;

    const raiseChance =
      wantsSlowplayLimp
        ? 0.08
        : Math.min(0.97, arch.preflopAggression + (rawStrength - playThreshold) * 0.55);

    if (legal.canRaise && rng() < raiseChance) {
      let openMult = 2.5;
      if (arch.sizingStyle === 'large') openMult = 3.2 + rng() * 1.2;
      else if (arch.sizingStyle === 'small') openMult = 2.0 + rng() * 0.4;
      else if (arch.sizingStyle === 'erratic') openMult = 2.0 + rng() * 3.0;
      else openMult = stackBB < 25 ? 2.2 : 2.5 + (1 - posScore) * 0.5;

      const amt = snapLegalAmount(bb * openMult, legal, chipUnit);
      return { type: 'raise', amount: amt };
    }

    return { type: 'call' };
  }

  const potOdds = legal.callAmount / Math.max(1, legal.pot + legal.callAmount);
  const pricePenalty = Math.min(0.28, toCallBB * 0.015 + (facing3Bet ? 0.12 : 0));

  const continueThreshold = Math.min(
    0.88,
    Math.max(
      0.24,
      0.70 - arch.preflopLooseness * 0.42 + pricePenalty + icmTightenCall - tiltEffect * 0.12
    )
  );

  const stickyDiscount =
    potOdds < 0.24 ? arch.callDownStickiness * 0.12 : arch.callDownStickiness * 0.05;

  const threeBetValueThreshold = Math.min(
    0.90,
    (facing3Bet ? 0.82 : 0.70) - arch.threeBetFreq * 0.18 + icmTightenCall * 0.6
  );
  const isLight3BetSpot =
    !facing3Bet &&
    posScore >= 0.55 &&
    rawStrength >= 0.42 &&
    rawStrength < threeBetValueThreshold &&
    rng() < arch.threeBetFreq * 0.55;

  if (
    legal.canRaise &&
    (effStrength >= threeBetValueThreshold || isLight3BetSpot) &&
    rng() < (facing3Bet ? 0.58 : 0.78)
  ) {
    if (!facing3Bet && rawStrength >= 0.85 && rng() < arch.slowplayFreq * 0.5) {
      return { type: 'call' };
    }
    const mult = posScore >= 0.6 ? 2.8 + rng() * 0.5 : 3.3 + rng() * 0.6;
    const target = Math.max(legal.minRaiseTo, snapshot.currentBet * mult);
    if (target >= legal.maxRaiseTo * 0.52) {
      return { type: 'allin' };
    }
    return { type: 'raise', amount: snapLegalAmount(target, legal, chipUnit) };
  }

  if (effStrength >= continueThreshold - stickyDiscount) {
    if (toCallBB >= 18 && rawStrength < 0.62 - arch.callDownStickiness * 0.18) {
      return { type: 'fold' };
    }
    return { type: 'call' };
  }

  return { type: 'fold' };
}

function decidePostflop({
  snapshot, player, arch, legal, bb, posScore, activeCount,
  tiltEffect, icmTightenCall, chipUnit, rng,
}) {
  const analysis = analyzePostflopHand(player.holeCards, snapshot.board);
  const { madeStrength, drawStrength, effectiveStrength, texture, draws, hasNutBlocker } = analysis;
  const pot = Math.max(bb, legal.pot);
  const spr = player.stack / pot;
  const isRiver = snapshot.street === 'river';
  const isFlop = snapshot.street === 'flop';
  const isPFA = wasPreflopAggressor(snapshot, player.id);
  const streetRaises = countStreetRaises(snapshot);
  const multiwayPenalty = Math.max(0, activeCount - 2) * 0.045;
  const noise = (rng() - 0.5) * 0.06;

  if (legal.canCheck) {
    if (!legal.canBet) return { type: 'check' };

    if (
      !isRiver &&
      madeStrength >= 0.80 &&
      texture.wetness < 0.55 &&
      rng() < arch.slowplayFreq
    ) {
      return { type: 'check' };
    }

    const valueThreshold =
      (isRiver ? 0.58 : 0.54) + multiwayPenalty - arch.postflopAggression * 0.10 - tiltEffect * 0.08;

    if (madeStrength + noise >= valueThreshold) {
      if (
        arch.sizingStyle === 'polarized' &&
        madeStrength < 0.72 &&
        madeStrength > 0.48 &&
        rng() < 0.45
      ) {
        return { type: 'check' };
      }
      const frac = pickBetFraction(arch, madeStrength, false, texture, rng);
      const amt = snapLegalAmount(pot * frac, legal, chipUnit);
      return { type: 'bet', amount: amt };
    }

    if (isFlop && isPFA && activeCount <= 3) {
      const cbetProb = arch.cbetFreq * (texture.wetness > 0.6 ? 0.78 : 1.05) + tiltEffect * 0.12;
      if (rng() < cbetProb) {
        const frac = pickBetFraction(arch, effectiveStrength, true, texture, rng);
        const amt = snapLegalAmount(pot * frac, legal, chipUnit);
        return { type: 'bet', amount: amt };
      }
    }

    if (!isRiver && (draws.comboDraw || draws.flushDraw || draws.oesd)) {
      const semiBluffProb = arch.postflopAggression * 0.65 + arch.bluffFreq * 0.45;
      if (rng() < semiBluffProb) {
        const frac = pickBetFraction(arch, 0.7, true, texture, rng);
        const amt = snapLegalAmount(pot * frac, legal, chipUnit);
        return { type: 'bet', amount: amt };
      }
    }

    const blockerBoost = isRiver && hasNutBlocker ? 0.22 * arch.positionAware : 0;
    const bluffProb =
      (arch.bluffFreq + blockerBoost + tiltEffect * 0.22) *
      (posScore >= 0.6 ? 1.15 : 0.7) *
      (activeCount > 2 ? 0.45 : 1.0);

    if (madeStrength < 0.34 && rng() < bluffProb) {
      const frac = pickBetFraction(arch, 0.2, true, texture, rng);
      const amt = snapLegalAmount(pot * frac, legal, chipUnit);
      return { type: 'bet', amount: amt };
    }

    return { type: 'check' };
  }

  const potOdds = legal.callAmount / Math.max(1, pot + legal.callAmount);
  const betToPotRatio = legal.toCall / Math.max(1, pot - legal.toCall);
  const facingHugeBet = betToPotRatio >= 0.9 || legal.callAmount >= player.stack * 0.65;

  const raiseValueThreshold =
    (streetRaises >= 2 ? 0.84 : 0.74) +
    multiwayPenalty * 0.5 -
    arch.postflopAggression * 0.08;

  if (legal.canRaise && madeStrength + noise >= raiseValueThreshold) {
    if (isFlop && texture.wetness < 0.45 && rng() < arch.slowplayFreq * 0.55) {
      return { type: 'call' };
    }
    const raiseProb =
      streetRaises >= 2
        ? 0.55
        : Math.min(0.95, arch.postflopAggression * 0.7 + arch.trapCheckRaiseFreq * 0.4 + 0.2);

    if (rng() < raiseProb) {
      const mult = arch.sizingStyle === 'large' ? 3.2 : 2.6 + rng() * 0.5;
      const target = Math.max(legal.minRaiseTo, snapshot.currentBet * mult);
      if (target >= legal.maxRaiseTo * 0.65 || spr < 1.2) {
        return { type: 'allin' };
      }
      return { type: 'raise', amount: snapLegalAmount(target, legal, chipUnit) };
    }
    return { type: 'call' };
  }

  if (
    legal.canRaise &&
    !isRiver &&
    streetRaises <= 1 &&
    (draws.comboDraw || (draws.nutFlushDraw && rng() < 0.55) || (draws.oesd && rng() < 0.35)) &&
    rng() < arch.postflopAggression * 0.45 + arch.trapCheckRaiseFreq * 0.35
  ) {
    const target = Math.max(legal.minRaiseTo, snapshot.currentBet * 2.8);
    if (target >= legal.maxRaiseTo * 0.7) {
      return { type: 'allin' };
    }
    return { type: 'raise', amount: snapLegalAmount(target, legal, chipUnit) };
  }

  const bluffRaiseProb =
    streetRaises <= 1 && !facingHugeBet
      ? arch.bluffFreq * 0.22 + (isRiver && hasNutBlocker ? 0.14 * arch.positionAware : 0) + tiltEffect * 0.14
      : 0;
  if (legal.canRaise && madeStrength < 0.32 && rng() < bluffRaiseProb) {
    const target = Math.max(legal.minRaiseTo, snapshot.currentBet * 2.6);
    if (target < legal.maxRaiseTo * 0.8) {
      return { type: 'raise', amount: snapLegalAmount(target, legal, chipUnit) };
    }
  }

  const impliedOddsBonus = !isRiver && drawStrength > 0 ? Math.min(0.14, spr * 0.03) : 0;
  const stickyBonus = (arch.callDownStickiness - 0.5) * 0.34 + tiltEffect * 0.12;
  const bigBetFear = facingHugeBet ? (1 - arch.callDownStickiness) * 0.14 : 0;
  const multiRaiseFear = streetRaises >= 2 ? 0.14 : 0;

  const requiredStrength = Math.max(
    0.20,
    Math.min(
      0.86,
      potOdds * 1.15 + 0.16 + bigBetFear + multiRaiseFear + icmTightenCall - stickyBonus - impliedOddsBonus
    )
  );

  const compareStrength = isRiver ? madeStrength : effectiveStrength;
  if (compareStrength + noise >= requiredStrength) {
    return { type: 'call' };
  }

  if (
    !isRiver &&
    !facingHugeBet &&
    arch.callDownStickiness >= 0.78 &&
    (madeStrength >= 0.32 || draws.flushDraw || draws.oesd || draws.gutshot) &&
    rng() < arch.callDownStickiness
  ) {
    return { type: 'call' };
  }

  return { type: 'fold' };
}
