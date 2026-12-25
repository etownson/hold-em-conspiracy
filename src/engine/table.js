import { formatCards, shuffleDeck } from './cards.js';
import { evaluateHand } from './evaluator.js';
import { buildPots, distributePots } from './pots.js';

/**
 * Core 5-Max No-Limit Texas Hold'em Table Engine for Hold-em Conspiracy.
 *
 * Rules guaranteed:
 * - Strictly No-Limit betting (minimum bet = BB, minimum raise = last full raise increment,
 *   maximum raise = player's entire stack).
 * - Heads-up (2 active players) blind & button order: Dealer posts SB & acts first preflop,
 *   last postflop. BB acts last preflop, first postflop.
 * - Short all-in raise does NOT reopen betting for players who have already acted on the
 *   current full bet size.
 * - Exact side-pot calculation, uncalled excess refunds, split-pot odd-chip allocation
 *   clockwise from Dealer Button.
 * - Optional cash-game rake ("No Flop, No Drop") and tournament antes.
 * - Dual-conspirator seat support (team: 'conspiracy' | 'rich', controller: 'p1' | 'p2' | 'ai')
 *   plus exact knockout attribution (eliminatedByIds) for Bounty events.
 */

export const STREETS = ['preflop', 'flop', 'turn', 'river', 'showdown'];

function verb(player, singular, plural) {
  return player && player.name === 'You' ? plural : singular;
}

export class PokerTable {
  constructor(config) {
    this.maxSeats = config.maxSeats || 5;
    this.smallBlind = config.smallBlind;
    this.bigBlind = config.bigBlind;
    this.ante = config.ante || 0;
    this.chipUnit = config.chipUnit || 1;
    this.rakePercent = config.rakePercent || 0;
    this.rakeCap = config.rakeCap || 0;
    this.rng = config.rng || Math.random;
    this.formatAmount = config.formatAmount || ((amt) => String(amt));

    this.seats = new Array(this.maxSeats).fill(null);
    this.dealerSeat = -1;
    this.handNumber = 0;

    this.inHand = false;
    this.street = 'idle';
    this.deck = [];
    this.board = [];
    this.currentBet = 0;
    this.minRaiseIncrement = this.bigBlind;
    this.lastFullBet = 0;
    this.actionSeat = -1;
    this.sbSeat = -1;
    this.bbSeat = -1;
    this.sawFlop = false;
    this.actionLog = [];
    this.handSummary = null;
    this.bustedThisHand = [];
    this.startingStacksThisHand = new Map();
  }

  seatPlayer(player, seatIndex = null) {
    let idx = seatIndex;
    if (idx === null || idx === undefined) {
      idx = this.seats.findIndex((s) => s === null);
    }
    if (idx < 0 || idx >= this.maxSeats || this.seats[idx] !== null) {
      throw new Error(`Cannot seat player at seat ${idx}`);
    }
    const isHuman = Boolean(player.isHuman);
    const team = player.team || (isHuman ? 'conspiracy' : 'rich');
    const controller = player.controller || (isHuman ? (player.id === 'p2' ? 'p2' : 'p1') : 'ai');

    const seated = {
      id: player.id,
      name: player.name,
      isHuman,
      team,
      controller,
      archetypeId: player.archetypeId || null,
      opponentId: player.opponentId || null,
      title: player.title || '',
      netWorthLabel: player.netWorthLabel || '',
      traits: Array.isArray(player.traits) ? [...player.traits] : [],
      bio: player.bio || '',
      banterIntensity: player.banterIntensity || 'pointed',
      avatarUrl: player.avatarUrl || '',
      avatar: player.avatar || player.name.slice(0, 2).toUpperCase(),
      bountyAmount: player.bountyAmount || 0,
      stack: Math.round(player.stack),
      seatIndex: idx,
      holeCards: [],
      folded: false,
      allIn: false,
      sittingOut: Boolean(player.sittingOut),
      inCurrentHand: false,
      streetBet: 0,
      totalContributed: 0,
      hasActedThisStreet: false,
      lastActedAtFullBet: -1,
      lastAction: null,
      tilt: player.tilt || 0,
      vpipThisHand: false,
      pfrThisHand: false,
      threeBetThisHand: false,
    };
    this.seats[idx] = seated;
    return seated;
  }

