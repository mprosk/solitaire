/**
 * Checks lib/progress-search.js against a plain brute-force solver on random late-game
 * boards, and replays every run of moves it suggests.
 *
 *   node scripts/test-progress-search.mjs [boards]     (default 300 per game)
 */
import { applyMove, searchProgress } from "../lib/progress-search.js";

const GAMES = {
  "hated-game": { stacks: 6, rules: { alternateColors: true, wholeStacks: true } },
  "aunt-ellas-cross": { stacks: 5, rules: { alternateColors: false, wholeStacks: false } },
};
const BRUTE_LIMIT = 15000;

function random(seed) {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const suitOf = (card) => Math.floor(card / 13);
const isRed = (card) => suitOf(card) % 2 === 1;
const last = (stack) => stack.charCodeAt(stack.length - 1);
const total = (up) => up.reduce((sum, count) => sum + count, 0);

/** A board with runs of cards on the stacks, some cards up, and maybe cards waiting. */
function board({ stacks, rules }, seed) {
  const pick = random(seed * 7919 + 1);
  const baseRank = pick(13);
  const up = [0, 0, 0, 0].map(() => pick(9));
  const left = [];
  for (let suit = 0; suit < 4; suit += 1) {
    for (let step = up[suit]; step < 13; step += 1) left.push(suit * 13 + ((baseRank + step) % 13));
  }
  const piles = Array.from({ length: stacks }, () => "");
  const position = { stacks: piles, up, baseRank, waste: -1, reserve: -1, deckLeft: false };
  for (let tries = 0; tries < 90 && left.length; tries += 1) {
    const at = pick(left.length);
    const to = pick(stacks);
    if (piles[to] && !fits(rules, left[at], last(piles[to]))) continue;
    piles[to] += String.fromCharCode(left.splice(at, 1)[0]);
  }
  if (left.length && pick(2)) position.waste = left.splice(pick(left.length), 1)[0];
  if (left.length && pick(2)) position.reserve = left.splice(pick(left.length), 1)[0];
  return position;
}

const fits = (rules, card, onto) =>
  (card + 1) % 13 === onto % 13 && (!rules.alternateColors || isRed(card) !== isRed(onto));
const goesUp = ({ up, baseRank }, card) =>
  up[suitOf(card)] < 13 && (baseRank + up[suitOf(card)]) % 13 === card % 13;

function gotSomewhere(position, rules, goal) {
  const { stacks, up, waste, reserve } = position;
  if (total(up) > goal) return true;
  if (reserve >= 0 && goesUp(position, reserve)) return true;
  return waste >= 0 && (goesUp(position, waste) || stacks.some((s) => !s || fits(rules, waste, last(s))));
}

function legalMoves(position, rules) {
  const { stacks, up, baseRank } = position;
  const moves = [];
  stacks.forEach((stack, from) => {
    if (!stack) return;
    const spot = { type: "stack", index: from };
    if (goesUp(position, last(stack))) moves.push({ from: spot, to: { type: "up", index: suitOf(last(stack)) } });
    stacks.forEach((target, to) => {
      if (to === from) return;
      const onto = { type: "stack", index: to };
      if (target ? fits(rules, last(stack), last(target)) : stack.length > 1) moves.push({ from: spot, to: onto });
      if (rules.wholeStacks && target && stack.length > 1 && fits(rules, stack.charCodeAt(0), last(target))) {
        moves.push({ from: spot, to: onto, whole: true });
      }
    });
  });
  up.forEach((count, suit) => {
    if (!count) return;
    const card = suit * 13 + ((baseRank + count - 1) % 13);
    stacks.forEach((target, to) => {
      if (target && fits(rules, card, last(target))) {
        moves.push({ from: { type: "up", index: suit }, to: { type: "stack", index: to } });
      }
    });
  });
  return moves;
}

/** true, false, or null when there are too many positions to be sure. */
function bruteForce(start, rules, goal) {
  const seen = new Set();
  const pending = [start];
  while (pending.length) {
    const position = pending.pop();
    const key = JSON.stringify([position.stacks, position.up]);
    if (seen.has(key)) continue;
    if (seen.size > BRUTE_LIMIT) return null;
    seen.add(key);
    if (gotSomewhere(position, rules, goal)) return true;
    for (const move of legalMoves(position, rules)) pending.push(applyMove(position, move));
  }
  return false;
}

/** What's wrong with a suggested run, or null. */
function planProblem(start, rules, goal, plan) {
  let position = start;
  for (const move of plan) {
    if (move.from.type === "waste" || move.from.type === "reserve") {
      return gotSomewhere(position, rules, Infinity) ? null : "plays a waiting card that has no place";
    }
    if (!legalMoves(position, rules).some((legal) => JSON.stringify(legal) === JSON.stringify(move))) {
      return `illegal move ${JSON.stringify(move)}`;
    }
    position = applyMove(position, move);
  }
  return gotSomewhere(position, rules, goal) ? null : "gets nowhere";
}

const boards = Number(process.argv[2] ?? 300);
let failures = 0;
for (const [name, game] of Object.entries(GAMES)) {
  const tally = { forward: 0, stuck: 0, unsure: 0 };
  for (let seed = 1; seed <= boards; seed += 1) {
    const position = board(game, seed);
    const goal = total(position.up) + (seed % 2);
    const truth = bruteForce(position, game.rules, goal);
    for (const deep of [false, true]) {
      const { plan, capped } = searchProgress(position, game.rules, goal, { limit: 60000, deep });
      const problem = plan
        ? truth === false ? "found a way on a stuck board" : planProblem(position, game.rules, goal, plan)
        : truth && !capped ? "missed a way forward" : null;
      if (problem) {
        failures += 1;
        console.error(`${name} board ${seed}${deep ? " (deep)" : ""}: ${problem}`);
      }
    }
    tally[truth === null ? "unsure" : truth ? "forward" : "stuck"] += 1;
  }
  console.log(name, tally);
}
console.log(failures ? `${failures} failures` : "ok");
process.exit(failures ? 1 : 0);
