/**
 * Hold-em Conspiracy Campaign State, Combined Bankroll Economy ($10k -> $1M),
 * Ledger, Stats, and Anytime JSON Import/Export.
 *
 * All money values are integer CENTS ($1.00 = 100).
 * NOTE: LLM settings & API keys are stored separately and NEVER included in exported saves.
 */

export const STORAGE_KEY = 'holdem_conspiracy_state_v1';
export const ACTIVE_SESSION_KEY = 'holdem_conspiracy_active_session_v1';

export const HEIST_CONFIG = {
  startingBankroll: 1000000,   // $10,000 combined starting bankroll
  targetBankroll: 100000000,   // $1,000,000 heist target
  bailoutThreshold: 100000,    // Below $1,000 (minimum 2-seat entry), offer bailout
  bailoutAmount: 500000,       // $5,000 emergency friends crowdfund reload
};

export function formatMoney(cents, { showSign = false, forceDecimals = false, compact = false } = {}) {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const dollars = abs / 100;

  if (compact && dollars >= 1000000) {
    const val = (dollars / 1000000).toFixed(2).replace(/\.00$/, '');
    const sign = neg ? '-' : showSign && abs > 0 ? '+' : '';
    return `${sign}$${val}M`;
  }
  if (compact && dollars >= 10000) {
    const val = (dollars / 1000).toFixed(1).replace(/\.0$/, '');
    const sign = neg ? '-' : showSign && abs > 0 ? '+' : '';
    return `${sign}$${val}k`;
  }

  const hasCents = abs % 100 !== 0;
  const formatted = dollars.toLocaleString('en-US', {
    minimumFractionDigits: forceDecimals || hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  });
  if (neg) return `-$${formatted}`;
  if (showSign && abs > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function formatTableAmount(amount, { isCash = false, showBB = false, bigBlind = 1 } = {}) {
  if (showBB && bigBlind > 0) {
    const bbs = amount / bigBlind;
    const text = bbs >= 100 ? Math.round(bbs).toString() : bbs.toFixed(1).replace(/\.0$/, '');
    return `${text} BB`;
  }
  if (isCash) {
    return formatMoney(amount);
  }
  return Math.round(amount).toLocaleString('en-US');
}

export function createInitialCareerState({ p1Name = 'You', p2Name = 'Partner' } = {}) {
  return {
    version: 1,
    sessionNum: 1,
    teamNames: {
      p1: p1Name,
      p2: p2Name,
    },
    bankroll: HEIST_CONFIG.startingBankroll,
    netProfit: 0,
    totalBountiesWon: 0,
    bailoutsTaken: 0,
    bailoutTotal: 0,
    heistCompleted: false,
    heistCompletedAtSession: null,
    richFeltedIds: [], // unique opponent IDs knocked out / felted across the campaign
    ledger: [
      {
        id: 'init',
        sessionNum: 1,
        type: 'init',
        title: 'Seed Fund & AR Glasses Prototype',
        format: 'bankroll',
        buyIn: 0,
        cashOut: HEIST_CONFIG.startingBankroll,
        net: 0,
        bounties: 0,
        bankrollAfter: HEIST_CONFIG.startingBankroll,
        details: 'Pooled $10,000 between you and your friend to launch the $1M redistribution heist.',
      },
    ],
    bankrollHistory: [
      {
        label: 'Start',
        bankroll: HEIST_CONFIG.startingBankroll,
        pokerProfit: 0,
      },
    ],
    stats: {
      eventsPlayed: 0,
      handsPlayed: 0,
      richKnockouts: 0,
      sweeps: 0,
      biggestSingleProfit: 0,
      biggestCashout: 0,
      cash: { sessions: 0, hands: 0, buyIns: 0, cashOuts: 0, netBB: 0 },
      sng: { played: 0, cashed: 0, sweeps: 0, buyIns: 0, cashOuts: 0 },
      bounty: { played: 0, cashed: 0, sweeps: 0, bountiesWon: 0, knockouts: 0, buyIns: 0, cashOuts: 0 },
      mtt: { played: 0, cashed: 0, wins: 0, sweeps: 0, bestFinish: null, buyIns: 0, cashOuts: 0 },
    },
    settings: {
      fourColorDeck: false,
      showBB: false,
      speed: 'normal', // normal | fast | turbo
      soundEnabled: true,
      showArchetypeHints: false,
    },
  };
}

export function getHeistProgress(state) {
  const target = HEIST_CONFIG.targetBankroll;
  const pct = Math.min(100, Math.max(0, (state.bankroll / target) * 100));
  const remaining = Math.max(0, target - state.bankroll);
  const reachedGoal = state.bankroll >= target;
  return {
    target,
    pct,
    remaining,
    reachedGoal,
  };
}

export function applyBailoutReload(state) {
  if (state.bankroll >= HEIST_CONFIG.bailoutThreshold) return false;
  const amt = HEIST_CONFIG.bailoutAmount;
  state.bankroll += amt;
  state.bailoutsTaken += 1;
  state.bailoutTotal += amt;
  state.sessionNum += 1;

  state.ledger.unshift({
    id: `bail_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    sessionNum: state.sessionNum,
    type: 'bailout',
    title: `Friends' Crowdfund Bailout #${state.bailoutsTaken}`,
    format: 'bankroll',
    buyIn: 0,
    cashOut: amt,
    net: 0,
    bounties: 0,
    bankrollAfter: state.bankroll,
    details: 'Friends pitched in $5,000 so you can get back to the tables and rob the rich.',
  });

  state.bankrollHistory.push({
    label: `S${state.sessionNum}`,
    bankroll: state.bankroll,
    pokerProfit: state.netProfit,
  });
  return true;
}

/**
 * Record completion of a cash session, SNG, Bounty KO, or Gala MTT.
 * Note: For cash/tournaments, totalBuyIn was already deducted from state.bankroll on entry
 * (plus any top-ups/rebuys). cashOut + bountiesWon are added back here (or if bounties were
 * NOT pre-added to bankroll during the session, include them in `cashOut` / `bountiesWon`).
 */
export function recordEventResult(state, result) {
  const {
    event,
    totalBuyIn,
    cashOut,
    bountiesWon = 0,
    knockouts = 0,
    feltedOpponentIds = [],
    handsPlayed = 0,
    bestPlace = null,
    totalEntrants = null,
    swept = false,
    netBB = 0,
  } = result;

  const totalReturned = cashOut + bountiesWon;
  const net = totalReturned - totalBuyIn;

  state.bankroll += totalReturned;
  state.netProfit += net;
  state.totalBountiesWon += bountiesWon;
  state.sessionNum += 1;

  for (const oid of feltedOpponentIds) {
    if (oid && !state.richFeltedIds.includes(oid)) {
      state.richFeltedIds.push(oid);
    }
  }

  const st = state.stats;
  st.eventsPlayed += 1;
  st.handsPlayed += handsPlayed;
  st.richKnockouts += knockouts;
  if (swept) st.sweeps += 1;
  if (net > st.biggestSingleProfit) st.biggestSingleProfit = net;
  if (totalReturned > st.biggestCashout) st.biggestCashout = totalReturned;

  let details = '';
  if (event.format === 'sng') {
    st.sng.played += 1;
    st.sng.buyIns += totalBuyIn;
    st.sng.cashOuts += totalReturned;
    if (totalReturned > 0) st.sng.cashed += 1;
    if (swept) st.sng.sweeps += 1;
    details = swept
      ? `CONSPIRACY SWEEP 1st & 2nd! (${handsPlayed} hands)`
      : `Best finish #${bestPlace} of ${totalEntrants} (${handsPlayed} hands)`;
  } else if (event.format === 'bounty') {
    st.bounty.played += 1;
    st.bounty.buyIns += totalBuyIn;
    st.bounty.cashOuts += totalReturned;
    st.bounty.bountiesWon += bountiesWon;
    st.bounty.knockouts += knockouts;
    if (totalReturned > 0) st.bounty.cashed += 1;
    if (swept) st.bounty.sweeps += 1;
    details = swept
      ? `SWEEP + ${knockouts} KO${knockouts === 1 ? '' : 's'} (${formatMoney(bountiesWon)} bounties)`
      : `Best #${bestPlace} • ${knockouts} KO${knockouts === 1 ? '' : 's'} (${formatMoney(bountiesWon)} bounties)`;
  } else if (event.format === 'mtt') {
    st.mtt.played += 1;
    st.mtt.buyIns += totalBuyIn;
    st.mtt.cashOuts += totalReturned;
    if (totalReturned > 0) st.mtt.cashed += 1;
    if (bestPlace === 1) st.mtt.wins += 1;
    if (swept) st.mtt.sweeps += 1;
    if (bestPlace && (st.mtt.bestFinish === null || bestPlace < st.mtt.bestFinish)) {
      st.mtt.bestFinish = bestPlace;
    }
    details = swept
      ? `GALA SWEEP 1st & 2nd of ${totalEntrants}! (${handsPlayed} hands)`
      : `Best finish #${bestPlace} of ${totalEntrants} (${handsPlayed} hands)`;
  } else {
    st.cash.sessions += 1;
    st.cash.hands += handsPlayed;
    st.cash.buyIns += totalBuyIn;
    st.cash.cashOuts += totalReturned;
    st.cash.netBB += netBB;
    details = `${handsPlayed} hands (${netBB >= 0 ? '+' : ''}${netBB.toFixed(1)} BB combined)`;
  }

  state.ledger.unshift({
    id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    sessionNum: state.sessionNum,
    type: 'event',
    title: event.name,
    format: event.format,
    buyIn: totalBuyIn,
    cashOut: totalReturned,
    net,
    bounties: bountiesWon,
    bestPlace,
    totalEntrants,
    swept,
    bankrollAfter: state.bankroll,
    details,
  });

  state.bankrollHistory.push({
    label: `S${state.sessionNum}`,
    bankroll: state.bankroll,
    pokerProfit: state.netProfit,
  });

  // Check $1,000,000 Heist Victory milestone!
  let justCompletedHeist = false;
  if (!state.heistCompleted && state.bankroll >= HEIST_CONFIG.targetBankroll) {
    state.heistCompleted = true;
    state.heistCompletedAtSession = state.sessionNum;
    justCompletedHeist = true;
    state.ledger.unshift({
      id: 'heist_complete',
      sessionNum: state.sessionNum,
      type: 'milestone',
      title: '$1,000,000 HEIST COMPLETE — Wealth Redistributed!',
      format: 'milestone',
      buyIn: 0,
      cashOut: 0,
      net: 0,
      bounties: 0,
      bankrollAfter: state.bankroll,
      details: `Turned $10,000 into ${formatMoney(state.bankroll)} from the rich in ${st.eventsPlayed} events!`,
    });
  }

  return { net, totalReturned, justCompletedHeist };
}

export function saveCareerState(state) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function loadCareerState() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === 1 && typeof parsed.bankroll === 'number') {
          return normalizeCareerState(parsed);
        }
      }
    }
  } catch {
    // Fallback to fresh heist
  }
  return createInitialCareerState();
}

