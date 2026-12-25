import { parseCard, VALUE_TO_NAME, VALUE_TO_PLURAL } from './cards.js';

/**
 * Exact 5, 6, or 7-card Texas Hold'em hand evaluator.
 */
export const HAND_CATEGORIES = {
  HIGH_CARD: 0,
  ONE_PAIR: 1,
  TWO_PAIR: 2,
  THREE_OF_A_KIND: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  FOUR_OF_A_KIND: 7,
  STRAIGHT_FLUSH: 8,
};

export const CATEGORY_NAMES = [
  'High Card',
  'One Pair',
  'Two Pair',
  'Three of a Kind',
  'Straight',
  'Flush',
  'Full House',
  'Four of a Kind',
  'Straight Flush',
];

const POW15 = [1, 15, 225, 3375, 50625, 759375];

function encodeScore(category, tiebreakers) {
  let score = category * POW15[5];
  for (let i = 0; i < 5; i++) {
    score += (tiebreakers[i] || 0) * POW15[4 - i];
  }
  return score;
}

function getStraightHigh(sortedDescValues) {
  for (let i = 0; i < 4; i++) {
    if (sortedDescValues[i] === sortedDescValues[i + 1]) return 0;
  }
  if (sortedDescValues[0] - sortedDescValues[4] === 4) {
    return sortedDescValues[0];
  }
  if (
    sortedDescValues[0] === 14 &&
    sortedDescValues[1] === 5 &&
    sortedDescValues[2] === 4 &&
    sortedDescValues[3] === 3 &&
    sortedDescValues[4] === 2
  ) {
    return 5;
  }
  return 0;
}

