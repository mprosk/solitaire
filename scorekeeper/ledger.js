/**
 * Scorekeeper money rules, kept free of the DOM so they can be checked on their own.
 *
 * Each round, whoever had the best score among the players in it collects from everyone
 * else in it: $1 each, or $2 each if they went out. Several winners (more than one went
 * out, or a tie for best) split the pot. It's paid in dollar bills, so the pot is never
 * cut into cents: each winner gets the whole-dollar share, and any dollars left over go
 * one each to winners picked at random.
 */

/** Dollars each loser pays. */
export function stakeFor(wentOut) {
  return wentOut ? 2 : 1;
}

/** Shuffle a copy of `items` (Fisher–Yates). */
function shuffled(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * How the pot splits, before anyone is picked for the leftovers.
 * `winners` must be a non-empty subset of `participants`.
 */
export function splitFor({ participants, winners, wentOut }) {
  const winnerSet = new Set(winners);
  const losers = participants.filter((id) => !winnerSet.has(id));
  const stake = stakeFor(wentOut);
  const pot = losers.length * stake;
  const share = Math.floor(pot / winners.length);
  return { losers, stake, pot, share, leftover: pot - share * winners.length };
}

/** Each participant's change in dollars for one round: id → whole dollars (+ or −). */
export function settleRound({ participants, winners, wentOut }, random = Math.random) {
  const { losers, stake, share, leftover } = splitFor({ participants, winners, wentOut });
  const lucky = new Set(shuffled(winners, random).slice(0, leftover));
  const payouts = {};
  for (const id of losers) payouts[id] = -stake;
  for (const id of winners) payouts[id] = share + (lucky.has(id) ? 1 : 0);
  return payouts;
}

/** Running totals across rounds: id → dollars. Players with no rounds are at 0. */
export function balancesFor(players, rounds) {
  const balances = new Map(players.map((player) => [player.id, 0]));
  for (const round of rounds) {
    for (const [id, amount] of Object.entries(round.payouts)) {
      balances.set(id, (balances.get(id) ?? 0) + amount);
    }
  }
  return balances;
}

/**
 * Who picks the game next: the first player in the table's order after the last
 * picker who is playing this round. With no rounds yet, the first player playing.
 */
export function suggestPicker(players, participants, lastPickerId) {
  if (!participants.length) return null;
  const playing = new Set(participants);
  const start = players.findIndex((player) => player.id === lastPickerId);
  for (let step = 1; step <= players.length; step += 1) {
    const player = players[(start + step + players.length) % players.length];
    if (player && playing.has(player.id)) return player.id;
  }
  return participants[0];
}

/** "+$3", "−$2", "$0". */
export function formatMoney(amount) {
  if (amount > 0) return `+$${amount}`;
  if (amount < 0) return `−$${-amount}`;
  return "$0";
}

/**
 * Who hands whom how many dollars in a round: [{ from, to, amount, iou }]. Each loser's
 * dollars are dealt out to the winners in order, so a split pot names who is owed.
 * `iouIds` are the losers who didn't pay in cash on the spot.
 */
export function transfersFor(payouts, iouIds = []) {
  const iou = new Set(iouIds);
  const entries = Object.entries(payouts);
  const slots = entries.flatMap(([id, amount]) => (amount > 0 ? Array(amount).fill(id) : []));
  const transfers = [];
  let next = 0;
  for (const [from, amount] of entries) {
    for (let i = 0; i < -amount; i += 1) {
      const to = slots[next];
      next += 1;
      const last = transfers.at(-1);
      if (last?.from === from && last.to === to) last.amount += 1;
      else transfers.push({ from, to, amount: 1, iou: iou.has(from) });
    }
  }
  return transfers;
}

/**
 * Unpaid IOUs, netted between each pair: [{ from, to, amount }] with amount > 0.
 * `payments` are IOUs paid off later: [{ from, to, amount }].
 */
export function outstandingIous(rounds, payments = []) {
  const owed = new Map(); // "a\u0000b" with a < b → dollars a owes b (negative: b owes a)
  const add = (from, to, amount) => {
    const [a, b, sign] = from < to ? [from, to, 1] : [to, from, -1];
    const key = `${a}\u0000${b}`;
    owed.set(key, (owed.get(key) ?? 0) + sign * amount);
  };
  for (const round of rounds) {
    for (const transfer of round.transfers ?? []) {
      if (transfer.iou) add(transfer.from, transfer.to, transfer.amount);
    }
  }
  for (const payment of payments) add(payment.from, payment.to, -payment.amount);
  const result = [];
  for (const [key, amount] of owed) {
    if (!amount) continue;
    const [a, b] = key.split("\u0000");
    result.push(amount > 0 ? { from: a, to: b, amount } : { from: b, to: a, amount: -amount });
  }
  return result;
}
