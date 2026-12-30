import { SUITS, RANKS, createDeck, shuffle, cardMarkup } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DECK_SIZE = 52;
  /** Every card discarded: an empty hand. */
  const WIN_SCORE = DECK_SIZE;
  const DEFAULT_STATUS = "Tap the cards to discard when they make a play, or pick up a card.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    row: document.querySelector("#row"),
    lastDiscard: document.querySelector("#last-discard"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** Ids of the cards tapped so far toward a discard. */
  let selected = [];
  /** Id of the card just picked up, so only it plays the slide-in. */
  let justDealtId = null;

  const shell = createGameShell({
    slug: "subway",
    board: elements.board,
    deal: () => ({ state, originalDeal, history }),
    score,
    render,
    evaluateGame,
    startNewGame,
    restartGame,
    undo,
    setStatus,
    findHint,
    // Start the hinted move from scratch: drop any half-picked move.
    beforeHint: () => {
      selected = [];
    },
    lossMessage: () => `No more plays. You discarded ${score()} of ${WIN_SCORE} cards.`,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      Array.isArray(saved?.state?.stock) &&
      Array.isArray(saved.state.row) &&
      saved.state.row.every((card) => Number.isInteger(card?.rank)) &&
      Array.isArray(saved?.originalDeal?.stock)
    );
  }

  function restoreSavedGame() {
    return shell.restoreSavedGame(isValidSave, (deal) => {
      ({ state, originalDeal, history } = deal);
      transientStatus = null;
    });
  }

  function dealGame() {
    return {
      // Face down; the last card is the next one picked up.
      stock: shuffle(createDeck()),
      // The hand, left to right; each card picked up goes on the right-hand end.
      row: [],
      // The most recent cards discarded, shown beside the deck.
      lastDiscard: null,
      gameOver: null,
    };
  }

  function resetTransient() {
    transientStatus = null;
    selected = [];
    justDealtId = null;
  }

  function startNewGame() {
    state = dealGame();
    originalDeal = clone(state);
    history = [];
    resetTransient();
    shell.beginDeal();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    resetTransient();
    shell.reopenDeal();
    render();
  }

  function undo() {
    const previous = history.pop();
    if (!previous) {
      setStatus("There is nothing to undo.");
      return;
    }

    state = previous;
    resetTransient();
    shell.reopenDeal();
    render();
  }

  function shortName(card) {
    return `${RANKS[card.rank]}${SUITS[card.suit].symbol}`;
  }

  /** Cards discarded; all 52 (an empty hand) wins. */
  function score() {
    return DECK_SIZE - state.stock.length - state.row.length;
  }

  /**
   * Every play the hand allows right now, each with the hand positions it discards:
   *  - a pair of the same rank side by side: both go;
   *  - two of the same suit with two cards between them: the two between go;
   *  - two of the same rank with two cards between them: all four go.
   */
  function legalPlays() {
    const row = state.row;
    const plays = [];
    for (let index = 0; index < row.length; index += 1) {
      const card = row[index];
      const next = row[index + 1];
      if (next && next.rank === card.rank) {
        plays.push({ kind: "pair", discard: [index, index + 1] });
      }
      const far = row[index + 3];
      if (!far) continue;
      if (far.rank === card.rank) {
        plays.push({ kind: "four", discard: [index, index + 1, index + 2, index + 3] });
      } else if (far.suit === card.suit) {
        plays.push({ kind: "between", discard: [index + 1, index + 2], ends: [index, index + 3] });
      }
    }
    return plays;
  }

  function hasLegalPlay() {
    return legalPlays().length > 0;
  }

  /** Hand positions of the selected cards, in hand order. */
  function selectedIndices() {
    return selected
      .map((id) => state.row.findIndex((card) => card.id === id))
      .filter((index) => index !== -1)
      .sort((a, b) => a - b);
  }

  function sameSet(a, b) {
    return a.length === b.length && a.every((index) => b.includes(index));
  }

  /** Plays the picked cards could still be heading for. */
  function playsContaining(indices, plays = legalPlays()) {
    return plays.filter((play) => indices.every((index) => play.discard.includes(index)));
  }

  function describePlay(play) {
    const cards = play.discard.map((index) => shortName(state.row[index]));
    if (play.kind === "pair") return `Discarded the pair: ${cards.join(" ")}.`;
    if (play.kind === "four") return `Discarded all four: ${cards.join(" ")}.`;
    const [left, right] = play.ends.map((index) => shortName(state.row[index]));
    return `Discarded ${cards.join(" ")} from between the ${left} and the ${right}.`;
  }

  /** Tap on the card at a hand position. */
  function tapCard(index) {
    if (state.gameOver) return;
    const card = state.row[index];
    if (!card) return;
    const plays = legalPlays();
    const current = selectedIndices();

    if (selected.includes(card.id)) {
      // Picked cards that are a whole play on their own, inside a bigger one still
      // being picked: tapping one again settles for the smaller play.
      const exact = plays.find((play) => sameSet(play.discard, current));
      if (exact) {
        discard(exact);
        return;
      }
      selected = selected.filter((id) => id !== card.id);
      transientStatus = null;
      render();
      return;
    }

    if (!plays.some((play) => play.discard.includes(index))) {
      selected = [];
      setStatus(`The ${shortName(card)} isn't part of a play right now.`);
      return;
    }

    let picked = [...current, index].sort((a, b) => a - b);
    let options = playsContaining(picked, plays);
    if (!options.length) {
      // Not part of the same play as the others: start over from this card.
      picked = [index];
      options = playsContaining(picked, plays);
    }
    selected = picked.map((position) => state.row[position].id);

    const exact = options.find((play) => sameSet(play.discard, picked));
    const bigger = options.filter((play) => play.discard.length > picked.length);
    if (exact && !bigger.length) {
      discard(exact);
      return;
    }
    if (exact) {
      setStatus("Tap the other two to discard all four, or tap a picked card again to discard just these two.");
      return;
    }
    const need = Math.min(...options.map((play) => play.discard.length)) - picked.length;
    setStatus(`Tap ${need === 1 ? "one more card" : `${need} more cards`} to discard.`);
  }

  function discard(play) {
    shell.saveHistory();
    const message = describePlay(play);
    state.lastDiscard = play.discard.map((index) => state.row[index]);
    state.row = state.row.filter((_, index) => !play.discard.includes(index));
    selected = [];
    justDealtId = null;
    finishMove(message);
  }

  function dealCard() {
    if (state.gameOver) return;
    if (!state.stock.length) {
      setStatus("The deck is empty.");
      return;
    }
    shell.saveHistory();
    const card = state.stock.pop();
    state.row.push(card);
    selected = [];
    justDealtId = card.id;
    finishMove();
  }

  function finishMove(message = null) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  function evaluateGame() {
    if (state.gameOver || state.stock.length) return;
    if (score() === WIN_SCORE) {
      shell.win();
      return;
    }
    if (hasLegalPlay()) return;
    shell.reachDeadEnd();
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "Every card is discarded.";
    if (state.gameOver) return "No more plays.";
    if (!state.row.length) return "Tap the deck to pick up a card.";
    return DEFAULT_STATUS;
  }

  function renderDeck() {
    elements.stock.className = "card-slot";
    elements.stock.innerHTML = "";
    elements.stock.disabled = Boolean(state.gameOver) || !state.stock.length;
    if (state.stock.length > 0) {
      elements.stock.classList.add("card-back");
      elements.stock.innerHTML = `<span class="stock-count">${state.stock.length}</span>`;
      elements.stock.setAttribute(
        "aria-label",
        `Pick up a card, ${state.stock.length} card${state.stock.length === 1 ? "" : "s"} left`,
      );
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }

    const cards = state.lastDiscard;
    elements.lastDiscard.innerHTML = cards
      ? `<span class="last-group-label">Last discard</span>${cards
          .map((card) => `<span class="mini-card ${SUITS[card.suit].color} suit-${SUITS[card.suit].name}">${RANKS[card.rank]}<span class="pip">${SUITS[card.suit].symbol}</span></span>`)
          .join("")}`
      : "";
    elements.lastDiscard.setAttribute(
      "aria-label",
      cards ? `Last discard: ${cards.map((card) => card.label).join(", ")}` : "",
    );
  }

  function renderRow() {
    elements.row.innerHTML = "";
    if (!state.row.length) {
      elements.row.innerHTML = `<div class="card-slot row-placeholder" aria-hidden="true"></div>`;
      return;
    }
    const picked = selectedIndices();
    const length = state.row.length;
    state.row.forEach((card, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "card-slot hand-card";
      button.dataset.index = String(index);
      button.disabled = Boolean(state.gameOver);
      const classes = [
        picked.includes(index) ? "selected" : "",
        card.id === justDealtId ? "is-new" : "",
      ].join(" ");
      button.innerHTML = cardMarkup(card, classes);
      button.setAttribute("aria-label", `${card.label}, card ${index + 1} of ${length}`);
      button.setAttribute("aria-pressed", String(picked.includes(index)));
      elements.row.append(button);
    });
  }

  function render() {
    clearHintOutlines();
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderDeck();
    renderRow();
    // The slide-in plays once, on the render right after the pick-up.
    justDealtId = null;
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const cardButton = (index) => elements.row.querySelector(`[data-index="${index}"]`);
    const [play] = legalPlays();
    if (play) {
      const cards = play.discard.map((index) => shortName(state.row[index])).join(" ");
      let message = `discard the pair ${cards}.`;
      if (play.kind === "four") message = `discard all four: ${cards}.`;
      if (play.kind === "between") {
        const [left, right] = play.ends.map((index) => shortName(state.row[index]));
        message = `discard ${cards} from between the ${left} and the ${right}.`;
      }
      return {
        message,
        from: () => play.discard.map(cardButton),
        to: () => (play.ends ?? []).map(cardButton),
      };
    }
    if (state.stock.length) return { message: "pick up another card.", from: () => [elements.stock] };
    return null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  elements.stock.addEventListener("click", dealCard);
  elements.row.addEventListener("click", (event) => {
    const cell = event.target.closest("[data-index]");
    if (cell) tapCard(Number(cell.dataset.index));
  });

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
})();
