/**
 * Hold-em Conspiracy Event Catalog across 5 Escalating Wealth Tiers ($10k -> $1M).
 *
 * All monetary figures are integer CENTS ($1 = 100 cents).
 * Every table is strictly 5-max: You + Your Friend vs 3 Obnoxious Rich Opponents.
 *
 * Four event formats:
 * 1. cash   - Private Cash Tables (flexible buy-in per seat, top-up, cash out anytime)
 * 2. sng    - 5-Seat High-Roller SNGs (Top 2 paid; knock out all 3 rich players to sweep 100%)
 * 3. bounty - 5-Seat Rich-Target Bounty Showdowns (50% prize pool + 50% instant cash bounty per KO)
 * 4. mtt    - Multi-Table Rich-People Galas (15-35 entrants across 5-max tables, huge top prizes)
 */

export const FORMAT_META = {
  cash: {
    id: 'cash',
    label: 'Private Cash Game',
    shortLabel: 'Cash',
    color: '#38bdf8',
    description: 'Flexible 5-max cash table. Buy in both seats, top up between hands, or cash out anytime.',
  },
  sng: {
    id: 'sng',
    label: '5-Seat Private SNG',
    shortLabel: '5-Max SNG',
    color: '#10b981',
    description: 'Single-table 5-seat freezeout paying Top 2 (65%/35%). Eliminate all 3 rich players to sweep the entire pool.',
  },
  bounty: {
    id: 'bounty',
    label: 'Bounty Knockout',
    shortLabel: 'Bounty KO',
    color: '#f43f5e',
    description: 'Half of every buy-in sits as a live cash bounty on each rich target’s head—pocket it the instant you bust them.',
  },
  mtt: {
    id: 'mtt',
    label: 'Multi-Table Gala',
    shortLabel: 'Gala MTT',
    color: '#f59e0b',
    description: 'Multi-table 5-max rich-people invitational with rising blinds, antes, bubble pressure, and massive scores.',
  },
};

export const WEALTH_TIERS = [
  {
    tier: 1,
    name: 'Tier I · Suburban Country Club',
    subtitle: 'Entry-level golf-cart millionaires & local trust-fund heirs ($10k+ roll)',
    recommendedBankroll: 1000000, // $10k
    badgeColor: '#34d399',
  },
  {
    tier: 2,
    name: 'Tier II · Silicon Valley Founder Loft',
    subtitle: 'Series-B disruptors, biohackers & crypto grifters ($25k+ roll)',
    recommendedBankroll: 2500000, // $25k
    badgeColor: '#38bdf8',
  },
  {
    tier: 3,
    name: 'Tier III · Aspen Private Jet Chalet',
    subtitle: 'Hedge fund quants, private-equity raiders & pharma barons ($80k+ roll)',
    recommendedBankroll: 8000000, // $80k
    badgeColor: '#a78bfa',
  },
  {
    tier: 4,
    name: 'Tier IV · Monaco Superyacht Salon',
    subtitle: 'Offshore dynasts, shipping scions & art-freeport oligarchs ($250k+ roll)',
    recommendedBankroll: 25000000, // $250k
    badgeColor: '#fbbf24',
  },
  {
    tier: 5,
    name: 'Tier V · Billionaire Island Inner Sanctum',
    subtitle: 'Apex sovereign billionaires — one big score clears the $1,000,000 heist ($500k+ roll)',
    recommendedBankroll: 50000000, // $500k
    badgeColor: '#f43f5e',
  },
];

export const BLIND_STRUCTURES = {
  sng: [
    { sb: 25, bb: 50, ante: 0 },
    { sb: 50, bb: 100, ante: 0 },
    { sb: 75, bb: 150, ante: 15 },
    { sb: 100, bb: 200, ante: 25 },
    { sb: 150, bb: 300, ante: 40 },
    { sb: 250, bb: 500, ante: 60 },
    { sb: 400, bb: 800, ante: 100 },
    { sb: 600, bb: 1200, ante: 150 },
    { sb: 1000, bb: 2000, ante: 250 },
    { sb: 1500, bb: 3000, ante: 400 },
  ],
  gala: [
    { sb: 25, bb: 50, ante: 0 },
    { sb: 50, bb: 100, ante: 0 },
    { sb: 75, bb: 150, ante: 15 },
    { sb: 100, bb: 200, ante: 25 },
    { sb: 150, bb: 300, ante: 40 },
    { sb: 200, bb: 400, ante: 50 },
    { sb: 300, bb: 600, ante: 75 },
    { sb: 500, bb: 1000, ante: 125 },
    { sb: 750, bb: 1500, ante: 200 },
    { sb: 1000, bb: 2000, ante: 250 },
    { sb: 1500, bb: 3000, ante: 400 },
    { sb: 2500, bb: 5000, ante: 600 },
    { sb: 4000, bb: 8000, ante: 1000 },
  ],
};

