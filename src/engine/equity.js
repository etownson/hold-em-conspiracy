import { parseCard } from './cards.js';
import { evaluateHand, HAND_CATEGORIES } from './evaluator.js';

/**
 * Preflop & Postflop hand strength, draw detection, board texture, and AR glasses blocker intel.
 */

export function preflopStrength(holeCards) {
  const p1 = parseCard(holeCards[0]);
  const p2 = parseCard(holeCards[1]);
  const [hi, lo] = p1.value >= p2.value ? [p1, p2] : [p2, p1];
  const suited = hi.suit === lo.suit;
  const pair = hi.value === lo.value;
  const gap = hi.value - lo.value - 1;

  const baseMap = {
    14: 10.0, 13: 8.2, 12: 7.0, 11: 6.0, 10: 5.0,
    9: 4.5, 8: 4.0, 7: 3.5, 6: 3.0, 5: 2.5, 4: 2.0, 3: 1.5, 2: 1.0,
  };

  let score = baseMap[hi.value];

  if (pair) {
    score = Math.max(5.5, score * 2.0);
    if (hi.value === 14) score = 20.5;
    else if (hi.value === 13) score = 18.8;
    else if (hi.value === 12) score = 17.2;
    else if (hi.value === 11) score = 15.6;
    else if (hi.value === 10) score = 14.0;
    else if (hi.value === 9) score = 12.2;
    else if (hi.value === 8) score = 10.8;
    else if (hi.value === 7) score = 9.5;
    else if (hi.value === 6) score = 8.4;
    else score = 6.2 + (hi.value - 2) * 0.55;
  } else {
    score += baseMap[lo.value] * 0.42;
    if (suited) score += 2.2;

    if (gap === 0) score += 1.0;
    else if (gap === 1) score -= 0.4;
    else if (gap === 2) score -= 1.6;
    else if (gap === 3) score -= 2.8;
    else score -= 3.8;

    if (hi.value === 14 && lo.value <= 5 && suited) score += 2.6;
    if (hi.value >= 12 && lo.value >= 10) score += 1.5;

    if (hi.value === 14 && lo.value === 13) score = suited ? 17.5 : 15.8;
    else if (hi.value === 14 && lo.value === 12) score = suited ? 15.2 : 13.4;
    else if (hi.value === 14 && lo.value === 11) score = suited ? 13.8 : 11.8;
    else if (hi.value === 13 && lo.value === 12) score = suited ? 13.4 : 11.4;
  }

  return Math.max(0.02, Math.min(1.0, (score + 1.0) / 21.5));
}

export function analyzeBoardTexture(boardCards) {
  if (!boardCards || boardCards.length < 3) {
    return {
      wetness: 0,
      isPaired: false,
      isTripsOnBoard: false,
      isMonotone: false,
      flushDrawPossible: false,
      fourFlushOnBoard: false,
      straightPossible: false,
      highCard: 0,
      broadwayCount: 0,
    };
  }

  const parsed = boardCards.map(parseCard);
  const values = parsed.map((c) => c.value);
  const uniqueValues = [...new Set(values)].sort((a, b) => b - a);

  const suitCounts = {};
  for (const c of parsed) {
    suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
  }
  const maxSuit = Math.max(...Object.values(suitCounts));

  const valueCounts = {};
  for (const v of values) {
    valueCounts[v] = (valueCounts[v] || 0) + 1;
  }
  const maxValCount = Math.max(...Object.values(valueCounts));

  const valsWithWheel = uniqueValues.includes(14) ? [...uniqueValues, 1] : uniqueValues;
  let connectedPairs = 0;
  for (let i = 0; i < valsWithWheel.length; i++) {
    for (let j = i + 1; j < valsWithWheel.length; j++) {
      if (Math.abs(valsWithWheel[i] - valsWithWheel[j]) <= 2) connectedPairs++;
    }
  }

  const isPaired = maxValCount >= 2;
  const isTripsOnBoard = maxValCount >= 3;
  const isMonotone = maxSuit >= 3 && boardCards.length === 3;
  const flushDrawPossible = maxSuit >= 2;
  const fourFlushOnBoard = maxSuit >= 4;
  const straightPossible = connectedPairs >= 2;
  const highCard = uniqueValues[0];
  const broadwayCount = uniqueValues.filter((v) => v >= 10).length;

  let wetness = 0.2;
  if (maxSuit >= 3) wetness += 0.35;
  else if (maxSuit === 2) wetness += 0.15;
  if (connectedPairs >= 3) wetness += 0.32;
  else if (connectedPairs === 2) wetness += 0.18;
  if (isPaired) wetness -= 0.15;
  if (broadwayCount >= 2) wetness += 0.1;

  return {
    wetness: Math.max(0, Math.min(1, wetness)),
    isPaired,
    isTripsOnBoard,
    isMonotone,
    flushDrawPossible,
    fourFlushOnBoard,
    straightPossible,
    highCard,
    broadwayCount,
  };
}