  removePlayer(playerId) {
    const idx = this.seats.findIndex((s) => s && s.id === playerId);
    if (idx !== -1) {
      const removed = this.seats[idx];
      this.seats[idx] = null;
      return removed;
    }
    return null;
  }

  getPlayer(playerId) {
    return this.seats.find((s) => s && s.id === playerId) || null;
  }

  getSeatedPlayers() {
    return this.seats.filter((s) => s !== null);
  }

  getConspirators() {
    return this.seats.filter((s) => s !== null && s.team === 'conspiracy');
  }

  getRichOpponents() {
    return this.seats.filter((s) => s !== null && s.team === 'rich');
  }

  getEligibleForNextHand() {
    return this.seats.filter((s) => s !== null && !s.sittingOut && s.stack > 0);
  }

  getActiveInHand() {
    return this.seats.filter((s) => s !== null && s.inCurrentHand && !s.folded);
  }

  getPlayersWhoCanAct() {
    return this.seats.filter(
      (s) => s !== null && s.inCurrentHand && !s.folded && !s.allIn
    );
  }

  setBlinds(smallBlind, bigBlind, ante = 0) {
    this.smallBlind = smallBlind;
    this.bigBlind = bigBlind;
    this.ante = ante;
  }

  nextSeatMatching(startSeat, predicate) {
    for (let offset = 1; offset <= this.maxSeats; offset++) {
      const idx = (startSeat + offset + this.maxSeats) % this.maxSeats;
      const p = this.seats[idx];
      if (p && predicate(p, idx)) {
        return idx;
      }
    }
    return -1;
  }

  getTotalPot() {
    let sum = 0;
    for (const s of this.seats) {
      if (s && s.inCurrentHand) sum += s.totalContributed;
    }
    return sum;
  }

  getLivePots() {
    const total = this.getTotalPot();
    if (total <= 0) return [];
    const active = this.getActiveInHand();
    const anyAllIn = active.some((p) => p.allIn);
    if (!anyAllIn) {
      return [{ name: 'Pot', amount: total, eligibleIds: active.map((p) => p.id) }];
    }
    const participants = this.seats.filter((s) => s && s.inCurrentHand);
    const { pots } = buildPots(participants);
    return pots.length > 0 ? pots : [{ name: 'Pot', amount: total, eligibleIds: active.map((p) => p.id) }];
  }