export const EVENT_CATALOG = {
  // =========================================================================
  // TIER 1 — SUBURBAN COUNTRY CLUB ($10k Starting Bankroll)
  // =========================================================================
  cash_country_club: {
    id: 'cash_country_club',
    tier: 1,
    name: '$5 / $10 Country Club Veranda',
    venue: 'Briarwood Estates Members Lounge',
    format: 'cash',
    smallBlind: 500,
    bigBlind: 1000,
    chipUnit: 500,
    minBuyIn: 50000,       // $500 per seat ($1,000 combined)
    maxBuyIn: 150000,      // $1,500 per seat ($3,000 combined)
    defaultBuyIn: 100000,  // $1,000 per seat ($2,000 combined)
    seatsPerTable: 5,
    rakePercent: 0,
    rakeCap: 0,
    difficulty: 1,
    difficultyLabel: 'Soft Heist',
    feltTheme: 'emerald',
    description: 'Rake-free private dining room table. Ideal testing ground for your newly soldered AR glasses.',
  },
  sng_golf_veranda: {
    id: 'sng_golf_veranda',
    tier: 1,
    name: '$500 Golf-Cart Barons 5-Max',
    venue: 'Briarwood Trophy Room',
    format: 'sng',
    buyIn: 50000, // $500 per seat ($1,000 combined)
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 3000,
    handsPerLevel: 8,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 1,
    difficultyLabel: 'Soft',
    feltTheme: 'emerald',
    description: '5-seat country-club freezeout ($2,500 pool). Clear all 3 rich seats to sweep 100% of the prize pool.',
  },
  bounty_tennis_social: {
    id: 'bounty_tennis_social',
    tier: 1,
    name: '$750 Donor Social Bounty',
    venue: 'Greenwich Tennis Pavilion',
    format: 'bounty',
    buyIn: 75000, // $750 per seat ($1,500 combined)
    bountyPerPlayer: 37500, // $375 cash bounty per knockout
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 3500,
    handsPerLevel: 8,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 2,
    difficultyLabel: 'Splashy',
    feltTheme: 'home',
    description: 'Half the buy-in goes into Top-2 prizes, half is an instant $375 cash bounty on every rich target.',
  },
  mtt_charity_gala: {
    id: 'mtt_charity_gala',
    tier: 1,
    name: '$1,000 Tax-Writeoff Charity Gala',
    venue: 'Heritage Conservatory Ballroom',
    format: 'mtt',
    buyIn: 100000, // $1,000 per seat ($2,000 combined)
    seatsPerTable: 5,
    totalPlayers: 15, // 3 tables of 5
    paidPlaces: 4,
    startingStack: 4000,
    handsPerLevel: 9,
    blindStructure: 'gala',
    difficulty: 2,
    difficultyLabel: '3-Table Gala',
    feltTheme: 'championship',
    description: '15-player charity gala ($15,000 pool) where donors brag about write-offs while you quietly drain the field.',
  },

  // =========================================================================
  // TIER 2 — SILICON VALLEY FOUNDER LOFT ($25k+ Roll)
  // =========================================================================
  cash_founder_loft: {
    id: 'cash_founder_loft',
    tier: 2,
    name: '$25 / $50 Founder Loft Cash',
    venue: 'Woodside Glass Penthouse',
    format: 'cash',
    smallBlind: 2500,
    bigBlind: 5000,
    chipUnit: 500,
    minBuyIn: 200000,      // $2,000 per seat
    maxBuyIn: 600000,      // $6,000 per seat
    defaultBuyIn: 350000,  // $3,500 per seat
    seatsPerTable: 5,
    rakePercent: 0.02,
    rakeCap: 1500,
    difficulty: 2,
    difficultyLabel: 'Action-Heavy',
    feltTheme: 'championship',
    description: 'Deep-pocketed tech founders trading startup equity stories and spewing 3-bets with air.',
  },
  sng_series_a_sng: {
    id: 'sng_series_a_sng',
    tier: 2,
    name: '$2,500 Series-A Shark Tank',
    venue: 'Sand Hill Private Cellar',
    format: 'sng',
    buyIn: 250000, // $2,500 per seat ($5,000 combined)
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 4000,
    handsPerLevel: 9,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 3,
    difficultyLabel: 'Competitive',
    feltTheme: 'championship',
    description: 'High-ego 5-seat freezeout ($12,500 pool). Coordinate blocker traps to squeeze VCs out of big pots.',
  },
  bounty_vc_hunt: {
    id: 'bounty_vc_hunt',
    tier: 2,
    name: '$3,000 Unicorn Hunter Bounty',
    venue: 'Palo Alto Stealth Salon',
    format: 'bounty',
    buyIn: 300000,          // $3,000 per seat ($6,000 combined)
    bountyPerPlayer: 150000, // $1,500 cash bounty per knockout
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 4000,
    handsPerLevel: 8,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 3,
    difficultyLabel: 'High Action',
    feltTheme: 'emerald',
    description: 'Every rich founder you felt drops an instant $1,500 bounty straight into your shared heist fund.',
  },
  mtt_venture_summit: {
    id: 'mtt_venture_summit',
    tier: 2,
    name: '$4,000 Venture Summit Invitational',
    venue: 'Napa Valley Founders Retreat',
    format: 'mtt',
    buyIn: 400000, // $4,000 per seat ($8,000 combined)
    seatsPerTable: 5,
    totalPlayers: 25, // 5 tables of 5
    paidPlaces: 5,
    startingStack: 5000,
    handsPerLevel: 10,
    blindStructure: 'gala',
    difficulty: 3,
    difficultyLabel: '5-Table Gala',
    feltTheme: 'championship',
    description: '25-player invitation-only summit ($100,000 pool). A final-table sweep vaults you into Aspen stakes.',
  },

  // =========================================================================
  // TIER 3 — ASPEN PRIVATE JET CHALET ($80k+ Roll)
  // =========================================================================
  cash_aspen_chalet: {
    id: 'cash_aspen_chalet',
    tier: 3,
    name: '$50 / $100 Aspen Chalet Cash',
    venue: 'Red Mountain Heli-Ski Lodge',
    format: 'cash',
    smallBlind: 5000,
    bigBlind: 10000,
    chipUnit: 1000,
    minBuyIn: 500000,      // $5,000 per seat
    maxBuyIn: 1500000,     // $15,000 per seat
    defaultBuyIn: 1000000, // $10,000 per seat
    seatsPerTable: 5,
    rakePercent: 0.02,
    rakeCap: 3000,
    difficulty: 3,
    difficultyLabel: 'Tough + Deep',
    feltTheme: 'home',
    description: 'Fireside high-stakes cash after heli-skiing. Steep swings against arrogant hedge-fund bosses.',
  },
  sng_heli_ski_sng: {
    id: 'sng_heli_ski_sng',
    tier: 3,
    name: '$10,000 Alpine High-Roller 5-Max',
    venue: 'Snowmass Private Vault',
    format: 'sng',
    buyIn: 1000000, // $10,000 per seat ($20,000 combined)
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 5000,
    handsPerLevel: 9,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 4,
    difficultyLabel: 'Tough',
    feltTheme: 'vip',
    description: '$50,000 single-table freezeout. Sweep the rich seats to clear +$30k net in one sit-down.',
  },
  bounty_chalet_ko: {
    id: 'bounty_chalet_ko',
    tier: 3,
    name: '$12,500 Private-Equity Bounty',
    venue: 'Aspen Ridge Members Vault',
    format: 'bounty',
    buyIn: 1250000,          // $12,500 per seat ($25,000 combined)
    bountyPerPlayer: 625000, // $6,250 instant cash bounty
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 5000,
    handsPerLevel: 9,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 4,
    difficultyLabel: 'Cutthroat',
    feltTheme: 'vip',
    description: 'Strip assets right back from the asset strippers: $6,250 live cash bounty on every rich elimination.',
  },
  mtt_alpine_classic: {
    id: 'mtt_alpine_classic',
    tier: 3,
    name: '$15,000 Davos Alpine Invitational',
    venue: 'St. Moritz Sovereign Pavilion',
    format: 'mtt',
    buyIn: 1500000, // $15,000 per seat ($30,000 combined)
    seatsPerTable: 5,
    totalPlayers: 30, // 6 tables of 5
    paidPlaces: 6,
    startingStack: 6000,
    handsPerLevel: 10,
    blindStructure: 'gala',
    difficulty: 4,
    difficultyLabel: '6-Table Gala',
    feltTheme: 'championship',
    description: '30 ultra-wealthy panelists battling over a $450,000 pool. Over $160k up top for 1st place.',
  },

  // =========================================================================
  // TIER 4 — MONACO SUPERYACHT SALON ($250k+ Roll)
  // =========================================================================
  cash_monaco_yacht: {
    id: 'cash_monaco_yacht',
    tier: 4,
    name: '$200 / $400 Superyacht Cash',
    venue: 'M/Y Sovereign — Port Hercule',
    format: 'cash',
    smallBlind: 20000,
    bigBlind: 40000,
    chipUnit: 5000,
    minBuyIn: 2000000,      // $20,000 per seat
    maxBuyIn: 6000000,      // $60,000 per seat
    defaultBuyIn: 4000000,  // $40,000 per seat
    seatsPerTable: 5,
    rakePercent: 0.01,
    rakeCap: 5000,
    difficulty: 4,
    difficultyLabel: 'Elite VIP',
    feltTheme: 'vip',
    description: 'International-waters nosebleed ring game aboard a 280-foot yacht. Massive pots, zero mercy.',
  },
  sng_harbor_vip: {
    id: 'sng_harbor_vip',
    tier: 4,
    name: '$35,000 Port Hercule 5-Max',
    venue: 'Monte Carlo Salon Privé',
    format: 'sng',
    buyIn: 3500000, // $35,000 per seat ($70,000 combined)
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 6000,
    handsPerLevel: 10,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 4,
    difficultyLabel: 'High Roller',
    feltTheme: 'vip',
    description: '$175,000 five-handed salon freezeout. Outmaneuver three billionaire whales and sweep the whole vault.',
  },
  bounty_yacht_raid: {
    id: 'bounty_yacht_raid',
    tier: 4,
    name: '$40,000 Superyacht Bounty Raid',
    venue: 'Cap-Ferrat Offshore Deck',
    format: 'bounty',
    buyIn: 4000000,           // $40,000 per seat ($80,000 combined)
    bountyPerPlayer: 2000000, // $20,000 bounty per knockout
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 6000,
    handsPerLevel: 9,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 5,
    difficultyLabel: 'Ruthless',
    feltTheme: 'vip',
    description: 'Huge $20,000 instant cash bounties on every rich head plus a $100,000 main prize pool.',
  },
  mtt_mediterranean_hr: {
    id: 'mtt_mediterranean_hr',
    tier: 4,
    name: '$35,000 Mediterranean Super High Roller',
    venue: 'Monaco Grand Casino Atrium',
    format: 'mtt',
    buyIn: 3500000, // $35,000 per seat ($70,000 combined)
    seatsPerTable: 5,
    totalPlayers: 35, // 7 tables of 5
    paidPlaces: 7,
    startingStack: 8000,
    handsPerLevel: 11,
    blindStructure: 'gala',
    difficulty: 5,
    difficultyLabel: '7-Table Super HR',
    feltTheme: 'vip',
    description: '$1,225,000 prize pool across 7 five-max tables. A 1st+2nd sweep pays over $640,000 in one night.',
  },

  // =========================================================================
  // TIER 5 — BILLIONAIRE ISLAND INNER SANCTUM ($500k+ Roll)
  // =========================================================================
  cash_inner_sanctum: {
    id: 'cash_inner_sanctum',
    tier: 5,
    name: '$500 / $1,000 Inner Sanctum Cash',
    venue: 'Private Atoll Vault Room',
    format: 'cash',
    smallBlind: 50000,
    bigBlind: 100000,
    chipUnit: 10000,
    minBuyIn: 5000000,       // $50,000 per seat ($100k combined)
    maxBuyIn: 15000000,      // $150,000 per seat ($300k combined)
    defaultBuyIn: 10000000,  // $100,000 per seat ($200k combined)
    seatsPerTable: 5,
    rakePercent: 0,
    rakeCap: 0,
    difficulty: 5,
    difficultyLabel: 'Apex Stakes',
    feltTheme: 'vip',
    description: 'Rake-free billionaire cash game. One doubled-up monster pot can push your heist across $1,000,000.',
  },
  sng_oligarch_table: {
    id: 'sng_oligarch_table',
    tier: 5,
    name: '$100,000 Oligarch 5-Max Table',
    venue: 'Sovereign Atoll Observatory',
    format: 'sng',
    buyIn: 10000000, // $100,000 per seat ($200k combined)
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 10000,
    handsPerLevel: 10,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 5,
    difficultyLabel: 'Oligarch',
    feltTheme: 'vip',
    description: 'Half-million-dollar 5-seat freezeout ($500,000 pool). Sweep the rich and pocket +$300k net.',
  },
  bounty_billionaire_ko: {
    id: 'bounty_billionaire_ko',
    tier: 5,
    name: '$125,000 Eat-the-Rich Bounty',
    venue: 'Sovereign Atoll Penthouse',
    format: 'bounty',
    buyIn: 12500000,           // $125,000 per seat ($250k combined)
    bountyPerPlayer: 6250000,  // $62,500 cash bounty per knockout
    seatsPerTable: 5,
    totalPlayers: 5,
    startingStack: 10000,
    handsPerLevel: 10,
    blindStructure: 'sng',
    payoutSplits: [0.65, 0.35],
    difficulty: 5,
    difficultyLabel: 'Max Heat',
    feltTheme: 'vip',
    description: '$62,500 instant bounty per rich elimination plus a $312,500 main prize pool.',
  },
  mtt_apex_main_event: {
    id: 'mtt_apex_main_event',
    tier: 5,
    name: '$100,000 Sovereign Island Main Event',
    venue: 'The Apex Amphitheater',
    format: 'mtt',
    buyIn: 10000000, // $100,000 per seat ($200k combined)
    seatsPerTable: 5,
    totalPlayers: 25, // 5 tables of 5
    paidPlaces: 5,
    startingStack: 12000,
    handsPerLevel: 11,
    blindStructure: 'gala',
    difficulty: 5,
    difficultyLabel: 'Final Heist',
    feltTheme: 'vip',
    description: 'The ultimate $2,500,000 billionaire invitational. Taking 1st place alone clears the $1,000,000 heist goal.',
  },
};

