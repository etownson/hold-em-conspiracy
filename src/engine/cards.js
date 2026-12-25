/**
 * Standard 52-card deck utilities for No-Limit Texas Hold'em.
 * Card codes: rank (2-9, T, J, Q, K, A) + suit (s, h, d, c), e.g., "As", "Td", "7c".
 */

export const SUITS = ['s', 'h', 'd', 'c'];
export const SUIT_SYMBOLS = {
  s: '♠',
  h: '♥',
  d: '♦',
  c: '♣',
};
export const SUIT_NAMES = {
  s: 'Spades',
  h: 'Hearts',
  d: 'Diamonds',
  c: 'Clubs',
};

export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
export const RANK_VALUES = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

export const VALUE_TO_RANK = Object.fromEntries(
  Object.entries(RANK_VALUES).map(([r, v]) => [v, r])
);

export const VALUE_TO_NAME = {
  2: 'Two',
  3: 'Three',
  4: 'Four',
  5: 'Five',
  6: 'Six',
  7: 'Seven',
  8: 'Eight',
  9: 'Nine',
  10: 'Ten',
  11: 'Jack',
  12: 'Queen',
  13: 'King',
  14: 'Ace',
};

export const VALUE_TO_PLURAL = {
  2: 'Twos',
  3: 'Threes',
  4: 'Fours',
  5: 'Fives',
  6: 'Sixes',
  7: 'Sevens',
  8: 'Eights',
  9: 'Nines',
  10: 'Tens',
  11: 'Jacks',
  12: 'Queens',
  13: 'Kings',
  14: 'Aces',
};

export function parseCard(code) {
  if (!code || code.length !== 2) {
    throw new Error(`Invalid card code: ${code}`);
  }
  const rank = code[0];
  const suit = code[1];
  const value = RANK_VALUES[rank];
  if (!value || !SUIT_SYMBOLS[suit]) {
    throw new Error(`Invalid card code: ${code}`);
  }
  return { code, rank, suit, value };
}

export function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push(`${rank}${suit}`);
    }
  }
  return deck;
}

export function shuffleDeck(deck = createDeck(), rng = Math.random) {
  const arr = [...deck];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function formatCard(code) {
  const rank = code[0] === 'T' ? '10' : code[0];
  return `${rank}${SUIT_SYMBOLS[code[1]]}`;
}

export function formatCards(cards) {
  return cards.map(formatCard).join(' ');
}

export function holeHandCode(c1, c2) {
  const p1 = parseCard(c1);
  const p2 = parseCard(c2);
  const [hi, lo] = p1.value >= p2.value ? [p1, p2] : [p2, p1];
  if (hi.value === lo.value) {
    return `${hi.rank}${lo.rank}`;
  }
  return `${hi.rank}${lo.rank}${hi.suit === lo.suit ? 's' : 'o'}`;
}