export function resetCareerState(teamNames = { p1Name: 'You', p2Name: 'Partner' }) {
  const fresh = createInitialCareerState(teamNames);
  saveCareerState(fresh);
  clearActiveSession();
  return fresh;
}

export function saveActiveSession(sessionData) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(sessionData));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadActiveSession() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === 1 && parsed.event && parsed.table) {
          return parsed;
        }
      }
    }
  } catch {
    // Ignore corrupted active session
  }
  return null;
}

export function clearActiveSession() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
    }
  } catch {
    // Ignore
  }
}

function normalizeCareerState(raw) {
  const defaults = createInitialCareerState({
    p1Name: raw?.teamNames?.p1 || 'You',
    p2Name: raw?.teamNames?.p2 || 'Partner',
  });
  return {
    ...defaults,
    ...raw,
    version: 1,
    teamNames: {
      p1: raw?.teamNames?.p1 || defaults.teamNames.p1,
      p2: raw?.teamNames?.p2 || defaults.teamNames.p2,
    },
    richFeltedIds: Array.isArray(raw?.richFeltedIds) ? [...raw.richFeltedIds] : [],
    ledger: Array.isArray(raw?.ledger) ? raw.ledger : defaults.ledger,
    bankrollHistory: Array.isArray(raw?.bankrollHistory) ? raw.bankrollHistory : defaults.bankrollHistory,
    stats: {
      ...defaults.stats,
      ...(raw?.stats || {}),
      cash: { ...defaults.stats.cash, ...(raw?.stats?.cash || {}) },
      sng: { ...defaults.stats.sng, ...(raw?.stats?.sng || {}) },
      bounty: { ...defaults.stats.bounty, ...(raw?.stats?.bounty || {}) },
      mtt: { ...defaults.stats.mtt, ...(raw?.stats?.mtt || {}) },
    },
    settings: {
      ...defaults.settings,
      ...(raw?.settings || {}),
    },
  };
}