  startHand() {
    const eligible = this.getEligibleForNextHand();
    if (eligible.length < 2) {
      throw new Error('Need at least 2 players with chips to start a hand');
    }

    this.handNumber++;
    this.inHand = true;
    this.street = 'preflop';
    this.deck = shuffleDeck(undefined, this.rng);
    this.board = [];
    this.sawFlop = false;
    this.actionLog = [];
    this.handSummary = null;
    this.bustedThisHand = [];
    this.startingStacksThisHand = new Map();

    for (const s of this.seats) {
      if (!s) continue;
      const playing = !s.sittingOut && s.stack > 0;
      s.inCurrentHand = playing;
      s.holeCards = [];
      s.folded = !playing;
      s.allIn = false;
      s.streetBet = 0;
      s.totalContributed = 0;
      s.hasActedThisStreet = false;
      s.lastActedAtFullBet = -1;
      s.lastAction = null;
      s.vpipThisHand = false;
      s.pfrThisHand = false;
      s.threeBetThisHand = false;
      if (playing) {
        this.startingStacksThisHand.set(s.id, s.stack);
      }
    }

    if (this.dealerSeat === -1) {
      this.dealerSeat = eligible[0].seatIndex;
    } else {
      this.dealerSeat = this.nextSeatMatching(
        this.dealerSeat,
        (p) => p.inCurrentHand
      );
    }

    const isHeadsUp = eligible.length === 2;
    if (isHeadsUp) {
      this.sbSeat = this.dealerSeat;
      this.bbSeat = this.nextSeatMatching(this.sbSeat, (p) => p.inCurrentHand);
    } else {
      this.sbSeat = this.nextSeatMatching(this.dealerSeat, (p) => p.inCurrentHand);
      this.bbSeat = this.nextSeatMatching(this.sbSeat, (p) => p.inCurrentHand);
    }

    if (this.ante > 0) {
      for (const p of eligible) {
        const postedAnte = Math.min(p.stack, this.ante);
        p.stack -= postedAnte;
        p.totalContributed += postedAnte;
        if (p.stack === 0) p.allIn = true;
      }
      this.logEvent('ante', null, `Antes posted (${this.formatAmount(this.ante)})`);
    }

    const sbPlayer = this.seats[this.sbSeat];
    const postedSB = Math.min(sbPlayer.stack, this.smallBlind);
    sbPlayer.stack -= postedSB;
    sbPlayer.streetBet += postedSB;
    sbPlayer.totalContributed += postedSB;
    sbPlayer.lastAction = { type: 'sb', amount: postedSB };
    if (sbPlayer.stack === 0) sbPlayer.allIn = true;
    this.logEvent('blind', sbPlayer, `${sbPlayer.name} ${verb(sbPlayer, 'posts', 'post')} Small Blind ${this.formatAmount(postedSB)}`, postedSB);

    const bbPlayer = this.seats[this.bbSeat];
    const postedBB = Math.min(bbPlayer.stack, this.bigBlind);
    bbPlayer.stack -= postedBB;
    bbPlayer.streetBet += postedBB;
    bbPlayer.totalContributed += postedBB;
    bbPlayer.lastAction = { type: 'bb', amount: postedBB };
    if (bbPlayer.stack === 0) bbPlayer.allIn = true;
    this.logEvent('blind', bbPlayer, `${bbPlayer.name} ${verb(bbPlayer, 'posts', 'post')} Big Blind ${this.formatAmount(postedBB)}`, postedBB);

    this.currentBet = Math.max(this.bigBlind, postedSB, postedBB);
    this.lastFullBet = this.currentBet;
    this.minRaiseIncrement = this.bigBlind;

    const dealOrder = this.getClockwiseSeatsFrom(this.dealerSeat, (p) => p.inCurrentHand);
    for (let round = 0; round < 2; round++) {
      for (const seatIdx of dealOrder) {
        this.seats[seatIdx].holeCards.push(this.deck.pop());
      }
    }

    const firstSeat = this.nextSeatMatching(
      this.bbSeat,
      (p) => p.inCurrentHand && !p.folded && !p.allIn
    );

    if (firstSeat === -1 || this.shouldAutoRunout()) {
      this.actionSeat = -1;
      this.runoutToShowdown();
    } else {
      this.actionSeat = firstSeat;
    }

    return this.getSnapshot();
  }

  getClockwiseSeatsFrom(startSeat, predicate = () => true) {
    const out = [];
    for (let offset = 1; offset <= this.maxSeats; offset++) {
      const idx = (startSeat + offset + this.maxSeats) % this.maxSeats;
      const p = this.seats[idx];
      if (p && predicate(p, idx)) out.push(idx);
    }
    return out;
  }

  getEffectiveCurrentBet(forPlayerId) {
    const others = this.getActiveInHand().filter((p) => p.id !== forPlayerId);
    if (others.length === 0) return this.currentBet;
    const anyOtherHasChips = others.some((p) => !p.allIn);
    if (anyOtherHasChips) return this.currentBet;
    const maxOtherStreetBet = Math.max(...others.map((p) => p.streetBet));
    return Math.min(this.currentBet, maxOtherStreetBet);
  }

