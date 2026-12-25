/**
 * Live Opponent HUD & Behavioral Read Tracker.
 */

export class TableHUD {
  constructor() {
    this.stats = new Map();
  }

  ensure(playerId, name = '') {
    if (!this.stats.has(playerId)) {
      this.stats.set(playerId, {
        playerId,
        name,
        hands: 0,
        vpipCount: 0,
        pfrCount: 0,
        threeBetCount: 0,
        postflopBetsRaises: 0,
        postflopCalls: 0,
        showdownsWon: 0,
        showdownsSeen: 0,
      });
    }
    const entry = this.stats.get(playerId);
    if (name) entry.name = name;
    return entry;
  }

  recordHand(snapshot) {
    const seats = snapshot.seats.filter((s) => s && s.inCurrentHand);
    for (const p of seats) {
      const st = this.ensure(p.id, p.name);
      st.hands += 1;
      if (p.vpipThisHand) st.vpipCount += 1;
      if (p.pfrThisHand) st.pfrCount += 1;
      if (p.threeBetThisHand) st.threeBetCount += 1;
    }

    for (const ev of snapshot.actionLog || []) {
      if (ev.kind !== 'action' || !ev.playerId || ev.street === 'preflop') continue;
      const st = this.ensure(ev.playerId, ev.playerName || '');
      if (/\b(bets?|raises?)\b|ALL-IN/.test(ev.text)) {
        st.postflopBetsRaises += 1;
      } else if (/\bcalls?\b/.test(ev.text)) {
        st.postflopCalls += 1;
      }
    }

    const summary = snapshot.handSummary;
    if (summary && summary.showdown) {
      for (const id of Object.keys(summary.revealedCards || {})) {
        const st = this.ensure(id);
        st.showdownsSeen += 1;
        if ((summary.payouts?.[id] || 0) > 0) {
          st.showdownsWon += 1;
        }
      }
    }
  }

  getPlayerRead(playerId) {
    const st = this.stats.get(playerId);
    if (!st || st.hands === 0) {
      return {
        hands: 0,
        vpip: 0,
        pfr: 0,
        threeBet: 0,
        af: 0,
        readLabel: 'Unknown',
        readColor: '#64748b',
        confidence: 'none',
      };
    }

    const vpip = Math.round((st.vpipCount / st.hands) * 100);
    const pfr = Math.round((st.pfrCount / st.hands) * 100);
    const threeBet = Math.round((st.threeBetCount / st.hands) * 100);
    const af =
      st.postflopCalls === 0
        ? st.postflopBetsRaises > 0
          ? Number(Math.min(9.9, st.postflopBetsRaises).toFixed(1))
          : 0
        : Number((st.postflopBetsRaises / st.postflopCalls).toFixed(1));

    let readLabel = 'Gathering reads...';
    let readColor = '#94a3b8';
    const confidence = st.hands >= 12 ? 'high' : st.hands >= 5 ? 'medium' : 'low';

    if (st.hands >= 5) {
      const pfrRatio = vpip > 0 ? pfr / vpip : 0;
      if (vpip >= 48 && pfr >= 30) {
        readLabel = 'Maniac / Hyper-Aggro';
        readColor = '#ef4444';
      } else if (vpip >= 42 && pfrRatio < 0.42) {
        readLabel = 'Calling Station / Whale';
        readColor = '#38bdf8';
      } else if (vpip <= 17 && pfr <= 13) {
        readLabel = 'Tight / Nit';
        readColor = '#94a3b8';
      } else if (vpip >= 29 && pfr >= 20) {
        readLabel = 'Loose-Aggressive (LAG)';
        readColor = '#f59e0b';
      } else if (vpip >= 26 && pfrRatio < 0.45) {
        readLabel = 'Loose-Passive / Trappy';
        readColor = '#ec4899';
      } else if (vpip <= 28 && pfr >= 14 && af >= 1.8) {
        readLabel = 'Tight-Aggressive (TAG)';
        readColor = '#22c55e';
      } else {
        readLabel = 'Balanced Regular';
        readColor = '#2dd4bf';
      }
    }

    return {
      hands: st.hands,
      vpip,
      pfr,
      threeBet,
      af,
      readLabel,
      readColor,
      confidence,
    };
  }

  serialize() {
    return Object.fromEntries(
      [...this.stats.entries()].map(([id, st]) => [id, { ...st }])
    );
  }

  static deserialize(data) {
    const hud = new TableHUD();
    if (data && typeof data === 'object') {
      for (const [id, st] of Object.entries(data)) {
        hud.stats.set(id, { ...st });
      }
    }
    return hud;
  }
}
