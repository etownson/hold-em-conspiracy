/**
 * Exact Main Pot & Side Pot calculation and showdown payout distribution
 * for No-Limit Texas Hold'em.
 */

export function buildPots(participants) {
  const contribs = participants
    .filter((p) => p.totalContributed > 0)
    .map((p) => ({
      id: p.id,
      amount: p.totalContributed,
      folded: Boolean(p.folded),
    }));

  if (contribs.length === 0) {
    return { pots: [], refunds: [] };
  }

  const levels = [...new Set(contribs.map((c) => c.amount))].sort((a, b) => a - b);

  const rawSlices = [];
  let prevLevel = 0;

  for (const level of levels) {
    const sliceHeight = level - prevLevel;
    if (sliceHeight <= 0) continue;

    let sliceTotal = 0;
    const eligibleIds = [];

    for (const c of contribs) {
      if (c.amount >= level) {
        sliceTotal += sliceHeight;
        if (!c.folded) {
          eligibleIds.push(c.id);
        }
      }
    }

    if (sliceTotal > 0) {
      rawSlices.push({
        amount: sliceTotal,
        eligibleIds,
      });
    }
    prevLevel = level;
  }

  const sortedDesc = [...contribs].sort((a, b) => b.amount - a.amount);
  const refunds = [];

  if (sortedDesc.length >= 1) {
    const highest = sortedDesc[0];
    const secondHighest = sortedDesc.length >= 2 ? sortedDesc[1].amount : 0;
    const uncalledExcess = highest.amount - secondHighest;

    if (uncalledExcess > 0 && !highest.folded) {
      refunds.push({ id: highest.id, amount: uncalledExcess });
      let toDeduct = uncalledExcess;
      for (let i = rawSlices.length - 1; i >= 0 && toDeduct > 0; i--) {
        const take = Math.min(rawSlices[i].amount, toDeduct);
        rawSlices[i].amount -= take;
        toDeduct -= take;
      }
    }
  }

  const merged = [];
  for (const slice of rawSlices) {
    if (slice.amount <= 0) continue;
    const key = [...slice.eligibleIds].sort().join(',');
    const prev = merged[merged.length - 1];
    if (prev && prev._key === key) {
      prev.amount += slice.amount;
    } else {
      merged.push({
        amount: slice.amount,
        eligibleIds: [...slice.eligibleIds],
        _key: key,
      });
    }
  }

  const pots = merged.map((m, idx) => ({
    name: idx === 0 ? 'Main Pot' : `Side Pot ${idx}`,
    amount: m.amount,
    eligibleIds: m.eligibleIds,
  }));

  return { pots, refunds };
}

export function distributePots(
  pots,
  handResults,
  clockwiseOrderFromLeftOfButton,
  { rakeAmount = 0, chipUnit = 1 } = {}
) {
  let remainingRake = Math.max(0, rakeAmount);
  const payoutsByPlayer = new Map();
  const potBreakdowns = [];

  const orderRank = new Map();
  clockwiseOrderFromLeftOfButton.forEach((id, idx) => orderRank.set(id, idx));

  for (const pot of pots) {
    const rakeFromThisPot = Math.min(pot.amount, remainingRake);
    remainingRake -= rakeFromThisPot;
    const netPot = pot.amount - rakeFromThisPot;

    if (netPot <= 0 || pot.eligibleIds.length === 0) {
      potBreakdowns.push({
        name: pot.name,
        grossAmount: pot.amount,
        rake: rakeFromThisPot,
        netAmount: netPot,
        eligibleIds: [...pot.eligibleIds],
        winners: [],
      });
      continue;
    }

    let winnerIds = [];
    if (pot.eligibleIds.length === 1) {
      winnerIds = [pot.eligibleIds[0]];
    } else {
      let bestScore = -1;
      for (const id of pot.eligibleIds) {
        const evalRes = handResults.get(id);
        const score = evalRes ? evalRes.score : -1;
        if (score > bestScore) {
          bestScore = score;
          winnerIds = [id];
        } else if (score === bestScore) {
          winnerIds.push(id);
        }
      }
    }

    winnerIds.sort((a, b) => (orderRank.get(a) ?? 999) - (orderRank.get(b) ?? 999));

    const totalUnits = Math.floor(netPot / chipUnit);
    const remainderSubUnits = netPot - totalUnits * chipUnit;
    const baseUnitsEach = Math.floor(totalUnits / winnerIds.length);
    let oddUnits = totalUnits - baseUnitsEach * winnerIds.length;

    const winnerPayouts = [];
    for (let i = 0; i < winnerIds.length; i++) {
      const id = winnerIds[i];
      let won = baseUnitsEach * chipUnit;
      if (oddUnits > 0) {
        won += chipUnit;
        oddUnits--;
      }
      if (i === 0 && remainderSubUnits > 0) {
        won += remainderSubUnits;
      }
      payoutsByPlayer.set(id, (payoutsByPlayer.get(id) || 0) + won);
      winnerPayouts.push({
        id,
        amount: won,
        handLabel: handResults.get(id)?.label || 'Last Player Standing',
        winningCards: handResults.get(id)?.cards || [],
      });
    }

    potBreakdowns.push({
      name: pot.name,
      grossAmount: pot.amount,
      rake: rakeFromThisPot,
      netAmount: netPot,
      eligibleIds: [...pot.eligibleIds],
      winners: winnerPayouts,
    });
  }

  return {
    payoutsByPlayer,
    potBreakdowns,
    totalRakeTaken: rakeAmount - remainingRake,
  };
}