  getLegalActions(playerId = null) {
    if (!this.inHand || this.actionSeat === -1) return null;
    const player = this.seats[this.actionSeat];
    if (!player) return null;
    if (playerId && player.id !== playerId) return null;

    const effectiveBet = this.getEffectiveCurrentBet(player.id);
    const toCall = Math.max(0, effectiveBet - player.streetBet);
    const maxTotalBet = player.streetBet + player.stack;

    const canCheck = toCall === 0;
    const canFold = toCall > 0;
    const canCall = toCall > 0 && player.stack > 0;
    const callAmount = Math.min(toCall, player.stack);

    const bettingReopened =
      !player.hasActedThisStreet || player.lastActedAtFullBet < this.lastFullBet;

    const otherActiveWithChips = this.getPlayersWhoCanAct().filter(
      (p) => p.id !== player.id
    ).length;

    let canBet = false;
    let canRaise = false;
    let minRaiseTo = 0;
    let maxRaiseTo = maxTotalBet;

    if (bettingReopened && player.stack > toCall && otherActiveWithChips > 0) {
      if (this.currentBet === 0) {
        canBet = true;
        minRaiseTo = Math.min(maxTotalBet, this.bigBlind);
      } else {
        canRaise = true;
        minRaiseTo = Math.min(maxTotalBet, this.currentBet + this.minRaiseIncrement);
      }
    }

    return {
      playerId: player.id,
      seatIndex: player.seatIndex,
      street: this.street,
      toCall,
      callAmount,
      canCheck,
      canFold,
      canCall,
      canBet,
      canRaise,
      minRaiseTo,
      maxRaiseTo,
      pot: this.getTotalPot(),
      currentBet: this.currentBet,
      playerStack: player.stack,
      playerStreetBet: player.streetBet,
    };
  }

  act(playerId, action) {
    if (!this.inHand || this.actionSeat === -1) {
      throw new Error('No active action expected');
    }
    const player = this.seats[this.actionSeat];
    if (!player || player.id !== playerId) {
      throw new Error(`Not ${playerId}'s turn (waiting on ${player?.id})`);
    }

    const legal = this.getLegalActions(playerId);
    const type = action.type;

    if (type === 'fold') {
      player.folded = true;
      player.hasActedThisStreet = true;
      player.lastActedAtFullBet = this.lastFullBet;
      player.lastAction = { type: 'fold', amount: 0 };
      this.logEvent('action', player, `${player.name} ${verb(player, 'folds', 'fold')}`, 0);
    } else if (type === 'check') {
      if (!legal.canCheck) {
        throw new Error(`Cannot check when facing bet of ${legal.toCall}`);
      }
      player.hasActedThisStreet = true;
      player.lastActedAtFullBet = this.lastFullBet;
      player.lastAction = { type: 'check', amount: 0 };
      this.logEvent('action', player, `${player.name} ${verb(player, 'checks', 'check')}`, 0);
    } else if (type === 'call') {
      if (!legal.canCall) {
        if (legal.canCheck) {
          return this.act(playerId, { type: 'check' });
        }
        throw new Error('Cannot call');
      }
      const add = legal.callAmount;
      player.stack -= add;
      player.streetBet += add;
      player.totalContributed += add;
      if (player.stack === 0) player.allIn = true;
      player.hasActedThisStreet = true;
      player.lastActedAtFullBet = this.lastFullBet;
      if (this.street === 'preflop') player.vpipThisHand = true;
      player.lastAction = {
        type: player.allIn ? 'allin' : 'call',
        amount: add,
        totalBet: player.streetBet,
      };
      const callVerb = verb(player, 'calls', 'call');
      this.logEvent(
        'action',
        player,
        player.allIn
          ? `${player.name} ${callVerb} ${this.formatAmount(add)} (ALL-IN)`
          : `${player.name} ${callVerb} ${this.formatAmount(add)}`,
        add
      );
    } else if (type === 'bet' || type === 'raise' || type === 'allin') {
      const targetTotal =
        type === 'allin'
          ? legal.maxRaiseTo
          : Math.round(action.amount);

      if (type === 'allin' && targetTotal <= this.currentBet) {
        return this.act(playerId, { type: 'call' });
      }

      if (!legal.canBet && !legal.canRaise) {
        throw new Error(`Betting/raising not allowed for ${player.name}`);
      }
      if (Number.isNaN(targetTotal) || targetTotal < legal.minRaiseTo || targetTotal > legal.maxRaiseTo) {
        throw new Error(
          `Illegal ${type} amount ${targetTotal}; must be between ${legal.minRaiseTo} and ${legal.maxRaiseTo}`
        );
      }

      const add = targetTotal - player.streetBet;
      const prevBet = this.currentBet;
      const raiseDelta = targetTotal - prevBet;
      const isFullRaise =
        prevBet === 0
          ? targetTotal >= this.bigBlind
          : raiseDelta >= this.minRaiseIncrement;

      player.stack -= add;
      player.streetBet = targetTotal;
      player.totalContributed += add;
      if (player.stack === 0) player.allIn = true;

      if (targetTotal > this.currentBet) {
        this.currentBet = targetTotal;
      }

      if (isFullRaise) {
        this.minRaiseIncrement = Math.max(this.bigBlind, raiseDelta);
        this.lastFullBet = targetTotal;
        for (const p of this.seats) {
          if (p && p.id !== player.id && p.inCurrentHand && !p.folded && !p.allIn) {
            p.hasActedThisStreet = false;
          }
        }
      }

      player.hasActedThisStreet = true;
      player.lastActedAtFullBet = this.lastFullBet;

      if (this.street === 'preflop') {
        player.vpipThisHand = true;
        if (prevBet > this.bigBlind) {
          player.threeBetThisHand = true;
        }
        player.pfrThisHand = true;
      }

      const actionLabel = prevBet === 0 ? 'bet' : 'raise';
      player.lastAction = {
        type: player.allIn ? 'allin' : actionLabel,
        amount: add,
        totalBet: targetTotal,
      };
      this.logEvent(
        'action',
        player,
        player.allIn
          ? `${player.name} ${verb(player, 'goes', 'go')} ALL-IN to ${this.formatAmount(targetTotal)}`
          : actionLabel === 'bet'
            ? `${player.name} ${verb(player, 'bets', 'bet')} ${this.formatAmount(targetTotal)}`
            : `${player.name} ${verb(player, 'raises', 'raise')} to ${this.formatAmount(targetTotal)}`,
        targetTotal
      );
    } else {
      throw new Error(`Unknown action type: ${type}`);
    }

    this.advanceAfterAction();
    return this.getSnapshot();
  }

