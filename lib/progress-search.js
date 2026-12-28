/**
 * The search behind the end-of-game check and the hints in games whose moves can go in
 * circles (The Hated Game, Aunt Ella's Cross): does any run of moves get somewhere?
 *
 * Moving cards between stacks, or taking them back down from the up piles, isn't
 * progress on its own. Progress is the up piles holding more cards than `goal`, or a
 * waiting card (off the revealed or sideways pile) finding a place. While the deck still
 * has cards, emptying a stack for one of them counts too, and nothing comes back down.
 *
 * Pure and DOM-free, so it runs in progress-search-worker.js or a test. A card is
 * suit * 13 + rank; a stack is a string with one character per card; an up pile is just
 * its length, since its cards follow from the base rank. Stacks are interchangeable, so
 * positions that differ only in stack order count as one.
 */

const RANKS = 13;
/** Trusting the guess this much finds runs in far fewer positions, and still short ones. */
const GUESS_WEIGHT = 4;

/**
 * @typedef {{ type: "stack" | "up" | "waste" | "reserve", index?: number }} Spot
 * @typedef {{ from: Spot, to: Spot, whole?: boolean }} Move `whole` moves the entire stack.
 *
 * @typedef {object} Rules
 * @property {boolean} alternateColors Stacks build down in alternating colors, not any suit.
 * @property {boolean} wholeStacks A whole stack can move onto another, not just its end card.
 *
 * @typedef {object} Position
 * @property {string[]} stacks
 * @property {number[]} up Cards in each suit's up pile.
 * @property {number} baseRank The rank every up pile starts from.
 * @property {number} waste The revealed card: goes up, onto a stack or into an empty one. -1 if none.
 * @property {number} reserve A card that can only go up. -1 if none.
 * @property {boolean} deckLeft The deck still has cards to turn.
 */

/** @param {{ suit: number, rank: number } | undefined} card */
function encodeCard(card) {
  return card ? card.suit * RANKS + card.rank : -1;
}

/** @returns {Position} */
export function encodePosition({ stacks, foundations, baseRank, waste, reserve = [], stock }) {
  return {
    stacks: stacks.map((stack) => String.fromCharCode(...stack.map(encodeCard))),
    up: foundations.map((pile) => pile.length),
    baseRank,
    waste: encodeCard(waste[waste.length - 1]),
    reserve: encodeCard(reserve[reserve.length - 1]),
    deckLeft: stock.length > 0,
  };
}

/** The position after a move the search made. A waiting card's move ends a run, so it isn't handled. */
export function applyMove(position, { from, to, whole }) {
  const stacks = position.stacks.slice();
  const up = position.up.slice();
  let cards;
  if (from.type === "up") {
    up[from.index] -= 1;
    const rank = (position.baseRank + up[from.index]) % RANKS;
    cards = String.fromCharCode(from.index * RANKS + rank);
  } else {
    const stack = stacks[from.index];
    cards = whole ? stack : stack.slice(-1);
    stacks[from.index] = stack.slice(0, stack.length - cards.length);
  }
  if (to.type === "up") up[to.index] += 1;
  else stacks[to.index] += cards;
  return { ...position, stacks, up };
}

/**
 * A short run of moves that gets somewhere, if there is one.
 *
 * Looks first at the positions that seem closest: few moves in, with few cards on top of
 * one that can go up next. `deep` drops that and just keeps going from the latest
 * position. It's good for telling whether a crowded board has any way forward at all,
 * but the run it finds can wander for thousands of moves.
 *
 * @param {Position} position
 * @param {Rules} rules
 * @param {number} goal Cards the up piles must beat.
 * @param {{ limit?: number, deep?: boolean }} [options] `limit`: positions to look at
 *   before giving up.
 * @returns {{ plan: Move[] | null, capped: boolean, visited: number }} `plan` is null when
 *   nothing gets there, or (`capped`) when the search gave up first.
 */