export const ALL_EVENTS = Object.values(EVENT_CATALOG);

export function getEventsByTier(tier) {
  return ALL_EVENTS.filter((ev) => ev.tier === tier);
}

/**
 * Combined 2-seat minimum entry cost for You + Your Friend.
 */
export function getCombinedMinEntry(ev) {
  return ev.format === 'cash' ? ev.minBuyIn * 2 : ev.buyIn * 2;
}

/**
 * Assess bankroll risk of a combined 2-seat entry relative to shared bankroll.
 */
export function assessBankrollRisk(combinedEntryCents, bankrollCents) {
  if (bankrollCents < combinedEntryCents) {
    return {
      level: 'unaffordable',
      label: 'Insufficient Bankroll',
      color: '#64748b',
      pct: 100,
    };
  }
  const pct = (combinedEntryCents / Math.max(1, bankrollCents)) * 100;
  if (pct <= 12) {
    return { level: 'safe', label: `Safe (${pct.toFixed(0)}% BR)`, color: '#10b981', pct };
  }
  if (pct <= 25) {
    return { level: 'moderate', label: `Shot-Take (${pct.toFixed(0)}% BR)`, color: '#f59e0b', pct };
  }
  if (pct <= 50) {
    return { level: 'risky', label: `High Risk (${pct.toFixed(0)}% BR)`, color: '#fb923c', pct };
  }
  return { level: 'danger', label: `All-In Heist (${pct.toFixed(0)}% BR)`, color: '#ef4444', pct };
}