  advanceAfterAction() {
    const active = this.getActiveInHand();

    if (active.length === 1) {
      this.actionSeat = -1;
      this.finishByFold(active[0]);
      return;
    }

    const pendingActors = this.seats.filter(
      (p) =>
        p &&
        p.inCurrentHand &&
        !p.folded &&
        !p.allIn &&
        (!p.hasActedThisStreet || p.streetBet < this.getEffectiveCurrentBet(p.id))
    );

    if (pendingActors.length > 0) {
      const nextIdx = this.nextSeatMatching(
        this.actionSeat,
        (p) =>
          p.inCurrentHand &&
          !p.folded &&
          !p.allIn &&
          (!p.hasActedThisStreet || p.streetBet < this.getEffectiveCurrentBet(p.id))
      );
      this.actionSeat = nextIdx;
      return;
    }

    if (this.shouldAutoRunout()) {
      this.actionSeat = -1;
      this.runoutToShowdown();
      return;
    }

    if (this.street === 'preflop') {
      this.dealStreet('flop', 3);
    } else if (this.street === 'flop') {
      this.dealStreet('turn', 1);
    } else if (this.street === 'turn') {
      this.dealStreet('river', 1);
    } else if (this.street === 'river') {
      this.actionSeat = -1;
      this.resolveShowdown();
    }
  }

  shouldAutoRunout() {
    const active = this.getActiveInHand();
    if (active.length <= 1) return false;
    const withChips = active.filter((p) => !p.allIn);
    if (withChips.length === 0) return true;
    if (withChips.length === 1) {
      const solo = withChips[0];
      return solo.streetBet >= this.getEffectiveCurrentBet(solo.id);
    }
    return false;
  }