export function searchProgress(position, rules, goal, { limit = Infinity, deep = false } = {}) {
  const { baseRank, waste, reserve, deckLeft } = position;
  const emptyingHelps = deckLeft && position.stacks.every(Boolean);
  const suitOf = (card) => (card / RANKS) | 0;
  const isRed = (card) => suitOf(card) % 2 === 1;
  const endOf = (stack) => stack.charCodeAt(stack.length - 1);
  // An up pile with `count` cards next takes rank baseRank + count (wrapping King to Ace).
  const goesUp = (card, up) => {
    const count = up.charCodeAt(suitOf(card));
    return count < RANKS && card % RANKS === (baseRank + count) % RANKS;
  };
  const fits = (card, onto) =>
    (card + 1) % RANKS === onto % RANKS && (!rules.alternateColors || isRed(card) !== isRed(onto));
  const withCount = (up, suit, change) =>
    up.slice(0, suit) + String.fromCharCode(up.charCodeAt(suit) + change) + up.slice(suit + 1);
  const keyOf = (stacks, up) => `${up}${[...stacks].sort().join("\x7f")}`;

  // `parents` and `moves` run alongside `positions` to read the run back.
  const positions = [{ stacks: position.stacks, up: String.fromCharCode(...position.up) }];
  const parents = [-1];
  const moves = [null];
  const seen = new Set([keyOf(positions[0].stacks, positions[0].up)]);
  const planTo = (index, last) => {
    const plan = [last];
    for (let at = index; parents[at] !== -1; at = parents[at]) plan.unshift(moves[at]);
    return { plan, capped: false, visited: seen.size };
  };

  /** Moves made to reach each position. */
  const depths = [0];
  /** Positions still to look at, by how far off progress seems. */
  const pending = [[0]];
  let nearest = 0;

  /** A guess at the moves still needed: cards on top of the next one up, and cards short of the goal. */
  const movesLeft = (stacks, up) => {
    let covering = Infinity;
    let upTotal = 0;
    for (let suit = 0; suit < up.length; suit += 1) {
      const count = up.charCodeAt(suit);
      upTotal += count;
      if (count === RANKS) continue;
      const next = String.fromCharCode(suit * RANKS + ((baseRank + count) % RANKS));
      for (const stack of stacks) {
        const at = stack.indexOf(next);
        if (at !== -1) covering = Math.min(covering, stack.length - 1 - at);
      }
    }
    return Math.max(1, goal + 1 - upTotal) + (covering === Infinity ? 52 : covering);
  };

  for (;;) {
    while (nearest < pending.length && !pending[nearest]?.length) nearest += 1;
    if (nearest === pending.length) break;
    const head = pending[nearest].pop();
    if (seen.size > limit) return { plan: null, capped: true, visited: seen.size };
    const { stacks, up } = positions[head];
    positions[head] = null; // Only its move is needed from here on.
    const firstChild = positions.length;
    const visit = (changes, nextUp, move) => {
      const changed = stacks.slice();
      for (const [index, stack] of changes) changed[index] = stack;
      const key = keyOf(changed, nextUp);
      if (seen.has(key)) return;
      seen.add(key);
      positions.push({ stacks: changed, up: nextUp });
      parents.push(head);
      moves.push(move);
    };

    let upTotal = 0;
    for (let suit = 0; suit < up.length; suit += 1) upTotal += up.charCodeAt(suit);

    // Is this position one move from getting somewhere? Cards going up come first.
    const goUp = (from, card) => planTo(head, { from, to: { type: "up", index: suitOf(card) } });
    if (reserve !== -1 && goesUp(reserve, up)) return goUp({ type: "reserve" }, reserve);
    if (upTotal + 1 > goal) {
      const index = stacks.findIndex((stack) => stack && goesUp(endOf(stack), up));
      if (index !== -1) return goUp({ type: "stack", index }, endOf(stacks[index]));
    }
    if (waste !== -1) {
      if (goesUp(waste, up)) return goUp({ type: "waste" }, waste);
      let index = stacks.indexOf("");
      if (index === -1) index = stacks.findIndex((stack) => fits(waste, endOf(stack)));
      if (index !== -1) return planTo(head, { from: { type: "waste" }, to: { type: "stack", index } });
    }

    for (let from = 0; from < stacks.length; from += 1) {
      if (!stacks[from]) continue;
      const card = endOf(stacks[from]);
      if (!goesUp(card, up)) continue;
      visit([[from, stacks[from].slice(0, -1)]], withCount(up, suitOf(card), 1), {
        from: { type: "stack", index: from },
        to: { type: "up", index: suitOf(card) },
      });
    }

    for (let from = 0; from < stacks.length; from += 1) {
      const stack = stacks[from];
      if (!stack) continue;
      const end = endOf(stack);
      const rest = stack.slice(0, -1);
      let triedEmpty = false;
      for (let to = 0; to < stacks.length; to += 1) {
        if (to === from) continue;
        const target = stacks[to];
        const spots = { from: { type: "stack", index: from }, to: { type: "stack", index: to } };
        if (!target) {
          // A lone card into an empty stack only moves the hole, and one hole is as good as
          // another. While the deck lasts, its next card fills the hole.
          if (!rest || triedEmpty || deckLeft) continue;
          triedEmpty = true;
          visit([[from, rest], [to, stack.slice(-1)]], up, spots);
          continue;
        }
        const onto = endOf(target);
        if (emptyingHelps) {
          if (!rest && fits(end, onto)) return planTo(head, spots);
          if (rules.wholeStacks && rest && fits(stack.charCodeAt(0), onto)) {
            return planTo(head, { ...spots, whole: true });
          }
        }
        if (fits(end, onto)) visit([[from, rest], [to, target + stack.slice(-1)]], up, spots);
        if (rules.wholeStacks && rest && fits(stack.charCodeAt(0), onto)) {
          visit([[from, ""], [to, target + stack]], up, { ...spots, whole: true });
        }
      }
    }

    // Cards back down off the up piles, a last resort once the deck is out.
    for (let suit = 0; suit < up.length && !deckLeft; suit += 1) {
      const count = up.charCodeAt(suit);
      if (!count) continue;
      const card = suit * RANKS + ((baseRank + count - 1) % RANKS);
      for (let to = 0; to < stacks.length; to += 1) {
        const target = stacks[to];
        if (!target || !fits(card, endOf(target))) continue;
        visit([[to, target + String.fromCharCode(card)]], withCount(up, suit, -1), {
          from: { type: "up", index: suit },
          to: { type: "stack", index: to },
        });
      }
    }
    for (let child = positions.length - 1; child >= firstChild; child -= 1) {
      const { stacks: childStacks, up: childUp } = positions[child];
      depths[child] = depths[head] + 1;
      const cost = deep ? 0 : depths[child] + GUESS_WEIGHT * movesLeft(childStacks, childUp);
      (pending[cost] ??= []).push(child);
      nearest = Math.min(nearest, cost);
    }
  }
  return { plan: null, capped: false, visited: seen.size };
}