/**
 * Create a portable JSON save bundle at ANY time (dashboard, mid-hand, mid-MTT, or co-op).
 * Explicitly strips any accidental credential fields so LLM API keys are NEVER exported.
 */
export function exportSaveBundle(careerState, activeSession = null) {
  const safeCareer = structuredClone(careerState);
  delete safeCareer.llmSettings;
  delete safeCareer.apiKey;

  const payload = {
    app: 'hold-em-conspiracy',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    careerState: safeCareer,
    activeSession: activeSession ? structuredClone(activeSession) : null,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Validate and normalize an imported Hold-em Conspiracy JSON save file.
 */
export function parseImportedSave(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('File is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Save file has an invalid format.');
  }

  let careerRaw = null;
  let activeSession = null;

  if (parsed.app === 'hold-em-conspiracy' && parsed.careerState) {
    careerRaw = parsed.careerState;
    activeSession = parsed.activeSession || null;
  } else if (parsed.version === 1 && typeof parsed.bankroll === 'number' && parsed.teamNames) {
    careerRaw = parsed;
  } else {
    throw new Error('Not a valid Hold-em Conspiracy save file.');
  }

  if (typeof careerRaw.bankroll !== 'number' || !Number.isFinite(careerRaw.bankroll) || careerRaw.bankroll < 0) {
    throw new Error('Save file is missing a valid combined bankroll.');
  }

  const careerState = normalizeCareerState(careerRaw);

  if (activeSession) {
    if (
      typeof activeSession !== 'object' ||
      activeSession.version !== 1 ||
      !activeSession.event ||
      !activeSession.table ||
      !Array.isArray(activeSession.table.seats)
    ) {
      throw new Error('Save file contains a corrupted active table session.');
    }
  }

  return { careerState, activeSession };
}