  dealStreet(streetName, cardCount) {
    this.street = streetName;
    if (streetName === 'flop') this.sawFlop = true;

    this.deck.pop();
    const dealt = [];
    for (let i = 0; i < cardCount; i++) {
      const card = this.deck.pop();
      this.board.push(card);
      dealt.push(card);
    }

    this.currentBet = 0;
    this.lastFullBet = 0;
    this.minRaiseIncrement = this.bigBlind;
    for (const p of this.seats) {
      if (!p) continue;
      p.streetBet = 0;
      p.hasActedThisStreet = false;
      p.lastActedAtFullBet = -1;
      if (p.inCurrentHand && !p.folded && !p.allIn) {
        p.lastAction = null;
      }
    }

    this.logEvent(
      'street',
      null,
      `*** ${streetName.toUpperCase()} *** [${formatCards(dealt)}]`
    );

    const firstSeat = this.nextSeatMatching(
      this.dealerSeat,
      (p) => p.inCurrentHand && !p.folded && !p.allIn
    );
    this.actionSeat = firstSeat;
  }

  runoutToShowdown() {
    while (this.board.length < 5) {
      if (this.board.length === 0) {
        this.street = 'flop';
        this.sawFlop = true;
        this.deck.pop();
        const dealt = [this.deck.pop(), this.deck.pop(), this.deck.pop()];
        this.board.push(...dealt);
        this.logEvent('street', null, `*** FLOP *** [${formatCards(dealt)}]`);
      } else if (this.board.length === 3) {
        this.street = 'turn';
        this.deck.pop();
        const card = this.deck.pop();
        this.board.push(card);
        this.logEvent('street', null, `*** TURN *** [${formatCards([card])}]`);
      } else if (this.board.length === 4) {
        this.street = 'river';
        this.deck.pop();
        const card = this.deck.pop();
        this.board.push(card);
        this.logEvent('street', null, `*** RIVER *** [${formatCards([card])}]`);
      }
    }
    this.resolveShowdown();
  }

  computeRake(totalPotAfterRefunds) {
    if (!this.sawFlop || this.rakePercent <= 0 || totalPotAfterRefunds <= 0) {
      return 0;
    }
    const raw = Math.floor(totalPotAfterRefunds * this.rakePercent);
    const snapped = Math.floor(raw / this.chipUnit) * this.chipUnit;
    return this.rakeCap > 0 ? Math.min(snapped, this.rakeCap) : snapped;
  }

  finishByFold(winner) {
    this.street = 'complete';
    const participants = this.seats.filter((s) => s && s.inCurrentHand);
    const { pots, refunds } = buildPots(participants);

    for (const ref of refunds) {
      const p = this.getPlayer(ref.id);
      if (p) p.stack += ref.amount;
    }

    const totalPot = pots.reduce((sum, pt) => sum + pt.amount, 0);
    const rakeAmount = this.computeRake(totalPot);

    const clockwiseIds = this.getClockwiseSeatsFrom(
      this.dealerSeat,
      (p) => p.inCurrentHand
    ).map((idx) => this.seats[idx].id);

    const { payoutsByPlayer, potBreakdowns, totalRakeTaken } = distributePots(
      pots,
      new Map(),
      clockwiseIds,
      { rakeAmount, chipUnit: this.chipUnit }
    );

    for (const [id, won] of payoutsByPlayer.entries()) {
      const p = this.getPlayer(id);
      if (p) p.stack += won;
    }

    const totalWon = payoutsByPlayer.get(winner.id) || 0;
    this.logEvent('win', winner, `${winner.name} ${verb(winner, 'wins', 'win')} ${this.formatAmount(totalWon)} (uncontested)`, totalWon);

    this.finalizeHandSummary({
      showdown: false,
      refunds,
      potBreakdowns,
      payoutsByPlayer,
      handResults: new Map(),
      totalRakeTaken,
    });
  }

