import { RANKS, createDeck, shuffle, cardMarkup, rankName } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const JACK = 10;
  const QUEEN = 11;
  const KING = 12;
  const FACE_NAMES = { [JACK]: "Jack", [QUEEN]: "Queen", [KING]: "King" };
  const FACE_PLACES = { [JACK]: "on a side", [QUEEN]: "on the top or bottom", [KING]: "in a corner" };
  const PLACE_STATUS = "Tap an empty spot to place the card, or drag it there.";
  const CLEAR_STATUS =
    "Tap two cards that add up to 10 (a 10 clears on its own), then tap the deck to keep dealing.";
  const GRID_SIZE = 4;
  const CELL_COUNT = GRID_SIZE * GRID_SIZE;
  const NUMBER_CARD_COUNT = 40;
  /** A win records the full-frame score: the database accepts no other for one. */
  const WIN_SCORE = 40;
  const FACE_CARD_COUNT = 12;

  /** Face rank each spot is reserved for (null = center, for number cards only). */
  const CELL_FACE = Array.from({ length: CELL_COUNT }, (_, index) => {
    const edgeRow = Math.floor(index / GRID_SIZE) % (GRID_SIZE - 1) === 0;
    const edgeColumn = (index % GRID_SIZE) % (GRID_SIZE - 1) === 0;
    if (edgeRow && edgeColumn) return KING;
    if (edgeRow) return QUEEN;
    if (edgeColumn) return JACK;
    return null;
  });

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    waste: document.querySelector("#waste"),
    grid: document.querySelector("#grid"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** Grid index of the first card of a pair being cleared. */
  let selectedCell = null;
  let dragSession = null;
  let suppressCardClickUntil = 0;

  const shell = createGameShell({
    slug: "picture-frame",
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
      selectedCell = null;
    },
    lossMessage: () => `${lossReason() || "No legal moves remain."} You cleared ${score()} of ${NUMBER_CARD_COUNT} cards.`,
    // The last face card wins with number cards still out.
    winScore: WIN_SCORE,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      saved?.state?.stock &&
      saved.state.grid?.length === CELL_COUNT &&
      saved?.originalDeal
    );
  }

  function restoreSavedGame() {
    return shell.restoreSavedGame(isValidSave, (deal) => {
      ({ state, originalDeal, history } = deal);
      transientStatus = null;
      render();
    });
  }

  function dealGame() {
    return {
      stock: shuffle(createDeck()),
      // The card turned up off the deck, waiting to be placed.
      revealed: null,
      grid: Array(CELL_COUNT).fill(null),
      // Set when the board fills; pairs can be cleared until the next card is dealt.
      clearing: false,
      cleared: 0,
      gameOver: null,
    };
  }

  function startNewGame() {
    state = dealGame();
    advance();
    originalDeal = clone(state);
    history = [];
    transientStatus = null;
    selectedCell = null;
    shell.beginDeal();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    transientStatus = null;
    selectedCell = null;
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
    transientStatus = null;
    selectedCell = null;
    shell.reopenDeal();
    render();
  }

  function isFace(card) {
    return card.rank >= JACK;
  }

  /** Pip value for pairing: ace is 1, ten is 10. */
  function cardValue(card) {
    return card.rank + 1;
  }

  function score() {
    return state.cleared;
  }

  /**
   * Every face card in the frame wins the deal, whatever is left in the deck or the
   * center. Faces only ever go in their own spots and never come off, so a count will do.
   */
  function allFacesFramed() {
    return state.grid.filter((card) => card && isFace(card)).length === FACE_CARD_COUNT;
  }

  function hasEmptyCell() {
    return state.grid.some((card) => !card);
  }

  function emptyFaceCell(rank) {
    return state.grid.findIndex((card, index) => !card && CELL_FACE[index] === rank);
  }

  function facesPlaced(rank) {
    return state.grid.filter((card) => card?.rank === rank).length;
  }

  /** Pairs may come off once the board has filled, or for good once the deck runs out. */
  function canClear() {
    return state.clearing || (!state.stock.length && !state.revealed);
  }

  function hasClearable() {
    const values = state.grid.filter((card) => card && !isFace(card)).map(cardValue);
    if (values.includes(10)) return true;
    return values.some((value, index) => values.indexOf(10 - value, index + 1) !== -1);
  }

  /** Turn up the next card for the player to place, or stop to clear once the board is full. */
  function advance() {
    if (state.gameOver || state.revealed || state.clearing) return;
    // The deal is already won; don't turn up another card.
    if (allFacesFramed()) return;
    if (!hasEmptyCell()) {
      state.clearing = true;
      return;
    }
    if (state.stock.length) state.revealed = state.stock.pop();
  }

  /**
   * Best empty spot for the revealed card: a face card's own spot; for a number card,
   * the center, then frames whose faces are mostly out.
   */
  function suggestedCell() {
    if (isFace(state.revealed)) return emptyFaceCell(state.revealed.rank);
    let best = -1;
    let bestScore = -1;
    state.grid.forEach((card, index) => {
      if (card) return;
      const face = CELL_FACE[index];
      const cellScore = face === null ? 10 : facesPlaced(face);
      if (cellScore > bestScore) {
        best = index;
        bestScore = cellScore;
      }
    });
    return best;
  }

  function placeRevealed(index) {
    if (state.gameOver || !state.revealed) return false;
    if (state.grid[index]) {
      setStatus("That spot is taken. Place the card in an empty spot.");
      return false;
    }
    const card = state.revealed;
    if (isFace(card) && CELL_FACE[index] !== card.rank) {
      setStatus(`The ${card.label} goes ${FACE_PLACES[card.rank]}.`);
      return false;
    }
    shell.saveHistory();
    state.grid[index] = state.revealed;
    state.revealed = null;
    selectedCell = null;
    advance();
    finishMove();
    return true;
  }

  function clearCells(indexes) {
    shell.saveHistory();
    indexes.forEach((index) => {
      state.grid[index] = null;
    });
    state.cleared += indexes.length;
    selectedCell = null;
    finishMove();
  }

  /** Clear `index` on its own (a ten) or with `partner`; returns whether anything cleared. */
  function tryClear(index, partner = null) {
    const card = state.grid[index];
    if (state.gameOver || !card) return false;
    if (isFace(card)) {
      setStatus("Face cards stay in the frame.");
      return false;
    }
    if (!canClear()) {
      setStatus(
        state.revealed
          ? "Place the revealed card first."
          : "You can clear pairs once the board is full.",
      );
      return false;
    }
    if (cardValue(card) === 10) {
      clearCells([index]);
      return true;
    }
    if (partner === null || partner === index) return false;
    const other = state.grid[partner];
    if (!other || isFace(other)) return false;
    if (cardValue(card) + cardValue(other) !== 10) {
      setStatus(`${rankName(other.rank)} and ${rankName(card.rank)} don’t add up to 10.`);
      return false;
    }
    clearCells([partner, index]);
    return true;
  }

  function tapCell(index) {
    if (state.gameOver) return;
    const card = state.grid[index];
    if (!card) {
      if (state.revealed) placeRevealed(index);
      return;
    }
    if (selectedCell === index) {
      selectedCell = null;
      render();
      return;
    }
    if (tryClear(index, selectedCell)) return;
    // Hold it as the first half of a pair (tryClear already explained any refusal).
    if (canClear() && !isFace(card)) {
      const mismatch = selectedCell !== null;
      selectedCell = index;
      if (mismatch) render();
      else setStatus(`Now tap a card that adds up to 10 with the ${rankName(card.rank)}.`);
    }
  }

  function tapRevealed() {
    if (state.gameOver || !state.revealed) return;
    placeRevealed(suggestedCell());
  }

  function drawStock() {
    if (state.gameOver) return;
    if (state.revealed) {
      setStatus(`Place the ${state.revealed.label} first.`);
      return;
    }
    if (!state.stock.length) {
      setStatus("The deck is empty. Clear what pairs you can.");
      return;
    }
    if (!hasEmptyCell()) {
      setStatus("Clear a pair (or a 10) to make room before dealing.");
      return;
    }
    shell.saveHistory();
    state.clearing = false;
    selectedCell = null;
    advance();
    finishMove();
  }

  function finishMove(message = null) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  /** Why the deal can't go on, or null while it can. */
  function lossReason() {
    const card = state.revealed;
    if (card && isFace(card) && emptyFaceCell(card.rank) === -1) {
      return `The ${card.label} had no open spot ${FACE_PLACES[card.rank]}.`;
    }
    return hasLegalMove() ? null : "No pairs are left to clear.";
  }

  function hasLegalMove() {
    // A revealed card always has an empty spot (cards only turn up when one is free);
    // a face card needs one of its own, which lossReason has already checked.
    if (state.revealed) return true;
    if (state.stock.length && hasEmptyCell()) return true;
    return canClear() && hasClearable();
  }

  function evaluateGame() {
    if (state.gameOver) return;
    if (allFacesFramed()) {
      shell.win();
      return;
    }
    if (lossReason()) {
      shell.reachDeadEnd();
    }
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "You framed the board.";
    if (state.gameOver) return lossReason() || "No legal moves remain.";
    if (state.revealed) {
      const card = state.revealed;
      return isFace(card) ? `Place the ${card.label} ${FACE_PLACES[card.rank]}.` : PLACE_STATUS;
    }
    if (canClear()) {
      return state.stock.length ? CLEAR_STATUS : "The deck is out. Clear the last pairs.";
    }
    return PLACE_STATUS;
  }

  /** The shared card face, marked when it's a face card so the frame can style it. */
  function frameCardMarkup(card, extraClass = "") {
    return cardMarkup(card, `${isFace(card) ? "is-face " : ""}${extraClass}`);
  }

  function cellName(index) {
    const face = CELL_FACE[index];
    if (face === null) return "Center spot";
    return `${FACE_NAMES[face]} spot`;
  }

  function renderDeck() {
    elements.stock.className = "card-slot";
    elements.stock.innerHTML = "";
    elements.stock.disabled = Boolean(state.gameOver);
    if (state.stock.length > 0) {
      elements.stock.classList.add("card-back");
      // Points at the deck when dealing is the next step.
      elements.stock.classList.toggle(
        "is-ready",
        !state.gameOver && !state.revealed && hasEmptyCell(),
      );
      elements.stock.innerHTML = `<span class="stock-count">${state.stock.length}</span>`;
      elements.stock.setAttribute(
        "aria-label",
        `Deal the next card, ${state.stock.length} card${state.stock.length === 1 ? "" : "s"} remain`,
      );
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }

    elements.waste.innerHTML = "";
    elements.waste.disabled = Boolean(state.gameOver);
    if (state.revealed) {
      // A face card here is the one that lost the deal.
      elements.waste.innerHTML = frameCardMarkup(
        state.revealed,
        state.gameOver === "loss" ? "is-top is-stuck" : "is-top",
      );
      elements.waste.setAttribute("aria-label", `Revealed card: ${state.revealed.label}`);
    } else {
      elements.waste.setAttribute("aria-label", "No revealed card");
    }
  }

  function renderGrid() {
    elements.grid.innerHTML = "";
    const clearable = !state.gameOver && canClear();
    state.grid.forEach((card, index) => {
      const button = document.createElement("button");
      const face = CELL_FACE[index];
      button.type = "button";
      button.className = `card-slot grid-cell ${face === null ? "is-center" : "is-frame"}`;
      button.dataset.cell = String(index);
      button.disabled = Boolean(state.gameOver);
      if (card) {
        const classes = [
          selectedCell === index ? "selected" : "",
          clearable && !isFace(card) ? "is-clearable" : "",
        ].join(" ");
        button.innerHTML = frameCardMarkup(card, classes);
        button.setAttribute("aria-label", `${cellName(index)}: ${card.label}`);
      } else {
        if (face !== null) button.dataset.hint = RANKS[face];
        button.setAttribute("aria-label", `${cellName(index)}, empty`);
      }
      elements.grid.append(button);
    });
  }

  function render() {
    clearHintOutlines();
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    elements.board.classList.toggle("is-clearing", !state.gameOver && canClear());
    renderDeck();
    renderGrid();
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const cell = (index) => elements.grid.querySelector(`[data-cell="${index}"]`);
    if (state.revealed) {
      const target = suggestedCell();
      if (target === -1) return null;
      return {
        message: `place the ${state.revealed.label} here.`,
        from: () => [elements.waste],
        to: () => [cell(target)],
      };
    }
    if (canClear()) {
      const numbers = state.grid
        .map((card, index) => ({ card, index }))
        .filter(({ card }) => card && !isFace(card));
      const ten = numbers.find(({ card }) => cardValue(card) === 10);
      if (ten) {
        return { message: `clear the ${ten.card.label} on its own.`, from: () => [cell(ten.index)] };
      }
      for (const first of numbers) {
        const second = numbers.find(
          (other) =>
            other.index > first.index && cardValue(first.card) + cardValue(other.card) === 10,
        );
        if (second) {
          return {
            message: `clear the ${rankName(first.card.rank)} and the ${rankName(second.card.rank)}, which add up to 10.`,
            from: () => [cell(first.index), cell(second.index)],
          };
        }
      }
    }
    if (state.stock.length && hasEmptyCell()) {
      return { message: "deal the next card.", from: () => [elements.stock] };
    }
    return null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  function sourceFromElement(element) {
    const cell = element.closest("[data-cell]");
    if (cell) {
      const index = Number(cell.dataset.cell);
      const card = state.grid[index];
      return card && !isFace(card) && canClear() ? { type: "cell", index } : null;
    }
    if (element.closest("#waste") && state.revealed) return { type: "waste" };
    return null;
  }

  function sourceCardElement(source) {
    if (source.type === "waste") return elements.waste.querySelector(".playing-card");
    return elements.grid.querySelector(`[data-cell="${source.index}"] > .playing-card`);
  }

  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const source = sourceFromElement(event.target);
    const card = source && sourceCardElement(source);
    if (!card) return;

    const rect = card.getBoundingClientRect();
    dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      source,
      card,
      ghost: null,
    };
    // Capture on the slot itself: capturing on #grid would retarget the tap's click there.
    (event.target.closest("[data-cell]") || elements.waste).setPointerCapture(event.pointerId);
  }

  function moveDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    const distance = Math.hypot(
      event.clientX - dragSession.startX,
      event.clientY - dragSession.startY,
    );
    if (!dragSession.ghost && distance < 7) return;

    event.preventDefault();
    if (!dragSession.ghost) {
      const ghost = dragSession.card.cloneNode(true);
      ghost.classList.add("drag-ghost");
      ghost.classList.remove("selected");
      ghost.style.width = `${dragSession.card.offsetWidth}px`;
      ghost.style.height = `${dragSession.card.offsetHeight}px`;
      // Inside main so it inherits the board's card sizing.
      elements.board.append(ghost);
      dragSession.card.classList.add("drag-origin");
      document.body.classList.add("dragging");
      dragSession.ghost = ghost;
    }
    dragSession.ghost.style.left = `${event.clientX - dragSession.grabX}px`;
    dragSession.ghost.style.top = `${event.clientY - dragSession.grabY}px`;
  }

  function cleanUpDrag() {
    if (!dragSession) return;
    dragSession.ghost?.remove();
    dragSession.card.classList.remove("drag-origin");
    document.body.classList.remove("dragging");
    dragSession = null;
  }

  function finishDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    if (!dragSession.ghost) {
      // A tap: the click handler takes it from here.
      cleanUpDrag();
      return;
    }

    const { source } = dragSession;
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();

    // The ghost ignores pointer events, so this finds what sits under the finger.
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const cell = hit?.closest("[data-cell]");
    if (cell) {
      const index = Number(cell.dataset.cell);
      if (source.type === "waste") {
        placeRevealed(index);
        return;
      }
      if (source.index !== index && state.grid[index]) {
        // A dragged 10 clears on its own; anything else pairs with the card it lands on.
        if (!tryClear(source.index, index)) render();
        return;
      }
    }
    render();
  }

  function cancelDrag(event) {
    if (dragSession?.pointerId === event.pointerId) cleanUpDrag();
  }

  function isSuppressedClick(event) {
    if (Date.now() < suppressCardClickUntil) {
      event.stopPropagation();
      return true;
    }
    return false;
  }

  elements.stock.addEventListener("click", drawStock);
  elements.waste.addEventListener("click", (event) => {
    if (isSuppressedClick(event)) return;
    tapRevealed();
  });
  elements.grid.addEventListener("click", (event) => {
    if (isSuppressedClick(event)) return;
    const cell = event.target.closest("[data-cell]");
    if (cell) tapCell(Number(cell.dataset.cell));
  });
  [elements.waste, elements.grid].forEach((element) =>
    element.addEventListener("pointerdown", startDrag),
  );
  elements.waste.addEventListener("contextmenu", (event) => event.preventDefault());
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
})();