export function analyzePostflopHand(holeCards, boardCards) {
  const evaluated = evaluateHand([...holeCards, ...boardCards]);
  const hole = holeCards.map(parseCard).sort((a, b) => b.value - a.value);
  const board = boardCards.map(parseCard).sort((a, b) => b.value - a.value);
  const texture = analyzeBoardTexture(boardCards);

  const boardValues = board.map((c) => c.value);
  const boardHigh = boardValues[0];
  const boardSecond = [...new Set(boardValues)][1] || 0;

  let flushDraw = false;
  let nutFlushDraw = false;
  let oesd = false;
  let gutshot = false;
  let overcards = 0;

  if (boardCards.length < 5) {
    const all = [...hole, ...board];
    const suitCounts = {};
    for (const c of all) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;

    for (const [suit, count] of Object.entries(suitCounts)) {
      if (count === 4 && hole.some((h) => h.suit === suit)) {
        flushDraw = true;
        if (hole.some((h) => h.suit === suit && h.value === 14)) {
          nutFlushDraw = true;
        }
      }
    }

    const present = new Set(all.map((c) => c.value));
    if (present.has(14)) present.add(1);
    const holeVals = new Set(hole.map((h) => h.value));
    if (holeVals.has(14)) holeVals.add(1);

    let completingRanks = 0;
    for (let testRank = 2; testRank <= 14; testRank++) {
      if (present.has(testRank)) continue;
      const expanded = new Set(present);
      expanded.add(testRank);
      if (testRank === 14) expanded.add(1);

      let makesNewStraight = false;
      for (let start = 1; start <= 10; start++) {
        let all5 = true;
        let usesHole = false;
        let usesNew = false;
        for (let r = start; r < start + 5; r++) {
          if (!expanded.has(r)) {
            all5 = false;
            break;
          }
          if (holeVals.has(r)) usesHole = true;
          if (r === testRank || (testRank === 14 && r === 1)) usesNew = true;
        }
        if (all5 && usesHole && usesNew) {
          makesNewStraight = true;
          break;
        }
      }
      if (makesNewStraight) completingRanks++;
    }

    if (completingRanks >= 2) oesd = true;
    else if (completingRanks === 1) gutshot = true;

    overcards = hole.filter((h) => h.value > boardHigh).length;
  }

  const cat = evaluated.category;
  const boardOnlyEval = boardCards.length >= 5 ? evaluateHand(boardCards) : null;
  const playsBoardOnly = boardOnlyEval && evaluated.score === boardOnlyEval.score;

  let madeStrength = 0.1;
  let pairTier = 'none';

  if (playsBoardOnly && cat <= HAND_CATEGORIES.TWO_PAIR) {
    madeStrength = 0.12 + (hole[0].value / 14) * 0.08;
    pairTier = 'board-only';
  } else if (cat >= HAND_CATEGORIES.FOUR_OF_A_KIND) {
    madeStrength = 0.99;
    pairTier = 'monster';
  } else if (cat === HAND_CATEGORIES.FULL_HOUSE) {
    madeStrength = texture.isTripsOnBoard ? 0.88 : 0.96;
    pairTier = 'monster';
  } else if (cat === HAND_CATEGORIES.FLUSH) {
    const holeFlushSuitCards = hole.filter((h) =>
      evaluated.cards.some((ec) => ec === h.code)
    );
    const hiFlushHole = holeFlushSuitCards.length
      ? Math.max(...holeFlushSuitCards.map((c) => c.value))
      : 0;
    madeStrength = texture.fourFlushOnBoard
      ? 0.62 + (hiFlushHole / 14) * 0.3
      : 0.86 + (hiFlushHole / 14) * 0.09;
    pairTier = 'strong';
  } else if (cat === HAND_CATEGORIES.STRAIGHT) {
    madeStrength = texture.isMonotone || texture.fourFlushOnBoard ? 0.72 : 0.84;
    pairTier = 'strong';
  } else if (cat === HAND_CATEGORIES.THREE_OF_A_KIND) {
    const isPocketSet = hole[0].value === hole[1].value && boardValues.includes(hole[0].value);
    madeStrength = isPocketSet ? 0.85 : 0.76;
    if (texture.fourFlushOnBoard) madeStrength -= 0.14;
    pairTier = 'strong';
  } else if (cat === HAND_CATEGORIES.TWO_PAIR) {
    const holeMatches = hole.filter((h) => boardValues.includes(h.value)).length;
    if (holeMatches >= 2) madeStrength = 0.78;
    else if (hole[0].value === hole[1].value && hole[0].value > boardHigh) madeStrength = 0.72;
    else madeStrength = 0.56;
    if (texture.fourFlushOnBoard) madeStrength -= 0.15;
    pairTier = holeMatches >= 2 ? 'strong' : 'medium';
  } else if (cat === HAND_CATEGORIES.ONE_PAIR) {
    const isPocket = hole[0].value === hole[1].value;
    const pairRank = evaluated.tiebreakers[0];

    if (isPocket && pairRank > boardHigh) {
      madeStrength = 0.71 + ((pairRank - 10) / 14) * 0.08;
      pairTier = 'overpair';
    } else if (!isPocket && pairRank === boardHigh && hole.some((h) => h.value === boardHigh)) {
      const kicker = hole.find((h) => h.value !== boardHigh)?.value || 2;
      madeStrength = 0.56 + (kicker / 14) * 0.15;
      pairTier = kicker >= 11 ? 'top-pair-good' : 'top-pair-weak';
    } else if (isPocket && pairRank > boardSecond) {
      madeStrength = 0.50;
      pairTier = 'second-pair';
    } else if (!isPocket && pairRank === boardSecond && hole.some((h) => h.value === boardSecond)) {
      const kicker = hole.find((h) => h.value !== boardSecond)?.value || 2;
      madeStrength = 0.42 + (kicker / 14) * 0.08;
      pairTier = 'second-pair';
    } else if (hole.some((h) => h.value === pairRank)) {
      madeStrength = 0.34;
      pairTier = 'weak-pair';
    } else {
      madeStrength = 0.18 + (hole[0].value / 14) * 0.1;
      pairTier = 'board-only';
    }
  } else {
    madeStrength = 0.10 + (hole[0].value / 14) * 0.12 + (overcards * 0.03);
    pairTier = 'air';
  }

  const streetMult = boardCards.length === 3 ? 1.0 : boardCards.length === 4 ? 0.55 : 0;
  let drawStrength = 0;
  if (flushDraw && oesd) drawStrength = 0.34 * streetMult;
  else if (nutFlushDraw) drawStrength = 0.24 * streetMult;
  else if (flushDraw) drawStrength = 0.20 * streetMult;
  else if (oesd) drawStrength = 0.18 * streetMult;
  else if (gutshot) drawStrength = 0.08 * streetMult;

  const effectiveStrength = Math.max(
    0.05,
    Math.min(0.99, Math.max(madeStrength, madeStrength * 0.85 + drawStrength))
  );

  let hasNutBlocker = false;
  if (texture.flushDrawPossible) {
    const suitCounts = {};
    for (const c of board) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
    const flushSuit = Object.entries(suitCounts).find(([, n]) => n >= 3)?.[0];
    if (flushSuit && hole.some((h) => h.suit === flushSuit && h.value >= 13)) {
      hasNutBlocker = true;
    }
  }

  return {
    evaluated,
    texture,
    madeStrength: Math.max(0.05, Math.min(0.99, madeStrength)),
    drawStrength,
    effectiveStrength,
    pairTier,
    draws: {
      flushDraw,
      nutFlushDraw,
      oesd,
      gutshot,
      comboDraw: flushDraw && (oesd || gutshot),
      overcards,
    },
    hasNutBlocker,
  };
}

/**
 * Summarize a single conspirator's hand into a concise label for the AR Glasses HUD.
 */
export function describeConspiratorHand(holeCards, boardCards) {
  if (!holeCards || holeCards.length < 2) return '';
  if (boardCards && boardCards.length >= 3) {
    const post = analyzePostflopHand(holeCards, boardCards);
    const drawTags = [];
    if (post.draws.comboDraw) drawTags.push('Combo Draw');
    else {
      if (post.draws.nutFlushDraw) drawTags.push('Nut Flush Draw');
      else if (post.draws.flushDraw) drawTags.push('Flush Draw');
      if (post.draws.oesd) drawTags.push('OESD');
      else if (post.draws.gutshot) drawTags.push('Gutshot');
    }
    return post.evaluated.shortLabel + (drawTags.length ? ` + ${drawTags.join(', ')}` : '');
  }
  return evaluateHand(holeCards).shortLabel;
}