  resolveShowdown() {
    this.street = 'showdown';
    const participants = this.seats.filter((s) => s && s.inCurrentHand);
    const active = this.getActiveInHand();

    const { pots, refunds } = buildPots(participants);
    for (const ref of refunds) {
      const p = this.getPlayer(ref.id);
      if (p) p.stack += ref.amount;
    }

    const handResults = new Map();
    for (const p of active) {
      const evalRes = evaluateHand([...p.holeCards, ...this.board]);
      handResults.set(p.id, evalRes);
    }

    const totalPot = pots.reduce((sum, pt) => sum + pt.amount, 0);
    const rakeAmount = this.computeRake(totalPot);

    const clockwiseIds = this.getClockwiseSeatsFrom(
      this.dealerSeat,
      (p) => p.inCurrentHand
    ).map((idx) => this.seats[idx].id);

    const { payoutsByPlayer, potBreakdowns, totalRakeTaken } = distributePots(
      pots,
      handResults,
      clockwiseIds,
      { rakeAmount, chipUnit: this.chipUnit }
    );

    for (const [id, won] of payoutsByPlayer.entries()) {
      const p = this.getPlayer(id);
      if (p) p.stack += won;
    }

    for (const pb of potBreakdowns) {
      for (const w of pb.winners) {
        const player = this.getPlayer(w.id);
        this.logEvent(
          'win',
          player,
          `${player.name} ${verb(player, 'wins', 'win')} ${this.formatAmount(w.amount)} from ${pb.name} (${w.handLabel})`,
          w.amount
        );
      }
    }

    this.finalizeHandSummary({
      showdown: true,
      refunds,
      potBreakdowns,
      payoutsByPlayer,
      handResults,
      totalRakeTaken,
    });
  }

  /**
   * Determine which player(s) eliminated a busted player based on the highest pot
   * the busted player contested (for accurate Bounty Knockout payouts).
   */
  findEliminatorsFor(bustedPlayerId, potBreakdowns) {
    let decidingPot = null;
    for (const pb of potBreakdowns) {
      if (Array.isArray(pb.eligibleIds) && pb.eligibleIds.includes(bustedPlayerId)) {
        decidingPot = pb;
      }
    }
    if (!decidingPot && potBreakdowns.length > 0) {
      decidingPot = potBreakdowns[0];
    }
    if (!decidingPot) return [];
    return decidingPot.winners.map((w) => w.id).filter((id) => id !== bustedPlayerId);
  }

  finalizeHandSummary({
    showdown,
    refunds,
    potBreakdowns,
    payoutsByPlayer,
    handResults,
    totalRakeTaken,
  }) {
    this.inHand = false;
    this.actionSeat = -1;

    const busted = [];
    for (const p of this.seats) {
      if (!p || !p.inCurrentHand) continue;
      if (p.stack === 0) {
        busted.push({
          id: p.id,
          name: p.name,
          isHuman: p.isHuman,
          team: p.team,
          controller: p.controller,
          opponentId: p.opponentId,
          bountyAmount: p.bountyAmount || 0,
          startingStack: this.startingStacksThisHand.get(p.id) || 0,
          eliminatedByIds: this.findEliminatorsFor(p.id, potBreakdowns),
        });
      }
      p.streetBet = 0;
    }
    busted.sort((a, b) => a.startingStack - b.startingStack);
    this.bustedThisHand = busted;

    for (const p of this.seats) {
      if (!p || !p.inCurrentHand || p.isHuman) continue;
      const start = this.startingStacksThisHand.get(p.id) || 0;
      const delta = p.stack - start;
      if (delta < -this.bigBlind * 12) {
        p.tilt = Math.min(1, (p.tilt || 0) + 0.35);
      } else if (delta > this.bigBlind * 8) {
        p.tilt = Math.max(0, (p.tilt || 0) - 0.25);
      } else {
        p.tilt = Math.max(0, (p.tilt || 0) - 0.08);
      }
    }

    const revealedCards = {};
    if (showdown) {
      for (const p of this.getActiveInHand()) {
        revealedCards[p.id] = {
          holeCards: [...p.holeCards],
          evaluation: handResults.get(p.id),
        };
      }
    }

    const winnerIds = [...payoutsByPlayer.keys()];
    const winningCards = new Set();
    for (const pb of potBreakdowns) {
      for (const w of pb.winners) {
        for (const c of w.winningCards || []) winningCards.add(c);
      }
    }

    this.handSummary = {
      handNumber: this.handNumber,
      showdown,
      board: [...this.board],
      refunds,
      potBreakdowns,
      payouts: Object.fromEntries(payoutsByPlayer.entries()),
      winnerIds,
      winningCards: [...winningCards],
      revealedCards,
      totalRakeTaken,
      busted,
    };
  }

