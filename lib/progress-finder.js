/**
 * Answers "does any run of moves still get somewhere?" for the board as it stands, for
 * both the end-of-game check and the hints, so the two can't disagree. The search itself
 * is lib/progress-search.js.
 *
 * Nearly every board settles within a few milliseconds and is answered on the spot. The
 * rare big ones go to a worker: the answer is "searching" until onAnswer fires, and
 * asking again then gives the result.
 */
import { applyMove, encodePosition, searchProgress } from "./progress-search.js";

/** Positions looked at right away, on the main thread. */
const INSTANT_LIMIT = 2000;
/** Without workers: how long the page may be held up before assuming a move remains. */
const FALLBACK_LIMIT = 20000;

/**
 * @typedef {import("./progress-search.js").Move} Move
 * @typedef {{ status: "found", move: Move } | { status: "stuck" | "searching" | "unknown" }} Answer
 */

/**
 * @param {object} config
 * @param {import("./progress-search.js").Rules} config.rules
 * @param {() => object} config.board The piles, as encodePosition takes them.
 * @param {() => object[]} config.pastBoards The same for earlier positions, latest last.
 * @param {() => void} config.onAnswer A worker's answer for the current board has landed.
 */
export function createProgressFinder({ rules, board, pastBoards, onAnswer }) {
  let boardKey = null;
  /** Answers for the current board, by goal. @type {Map<number, Answer>} */
  let answers = new Map();
  /** @type {Worker | null} */
  let worker = null;
  let workersFail = false;
  /**
   * The next move from each position along the runs found so far. A hint that has been
   * followed carries on along the same run, so it can't double back.
   * @type {Map<string, Move>}
   */
  const routes = new Map();
  const routeKey = (position, goal) => `${goal} ${JSON.stringify(position)}`;

  /** The answer for a finished search: a run to follow, or `otherwise` if there was none. */
  function settle(position, goal, plan, otherwise) {
    if (!plan) return { status: otherwise };
    if (routes.size > 5000) routes.clear();
    let at = position;
    plan.forEach((move, index) => {
      routes.set(routeKey(at, goal), move);
      if (index < plan.length - 1) at = applyMove(at, move);
    });
    return { status: "found", move: plan[0] };
  }

  function dropWorker() {
    worker?.terminate();
    worker = null;
  }

  function startWorker() {
    worker = new Worker(new URL("./progress-search-worker.js", import.meta.url), { type: "module" });
    worker.addEventListener("message", ({ data }) => {
      const { board: searched, goal } = data.key;
      if (searched !== boardKey) return;
      answers.set(goal, settle(JSON.parse(searched), goal, data.plan, data.farOff ? "unknown" : "stuck"));
      onAnswer();
    });
    worker.addEventListener("error", () => {
      // No module workers here, or the file didn't load: answer on the main thread.
      workersFail = true;
      dropWorker();
      for (const [goal, { status }] of answers) if (status === "searching") answers.delete(goal);
      onAnswer();
    });
  }

  function search(position, goal) {
    const move = routes.get(routeKey(position, goal));
    if (move) return { status: "found", move };
    const quick = searchProgress(position, rules, goal, { limit: INSTANT_LIMIT });
    if (!quick.capped) return settle(position, goal, quick.plan, "stuck");
    // Turning the deck is an answer too: not worth a long search.
    if (position.deckLeft) return { status: "stuck" };
    if (!workersFail && typeof Worker === "function") {
      try {
        if (!worker) startWorker();
        worker.postMessage({ key: { board: boardKey, goal }, position, rules, goal });
        return { status: "searching" };
      } catch {
        workersFail = true;
      }
    }
    const { plan } = searchProgress(position, rules, goal, { limit: FALLBACK_LIMIT });
    return settle(position, goal, plan, "unknown");
  }

  /** A short way to get more than `goal` cards up, or a waiting card played. */
  function find(goal) {
    const position = encodePosition(board());
    const key = JSON.stringify(position);
    if (key !== boardKey) {
      boardKey = key;
      // A search still running is for a board that's gone.
      if ([...answers.values()].some(({ status }) => status === "searching")) dropWorker();
      answers = new Map();
    }
    if (!answers.has(goal)) answers.set(goal, search(position, goal));
    return answers.get(goal);
  }

  const cardsUp = ({ foundations }) => foundations.reduce((total, pile) => total + pile.length, 0);

  /**
   * The most cards the up piles have held since a waiting card was last played or
   * turned. Putting back a card that was just taken down only gets back to this.
   */
  function bestSinceLastCard() {
    const now = board();
    const past = pastBoards();
    const waiting = ({ stock, waste, reserve = [] }) =>
      `${stock.length} ${waste.length} ${reserve.length}`;
    let best = cardsUp(now);
    for (let index = past.length - 1; index >= 0; index -= 1) {
      if (waiting(past[index]) !== waiting(now)) break;
      best = Math.max(best, cardsUp(past[index]));
    }
    return best;
  }

  /** For the end-of-game check: can anything still be gained from here? */
  function isStuck() {
    return find(cardsUp(board())).status === "stuck";
  }

  /**
   * For hints: the next move of a short way forward. It aims past the best this
   * deal has reached, or failing that as high as it can still get. Aiming past the
   * current count instead said to take a card down, then to put it back up, forever.
   * @returns {Answer}
   */
  function nextMove() {
    const lowest = cardsUp(board());
    let answer = { status: "stuck" };
    for (let goal = bestSinceLastCard(); goal >= lowest; goal -= 1) {
      answer = find(goal);
      if (answer.status !== "stuck") break;
    }
    return answer;
  }

  return { isStuck, nextMove };
}

/** For "unknown": there's a way forward too long to spell out, or there may be one. */
const VAGUE_HINT = {
  message: "nothing scores soon. Try moving cards between the stacks.",
  from: () => [],
};

/**
 * The menu Hint for an answer from nextMove, in the shape the game shell's findHint takes.
 * @param {Answer} answer
 * @param {object} game
 * @param {Element | null} game.deck The deck to turn when nothing else helps; null once it's out.
 * @param {(spot: import("./progress-search.js").Spot) => { label: string }[]} game.cardsAt
 * @param {(spot: import("./progress-search.js").Spot, whole: boolean) => Element | null} game.elementAt
 *   What to outline: an end card, or the entire stack when `whole`.
 * @param {string} game.emptyName What this game calls an empty stack.
 */
export function progressHint(answer, { deck, cardsAt, elementAt, emptyName }) {
  if (answer.status !== "found") {
    if (deck) return { message: "turn a card from the deck.", from: () => [deck] };
    if (answer.status === "unknown") return VAGUE_HINT;
    return answer.status === "stuck" ? null : "searching";
  }
  const { move } = answer;
  const source = cardsAt(move.from);
  const card = move.whole ? source[0] : source[source.length - 1];
  const target = cardsAt(move.to);
  const onto = target[target.length - 1];
  let message;
  if (move.to.type === "up") message = `put the ${card.label} up.`;
  else if (!onto) message = `move the ${card.label} into the ${emptyName}.`;
  else if (move.from.type === "up") message = `move the ${card.label} back down onto the ${onto.label}.`;
  else if (move.whole) message = `move the stack starting with the ${card.label} onto the ${onto.label}.`;
  else message = `move the ${card.label} onto the ${onto.label}.`;
  return {
    message,
    from: () => [elementAt(move.from, Boolean(move.whole))],
    to: () => [elementAt(move.to, false)],
  };
}