function evaluateFiveParsed(cards) {
  const sorted = [...cards].sort((a, b) => b.value - a.value);
  const values = sorted.map((c) => c.value);

  const isFlush =
    sorted[0].suit === sorted[1].suit &&
    sorted[0].suit === sorted[2].suit &&
    sorted[0].suit === sorted[3].suit &&
    sorted[0].suit === sorted[4].suit;

  const straightHigh = getStraightHigh(values);

  if (isFlush && straightHigh > 0) {
    const isRoyal = straightHigh === 14;
    const tb = [straightHigh, 0, 0, 0, 0];
    return {
      category: HAND_CATEGORIES.STRAIGHT_FLUSH,
      score: encodeScore(HAND_CATEGORIES.STRAIGHT_FLUSH, tb),
      tiebreakers: tb,
      label: isRoyal ? 'Royal Flush' : `Straight Flush, ${VALUE_TO_NAME[straightHigh]} High`,
      shortLabel: isRoyal ? 'Royal Flush' : 'Straight Flush',
      cards: sorted.map((c) => c.code),
    };
  }

  const counts = new Map();
  for (const v of values) {
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  if (groups[0][1] === 4) {
    const quad = groups[0][0];
    const kicker = groups[1][0];
    const tb = [quad, kicker, 0, 0, 0];
    return {
      category: HAND_CATEGORIES.FOUR_OF_A_KIND,
      score: encodeScore(HAND_CATEGORIES.FOUR_OF_A_KIND, tb),
      tiebreakers: tb,
      label: `Four of a Kind, ${VALUE_TO_PLURAL[quad]}`,
      shortLabel: `Quads (${VALUE_TO_PLURAL[quad]})`,
      cards: sorted.map((c) => c.code),
    };
  }

  if (groups[0][1] === 3 && groups[1][1] === 2) {
    const trips = groups[0][0];
    const pair = groups[1][0];
    const tb = [trips, pair, 0, 0, 0];
    return {
      category: HAND_CATEGORIES.FULL_HOUSE,
      score: encodeScore(HAND_CATEGORIES.FULL_HOUSE, tb),
      tiebreakers: tb,
      label: `Full House, ${VALUE_TO_PLURAL[trips]} full of ${VALUE_TO_PLURAL[pair]}`,
      shortLabel: 'Full House',
      cards: sorted.map((c) => c.code),
    };
  }

  if (isFlush) {
    const tb = values;
    return {
      category: HAND_CATEGORIES.FLUSH,
      score: encodeScore(HAND_CATEGORIES.FLUSH, tb),
      tiebreakers: tb,
      label: `Flush, ${VALUE_TO_NAME[values[0]]} High`,
      shortLabel: `Flush (${VALUE_TO_NAME[values[0]]} High)`,
      cards: sorted.map((c) => c.code),
    };
  }

  if (straightHigh > 0) {
    const tb = [straightHigh, 0, 0, 0, 0];
    return {
      category: HAND_CATEGORIES.STRAIGHT,
      score: encodeScore(HAND_CATEGORIES.STRAIGHT, tb),
      tiebreakers: tb,
      label: `Straight, ${VALUE_TO_NAME[straightHigh]} High`,
      shortLabel: `Straight (${VALUE_TO_NAME[straightHigh]} High)`,
      cards: sorted.map((c) => c.code),
    };
  }

  if (groups[0][1] === 3) {
    const trips = groups[0][0];
    const k1 = groups[1][0];
    const k2 = groups[2][0];
    const tb = [trips, k1, k2, 0, 0];
    return {
      category: HAND_CATEGORIES.THREE_OF_A_KIND,
      score: encodeScore(HAND_CATEGORIES.THREE_OF_A_KIND, tb),
      tiebreakers: tb,
      label: `Three of a Kind, ${VALUE_TO_PLURAL[trips]}`,
      shortLabel: `Trips (${VALUE_TO_PLURAL[trips]})`,
      cards: sorted.map((c) => c.code),
    };
  }

  if (groups[0][1] === 2 && groups[1][1] === 2) {
    const hiPair = groups[0][0];
    const loPair = groups[1][0];
    const kicker = groups[2][0];
    const tb = [hiPair, loPair, kicker, 0, 0];
    return {
      category: HAND_CATEGORIES.TWO_PAIR,
      score: encodeScore(HAND_CATEGORIES.TWO_PAIR, tb),
      tiebreakers: tb,
      label: `Two Pair, ${VALUE_TO_PLURAL[hiPair]} & ${VALUE_TO_PLURAL[loPair]}`,
      shortLabel: 'Two Pair',
      cards: sorted.map((c) => c.code),
    };
  }

  if (groups[0][1] === 2) {
    const pair = groups[0][0];
    const k1 = groups[1][0];
    const k2 = groups[2][0];
    const k3 = groups[3][0];
    const tb = [pair, k1, k2, k3, 0];
    return {
      category: HAND_CATEGORIES.ONE_PAIR,
      score: encodeScore(HAND_CATEGORIES.ONE_PAIR, tb),
      tiebreakers: tb,
      label: `Pair of ${VALUE_TO_PLURAL[pair]}`,
      shortLabel: `Pair of ${VALUE_TO_PLURAL[pair]}`,
      cards: sorted.map((c) => c.code),
    };
  }

  const tb = values;
  return {
    category: HAND_CATEGORIES.HIGH_CARD,
    score: encodeScore(HAND_CATEGORIES.HIGH_CARD, tb),
    tiebreakers: tb,
    label: `${VALUE_TO_NAME[values[0]]} High`,
    shortLabel: `${VALUE_TO_NAME[values[0]]} High`,
    cards: sorted.map((c) => c.code),
  };
}

export function evaluateHand(cardCodes) {
  if (!Array.isArray(cardCodes) || cardCodes.length < 2) {
    throw new Error('evaluateHand requires at least 2 cards');
  }
  const parsed = cardCodes.map(parseCard);

  if (parsed.length < 5) {
    const sorted = [...parsed].sort((a, b) => b.value - a.value);
    if (sorted.length === 2 && sorted[0].value === sorted[1].value) {
      return {
        category: HAND_CATEGORIES.ONE_PAIR,
        score: encodeScore(HAND_CATEGORIES.ONE_PAIR, [sorted[0].value, 0, 0, 0, 0]),
        tiebreakers: [sorted[0].value],
        label: `Pocket ${VALUE_TO_PLURAL[sorted[0].value]}`,
        shortLabel: `Pocket ${VALUE_TO_PLURAL[sorted[0].value]}`,
        cards: sorted.map((c) => c.code),
      };
    }
    return {
      category: HAND_CATEGORIES.HIGH_CARD,
      score: encodeScore(HAND_CATEGORIES.HIGH_CARD, sorted.map((c) => c.value)),
      tiebreakers: sorted.map((c) => c.value),
      label: `${VALUE_TO_NAME[sorted[0].value]} High`,
      shortLabel: `${VALUE_TO_NAME[sorted[0].value]} High`,
      cards: sorted.map((c) => c.code),
    };
  }

  if (parsed.length === 5) {
    return evaluateFiveParsed(parsed);
  }

  let best = null;
  const n = parsed.length;
  for (let a = 0; a < n - 4; a++) {
    for (let b = a + 1; b < n - 3; b++) {
      for (let c = b + 1; c < n - 2; c++) {
        for (let d = c + 1; d < n - 1; d++) {
          for (let e = d + 1; e < n; e++) {
            const res = evaluateFiveParsed([
              parsed[a],
              parsed[b],
              parsed[c],
              parsed[d],
              parsed[e],
            ]);
            if (!best || res.score > best.score) {
              best = res;
            }
          }
        }
      }
    }
  }
  return best;
}

export function compareEvaluatedHands(a, b) {
  return a.score - b.score;
}