  logEvent(kind, player, text, amount = 0) {
    this.actionLog.push({
      street: this.street,
      kind,
      playerId: player ? player.id : null,
      playerName: player ? player.name : null,
      text,
      amount,
    });
  }

  getSnapshot() {
    return {
      handNumber: this.handNumber,
      inHand: this.inHand,
      street: this.street,
      maxSeats: this.maxSeats,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      ante: this.ante,
      dealerSeat: this.dealerSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      actionSeat: this.actionSeat,
      currentBet: this.currentBet,
      minRaiseIncrement: this.minRaiseIncrement,
      totalPot: this.getTotalPot(),
      livePots: this.getLivePots(),
      board: [...this.board],
      seats: this.seats.map((s) =>
        s ? { ...s, holeCards: [...s.holeCards], traits: [...(s.traits || [])] } : null
      ),
      legalActions: this.getLegalActions(),
      handSummary: this.handSummary,
      actionLog: [...this.actionLog],
    };
  }

  serialize() {
    return {
      maxSeats: this.maxSeats,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      ante: this.ante,
      chipUnit: this.chipUnit,
      rakePercent: this.rakePercent,
      rakeCap: this.rakeCap,
      seats: this.seats.map((s) =>
        s
          ? {
              ...s,
              holeCards: [...s.holeCards],
              traits: [...(s.traits || [])],
              lastAction: s.lastAction ? { ...s.lastAction } : null,
            }
          : null
      ),
      dealerSeat: this.dealerSeat,
      handNumber: this.handNumber,
      inHand: this.inHand,
      street: this.street,
      deck: [...this.deck],
      board: [...this.board],
      currentBet: this.currentBet,
      minRaiseIncrement: this.minRaiseIncrement,
      lastFullBet: this.lastFullBet,
      actionSeat: this.actionSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      sawFlop: this.sawFlop,
      actionLog: this.actionLog.map((e) => ({ ...e })),
      handSummary: this.handSummary ? structuredClone(this.handSummary) : null,
      bustedThisHand: this.bustedThisHand.map((b) => ({
        ...b,
        eliminatedByIds: [...(b.eliminatedByIds || [])],
      })),
      startingStacksThisHand: Object.fromEntries(this.startingStacksThisHand.entries()),
    };
  }

  static deserialize(data, { formatAmount = null, rng = Math.random } = {}) {
    const table = new PokerTable({
      maxSeats: data.maxSeats || 5,
      smallBlind: data.smallBlind,
      bigBlind: data.bigBlind,
      ante: data.ante,
      chipUnit: data.chipUnit,
      rakePercent: data.rakePercent,
      rakeCap: data.rakeCap,
      formatAmount: formatAmount || undefined,
      rng,
    });
    table.seats = (data.seats || []).map((s) =>
      s
        ? {
            ...s,
            holeCards: [...(s.holeCards || [])],
            traits: [...(s.traits || [])],
            lastAction: s.lastAction ? { ...s.lastAction } : null,
          }
        : null
    );
    table.dealerSeat = data.dealerSeat ?? -1;
    table.handNumber = data.handNumber ?? 0;
    table.inHand = Boolean(data.inHand);
    table.street = data.street || 'idle';
    table.deck = [...(data.deck || [])];
    table.board = [...(data.board || [])];
    table.currentBet = data.currentBet ?? 0;
    table.minRaiseIncrement = data.minRaiseIncrement ?? table.bigBlind;
    table.lastFullBet = data.lastFullBet ?? 0;
    table.actionSeat = data.actionSeat ?? -1;
    table.sbSeat = data.sbSeat ?? -1;
    table.bbSeat = data.bbSeat ?? -1;
    table.sawFlop = Boolean(data.sawFlop);
    table.actionLog = (data.actionLog || []).map((e) => ({ ...e }));
    table.handSummary = data.handSummary ? structuredClone(data.handSummary) : null;
    table.bustedThisHand = (data.bustedThisHand || []).map((b) => ({
      ...b,
      eliminatedByIds: [...(b.eliminatedByIds || [])],
    }));
    table.startingStacksThisHand = new Map(
      Object.entries(data.startingStacksThisHand || {})
    );
    return table;
  }
}
