import { ARCHETYPES } from '../ai/archetypes.js';
import { BLIND_STRUCTURES } from './events.js';
import { sampleRichOpponents, toSeatedRichPlayer } from './opponents.js';
import { formatMoney } from './state.js';

/**
 * Dual-Conspirator 5-Max Tournament, Bounty KO, & Multi-Table Gala Manager.
 *
 * Key Hold-em Conspiracy mechanics:
 * - Every table is strictly 5-max: P1 (Seat 0) & P2 (Seat 2) vs 3 distinct Rich Opponents.
 * - If ONE conspirator busts, their place (and ITM payout if applicable) is locked in
 *   while the surviving partner keeps playing!
 * - AUTOMATIC CONSPIRACY SWEEP: The moment ALL rich opponents are eliminated and ONLY
 *   the two conspirators remain, they immediately sweep 1st & 2nd place into the shared bankroll!
 * - BOUNTY KO: In `bounty` events, knocking out any rich opponent immediately awards their
 *   live cash bounty to the conspiracy team (split cleanly on split-pot knockouts).
 */

export function computePayoutSchedule(event) {
  const prizePerEntrant =
    event.format === 'bounty'
      ? Math.max(0, event.buyIn - (event.bountyPerPlayer || 0))
      : event.buyIn;
  const totalPrizePool = prizePerEntrant * event.totalPlayers;

  if (event.payoutSplits && event.payoutSplits.length > 0) {
    const raw = event.payoutSplits.map((pct) => Math.floor(totalPrizePool * pct));
    const sum = raw.reduce((a, b) => a + b, 0);
    raw[0] += totalPrizePool - sum;
    return raw;
  }

  const paid = Math.max(2, event.paidPlaces || Math.max(3, Math.floor(event.totalPlayers * 0.2)));
  const weights = [];
  for (let rank = 1; rank <= paid; rank++) {
    weights.push(1 / Math.pow(rank, 0.88));
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const prizes = weights.map((w) =>
    Math.max(100, Math.round((totalPrizePool * (w / weightSum)) / 100) * 100)
  );

  for (let i = prizes.length - 2; i >= 0; i--) {
    if (prizes[i] < prizes[i + 1]) prizes[i] = prizes[i + 1];
  }

  const sum = prizes.reduce((a, b) => a + b, 0);
  prizes[0] += totalPrizePool - sum;
  return prizes;
}

export class TournamentManager {
  constructor(event, { rng = Math.random, opponentCatalog = null } = {}) {
    this.event = event;
    this.rng = rng;
    this.opponentCatalog = opponentCatalog;
    this.isMTT = event.format === 'mtt';
    this.isBounty = event.format === 'bounty';
    this.bountyPerPlayer = this.isBounty ? (event.bountyPerPlayer || 0) : 0;
    this.totalEntrants = event.totalPlayers;
    this.seatsPerTable = 5;
    this.startingStack = event.startingStack;
    this.totalChipsInPlay = this.totalEntrants * this.startingStack;
    this.handsPerLevel = event.handsPerLevel || 9;
    this.levels = BLIND_STRUCTURES[event.blindStructure || 'sng'];

    this.payouts = computePayoutSchedule(event);
    this.paidPlaces = this.payouts.length;
    this.totalPrizePool = this.payouts.reduce((a, b) => a + b, 0);

    this.levelIndex = 0;
    this.handsPlayedInLevel = 0;
    this.totalHandsPlayed = 0;
    this.usedOpponentIds = new Set();
    this.nextPlayerSeq = 1;

    this.virtualPlayers = [];
    this.eliminatedCount = 0;
    this.conspiratorFinishes = { p1: null, p2: null }; // { place, payout }
    this.teamBountiesWon = 0;
    this.teamKnockouts = 0;
    this.feltedOpponentIds = [];
    this.swept = false;
    this.isFinalTable = !this.isMTT;
    this.finalTableAnnounced = !this.isMTT;
    this.inTheMoneyAnnounced = false;
    this.recentNotices = [];
  }

  getCurrentBlinds() {
    const idx = Math.min(this.levelIndex, this.levels.length - 1);
    return {
      level: idx + 1,
      ...this.levels[idx],
      handsUntilNext: Math.max(0, this.handsPerLevel - this.handsPlayedInLevel),
      nextLevel: idx + 1 < this.levels.length ? this.levels[idx + 1] : null,
    };
  }

  /**
   * Build the 5-seat initial table roster (Seats 0 & 2 = Conspirators, Seats 1, 3, 4 = Rich)
   * and populate virtual off-table rich entrants for MTTs using unique opponents from the 50-asset pool.
   */
  initializeField({ p1Name = 'You', p2Name = 'Partner' } = {}) {
    const totalRichNeeded = Math.max(3, this.totalEntrants - 2);
    const sampled = sampleRichOpponents(totalRichNeeded, {
      excludeIds: this.usedOpponentIds,
      rng: this.rng,
      catalog: this.opponentCatalog,
    });
    sampled.forEach((o) => this.usedOpponentIds.add(o.id));

    const richPlayers = sampled.map((opp) =>
      toSeatedRichPlayer(opp, {
        id: `rich_${this.nextPlayerSeq++}`,
        stack: this.startingStack,
        bountyAmount: this.bountyPerPlayer,
      })
    );

    const p1 = {
      id: 'p1',
      name: p1Name,
      isHuman: true,
      team: 'conspiracy',
      controller: 'p1',
      stack: this.startingStack,
      bountyAmount: this.bountyPerPlayer,
      avatar: p1Name.slice(0, 2).toUpperCase(),
    };
    const p2 = {
      id: 'p2',
      name: p2Name,
      isHuman: true,
      team: 'conspiracy',
      controller: 'p2',
      stack: this.startingStack,
      bountyAmount: this.bountyPerPlayer,
      avatar: p2Name.slice(0, 2).toUpperCase(),
    };

    // Seat order: 0=P1, 1=Rich1, 2=P2, 3=Rich2, 4=Rich3
    const tableSeats = [
      { seatIndex: 0, player: p1 },
      { seatIndex: 1, player: richPlayers[0] },
      { seatIndex: 2, player: p2 },
      { seatIndex: 3, player: richPlayers[1] },
      { seatIndex: 4, player: richPlayers[2] },
    ];

    this.virtualPlayers = richPlayers.slice(3);
    return tableSeats;
  }

  getRemainingCount(table) {
    return table.getSeatedPlayers().filter((p) => p.stack > 0).length + this.virtualPlayers.length;
  }

  getRichRemainingCount(table) {
    const seatedRich = table.getSeatedPlayers().filter((p) => p.team === 'rich' && p.stack > 0).length;
    return seatedRich + this.virtualPlayers.length;
  }

  getAliveConspirators(table) {
    return table.getSeatedPlayers().filter((p) => p.team === 'conspiracy' && p.stack > 0);
  }

  getPayoutForPlace(place) {
    if (!place || place < 1 || place > this.payouts.length) return 0;
    return this.payouts[place - 1];
  }

  getTotalTeamPayout() {
    return (this.conspiratorFinishes.p1?.payout || 0) + (this.conspiratorFinishes.p2?.payout || 0);
  }

  getBestTeamPlace() {
    const places = [this.conspiratorFinishes.p1?.place, this.conspiratorFinishes.p2?.place].filter(
      (n) => typeof n === 'number'
    );
    return places.length ? Math.min(...places) : null;
  }

  onHandComplete(table) {
    const notices = [];
    const handBounties = [];
    this.totalHandsPlayed++;
    this.handsPlayedInLevel++;

    const summary = table.handSummary;
    const busted = summary?.busted || [];

    const survivorsNow = this.getRemainingCount(table);
    let placeCounter = survivorsNow + busted.length;

    // 1. Process bustouts at active table
    for (const b of busted) {
      const assignedPlace = placeCounter--;

      if (b.team === 'conspiracy') {
        const payout = this.getPayoutForPlace(assignedPlace);
        this.conspiratorFinishes[b.id] = { place: assignedPlace, payout };
        table.removePlayer(b.id);
        this.eliminatedCount++;
        notices.push(
          payout > 0
            ? `${b.name} eliminated in #${assignedPlace} (locked ${formatMoney(payout)} prize!).`
            : `${b.name} eliminated in #${assignedPlace}.`
        );
      } else {
        table.removePlayer(b.id);
        this.eliminatedCount++;

        // Check if conspiracy team knocked out this rich target!
        const eliminators = (b.eliminatedByIds || []).map((id) => table.getPlayer(id)).filter(Boolean);
        const conspiracyKillers = eliminators.filter((p) => p.team === 'conspiracy');

        if (conspiracyKillers.length > 0) {
          this.teamKnockouts += 1;
          if (b.opponentId && !this.feltedOpponentIds.includes(b.opponentId)) {
            this.feltedOpponentIds.push(b.opponentId);
          }

          if (this.isBounty && b.bountyAmount > 0) {
            const share = Math.round(
              (b.bountyAmount * conspiracyKillers.length) / Math.max(1, eliminators.length)
            );
            this.teamBountiesWon += share;
            handBounties.push({
              targetName: b.name,
              opponentId: b.opponentId,
              amount: share,
              killers: conspiracyKillers.map((k) => k.name),
            });
            notices.push(
              `BOUNTY COLLECTED! ${conspiracyKillers.map((k) => k.name).join(' & ')} busted ${b.name} (#${assignedPlace}) for +${formatMoney(share)}!`
            );
          } else {
            notices.push(`${b.name} felted by ${conspiracyKillers.map((k) => k.name).join(' & ')} (#${assignedPlace}).`);
          }
        } else {
          notices.push(`${b.name} eliminated (#${assignedPlace}).`);
        }
      }
    }

    // 2. Check if BOTH conspirators are busted -> Event over!
    const aliveTeam = this.getAliveConspirators(table);
    if (aliveTeam.length === 0) {
      this.recentNotices = notices;
      return {
        notices,
        handBounties,
        levelUp: false,
        finished: true,
        swept: false,
        teamWon: false,
        bestPlace: this.getBestTeamPlace(),
        payout: this.getTotalTeamPayout(),
        bountiesWon: this.teamBountiesWon,
        knockouts: this.teamKnockouts,
        feltedOpponentIds: [...this.feltedOpponentIds],
      };
    }

    // 3. Simulate 1 hand across off-table virtual MTT rich players
    if (this.virtualPlayers.length > 0) {
      this.simulateVirtualFieldRound();
    }

    // 4. Rebalance active 5-max table from virtual pool
    if (this.virtualPlayers.length > 0) {
      const seated = table.getSeatedPlayers();
      const openSeats = this.seatsPerTable - seated.length;
      const totalRem = seated.length + this.virtualPlayers.length;

      if (totalRem <= this.seatsPerTable) {
        while (this.virtualPlayers.length > 0 && table.getSeatedPlayers().length < this.seatsPerTable) {
          const incoming = this.virtualPlayers.shift();
          table.seatPlayer(incoming);
        }
      } else if (seated.length <= 3 && openSeats > 0) {
        const toMove = Math.min(openSeats, Math.min(2, this.virtualPlayers.length));
        for (let i = 0; i < toMove; i++) {
          const incoming = this.virtualPlayers.shift();
          table.seatPlayer(incoming);
          notices.push(`${incoming.name} moved to your table.`);
        }
      }
    }

    // 5. Check Conspiracy Victory / Automatic 1st & 2nd Sweep!
    const richLeft = this.getRichRemainingCount(table);
    if (richLeft === 0) {
      if (aliveTeam.length === 2) {
        // Both conspirators survived and eliminated EVERY rich opponent -> instant 1st + 2nd sweep!
        this.swept = true;
        const sortedTeam = [...aliveTeam].sort((a, b) => b.stack - a.stack);
        this.conspiratorFinishes[sortedTeam[0].id] = { place: 1, payout: this.getPayoutForPlace(1) };
        this.conspiratorFinishes[sortedTeam[1].id] = { place: 2, payout: this.getPayoutForPlace(2) };
        const totalPayout = this.getTotalTeamPayout();
        notices.push(
          `CONSPIRACY SWEEP! All rich opponents eliminated — swept 1st & 2nd for ${formatMoney(totalPayout)}!`
        );
      } else {
        // Single surviving conspirator won 1st place!
        const winner = aliveTeam[0];
        this.conspiratorFinishes[winner.id] = { place: 1, payout: this.getPayoutForPlace(1) };
        const totalPayout = this.getTotalTeamPayout();
        notices.push(
          `HEIST CHAMPION! ${winner.name} cleared the table for ${formatMoney(totalPayout)} total!`
        );
      }

      this.recentNotices = notices;
      return {
        notices,
        handBounties,
        levelUp: false,
        finished: true,
        swept: this.swept,
        teamWon: true,
        bestPlace: 1,
        payout: this.getTotalTeamPayout(),
        bountiesWon: this.teamBountiesWon,
        knockouts: this.teamKnockouts,
        feltedOpponentIds: [...this.feltedOpponentIds],
      };
    }

    // 6. Announce Money Bubble / ITM & Final Table
    const totalRemainingNow = this.getRemainingCount(table);
    if (!this.inTheMoneyAnnounced && totalRemainingNow <= this.paidPlaces) {
      this.inTheMoneyAnnounced = true;
      notices.push(
        `IN THE MONEY! Top ${this.paidPlaces} reached (min cash ${formatMoney(this.payouts[this.paidPlaces - 1])}).`
      );
    }

    if (this.isMTT && !this.finalTableAnnounced && totalRemainingNow <= this.seatsPerTable) {
      this.isFinalTable = true;
      this.finalTableAnnounced = true;
      notices.push(`FINAL TABLE! Down to the final ${totalRemainingNow} players!`);
    }

    // 7. Advance Blinds
    let levelUp = false;
    if (this.handsPlayedInLevel >= this.handsPerLevel && this.levelIndex < this.levels.length - 1) {
      this.levelIndex++;
      this.handsPlayedInLevel = 0;
      const lvl = this.getCurrentBlinds();
      table.setBlinds(lvl.sb, lvl.bb, lvl.ante);
      levelUp = true;
      notices.push(
        `Blinds Up — Level ${lvl.level}: ${lvl.sb}/${lvl.bb}${lvl.ante ? ` (Ante ${lvl.ante})` : ''}`
      );
    }

    this.recentNotices = notices;
    return {
      notices,
      handBounties,
      levelUp,
      finished: false,
      swept: false,
      teamWon: false,
      bestPlace: null,
      payout: 0,
      bountiesWon: this.teamBountiesWon,
      knockouts: this.teamKnockouts,
      feltedOpponentIds: [...this.feltedOpponentIds],
    };
  }

  simulateVirtualFieldRound() {
    if (this.virtualPlayers.length < 2) return;

    const blinds = this.getCurrentBlinds();
    const bb = blinds.bb;
    const virtualTables = Math.max(1, Math.ceil(this.virtualPlayers.length / this.seatsPerTable));

    for (let t = 0; t < virtualTables; t++) {
      if (this.virtualPlayers.length < 2) break;

      const idxA = Math.floor(this.rng() * this.virtualPlayers.length);
      let idxB = Math.floor(this.rng() * (this.virtualPlayers.length - 1));
      if (idxB >= idxA) idxB++;

      const pA = this.virtualPlayers[idxA];
      const pB = this.virtualPlayers[idxB];

      const skillA = ARCHETYPES[pA.archetypeId]?.skillRating ?? 0.5;
      const skillB = ARCHETYPES[pB.archetypeId]?.skillRating ?? 0.5;
      const winProbA = Math.max(0.32, Math.min(0.68, 0.5 + (skillA - skillB) * 0.24));

      const minStack = Math.min(pA.stack, pB.stack);
      const shortBB = minStack / Math.max(1, bb);
      let potShare;
      if (shortBB <= 12 && this.rng() < 0.42) {
        potShare = minStack;
      } else if (this.rng() < 0.16) {
        potShare = Math.min(minStack, Math.round(bb * (8 + this.rng() * 14)));
      } else {
        potShare = Math.min(minStack, Math.round(bb * (1.5 + this.rng() * 4.5)));
      }

      if (this.rng() < winProbA) {
        pA.stack += potShare;
        pB.stack -= potShare;
      } else {
        pB.stack += potShare;
        pA.stack -= potShare;
      }
    }

    const before = this.virtualPlayers.length;
    this.virtualPlayers = this.virtualPlayers.filter((p) => p.stack > 0);
    this.eliminatedCount += before - this.virtualPlayers.length;
  }

  getTelemetry(table) {
    const seatedAlive = table.getSeatedPlayers().filter((p) => p.stack > 0);
    const allStacks = [
      ...seatedAlive.map((p) => ({ id: p.id, name: p.name, team: p.team, stack: p.stack })),
      ...this.virtualPlayers.map((p) => ({ id: p.id, name: p.name, team: 'rich', stack: p.stack })),
    ];
    allStacks.sort((a, b) => b.stack - a.stack);

    const remaining = allStacks.length;
    const richRemaining = this.getRichRemainingCount(table);
    const totalChips = allStacks.reduce((s, p) => s + p.stack, 0);
    const averageStack = remaining > 0 ? Math.round(totalChips / remaining) : 0;
    const p1Idx = allStacks.findIndex((p) => p.id === 'p1');
    const p2Idx = allStacks.findIndex((p) => p.id === 'p2');
    const inTheMoney = remaining <= this.paidPlaces;
    const bubbleThreshold = this.paidPlaces + Math.max(1, Math.ceil(this.paidPlaces * 0.3));
    const nearBubble = !inTheMoney && remaining <= bubbleThreshold;
    const blinds = this.getCurrentBlinds();

    return {
      isTournament: true,
      isMTT: this.isMTT,
      isBounty: this.isBounty,
      bountyPerPlayer: this.bountyPerPlayer,
      teamBountiesWon: this.teamBountiesWon,
      teamKnockouts: this.teamKnockouts,
      remaining,
      richRemaining,
      totalEntrants: this.totalEntrants,
      paidPlaces: this.paidPlaces,
      totalPrizePool: this.totalPrizePool,
      payouts: this.payouts,
      averageStack,
      p1Rank: p1Idx === -1 ? null : p1Idx + 1,
      p2Rank: p2Idx === -1 ? null : p2Idx + 1,
      inTheMoney,
      nearBubble,
      isFinalTable: this.isFinalTable || remaining <= this.seatsPerTable,
      blinds,
      topStacks: allStacks.slice(0, 6),
    };
  }

  serialize() {
    return {
      event: structuredClone(this.event),
      levelIndex: this.levelIndex,
      handsPlayedInLevel: this.handsPlayedInLevel,
      totalHandsPlayed: this.totalHandsPlayed,
      usedOpponentIds: [...this.usedOpponentIds],
      nextPlayerSeq: this.nextPlayerSeq,
      virtualPlayers: this.virtualPlayers.map((p) => ({ ...p, traits: [...(p.traits || [])] })),
      eliminatedCount: this.eliminatedCount,
      conspiratorFinishes: structuredClone(this.conspiratorFinishes),
      teamBountiesWon: this.teamBountiesWon,
      teamKnockouts: this.teamKnockouts,
      feltedOpponentIds: [...this.feltedOpponentIds],
      swept: this.swept,
      isFinalTable: this.isFinalTable,
      finalTableAnnounced: this.finalTableAnnounced,
      inTheMoneyAnnounced: this.inTheMoneyAnnounced,
      recentNotices: [...this.recentNotices],
    };
  }

  static deserialize(data, { rng = Math.random, opponentCatalog = null } = {}) {
    const tm = new TournamentManager(structuredClone(data.event), { rng, opponentCatalog });
    tm.levelIndex = data.levelIndex ?? 0;
    tm.handsPlayedInLevel = data.handsPlayedInLevel ?? 0;
    tm.totalHandsPlayed = data.totalHandsPlayed ?? 0;
    tm.usedOpponentIds = new Set(data.usedOpponentIds || []);
    tm.nextPlayerSeq = data.nextPlayerSeq ?? 1;
    tm.virtualPlayers = (data.virtualPlayers || []).map((p) => ({
      ...p,
      traits: [...(p.traits || [])],
    }));
    tm.eliminatedCount = data.eliminatedCount ?? 0;
    tm.conspiratorFinishes = structuredClone(data.conspiratorFinishes || { p1: null, p2: null });
    tm.teamBountiesWon = data.teamBountiesWon ?? 0;
    tm.teamKnockouts = data.teamKnockouts ?? 0;
    tm.feltedOpponentIds = [...(data.feltedOpponentIds || [])];
    tm.swept = Boolean(data.swept);
    tm.isFinalTable = Boolean(data.isFinalTable);
    tm.finalTableAnnounced = Boolean(data.finalTableAnnounced);
    tm.inTheMoneyAnnounced = Boolean(data.inTheMoneyAnnounced);
    tm.recentNotices = [...(data.recentNotices || [])];
    return tm;
  }
}
