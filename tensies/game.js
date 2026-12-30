import { SUITS, RANKS, createDeck, shuffle, cardMarkup } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DECK_SIZE = 52;
  const GROUP_SIZE = 3;
  /** 17 groups of three; the 52nd card is always left over (and always worth 10). */
  const WIN_SCORE = DECK_SIZE - 1;
  /** Cards kept in view at each end of a long row: the only ones a group can use. */
  const END_CARDS = 3;
  const DEFAULT_STATUS =
    "Tap three cards in a row at the ends that add up to 10, 20 or 30, or turn a card.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    lastGroup: document.querySelector("#last-group"),
    row: document.querySelector("#row"),
    rowPreview: document.querySelector("#row-preview"),
    rowPreviewCards: document.querySelector("#row-preview-cards"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** Ids of the cards picked so far for a group (up to three). */
  let selected = [];
  /** Id of the card just turned, so only it plays the slide-in. */
  let justTurnedId = null;
  /** How many cards fit across the row at full size; past that the middle is tucked away. */
  let rowCapacity = Infinity;
  /** Press-and-hold on the tucked-away middle, waiting to fan out the whole row. */
  let rowLongPress = null;
  /** The click that ends a press-and-hold shouldn't close the fan it just opened. */
  let swallowNextClick = false;
  /** The row the open fan shows, so only a change to the row closes it. */
  let previewRowKey = "";

  const shell = createGameShell({
    slug: "tensies",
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
    lossMessage: () => `No more groups add up. You cleared ${score()} of ${WIN_SCORE} cards.`,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      Array.isArray(saved?.state?.stock) &&
      Array.isArray(saved.state.row) &&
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
      // Face down; the last card is the next one turned.
      stock: shuffle(createDeck()),
      // Turned cards, left to right; each new card goes on the right-hand end.
      row: [],
      // The most recent group cleared, shown beside the deck.
      lastGroup: null,
      gameOver: null,
    };
  }

  function startNewGame() {
    state = dealGame();
    originalDeal = clone(state);
    history = [];
    transientStatus = null;
    selected = [];
    justTurnedId = null;
    shell.beginDeal();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    transientStatus = null;
    selected = [];
    justTurnedId = null;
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
    selected = [];
    justTurnedId = null;
    shell.reopenDeal();
    render();
  }

  /** Ace 1, number cards their number, Jack/Queen/King 10. */
  function cardValue(card) {
    return Math.min(card.rank + 1, 10);
  }

  /** Cards cleared in groups; 51 (all but one) wins. */
  function score() {
    return DECK_SIZE - state.stock.length - state.row.length;
  }

  /**
   * Every set of three row positions that can be cleared together: three in a row
   * counted around the ends, so the last cards join up with the first.
   */
  function groupWindows(length = state.row.length) {
    if (length < GROUP_SIZE) return [];
    const last = length - 1;
    if (length === GROUP_SIZE) return [[0, 1, 2]];
    return [
      [last - 2, last - 1, last],
      [last - 1, last, 0],
      [last, 0, 1],
      [0, 1, 2],
    ];
  }

  function groupTotal(indices) {
    return indices.reduce((total, index) => total + cardValue(state.row[index]), 0);
  }

  function isScoringGroup(indices) {
    return groupTotal(indices) % 10 === 0;
  }

  /** Could the card at this row position be part of any group? */
  function isPlayable(index) {
    return groupWindows().some((window) => window.includes(index));
  }

  /** Row positions of the selected cards, in the order they were picked. */
  function selectedIndices() {
    return selected.map((id) => state.row.findIndex((card) => card.id === id));
  }

  /** The window that holds all of these positions, if any. */
  function windowContaining(indices) {
    return groupWindows().find((window) => indices.every((index) => window.includes(index)));
  }

  function hasScoringGroup() {
    return groupWindows().some(isScoringGroup);
  }

  /** Tap on the card at a row position. */
  function tapCard(index) {
    if (state.gameOver) return;
    const card = state.row[index];
    if (!card) return;
    if (state.row.length < GROUP_SIZE) {
      setStatus("A group needs three cards. Turn another card.");
      return;
    }
    if (!isPlayable(index)) {
      setStatus("Only the three cards at either end can go in a group.");
      return;
    }
    if (selected.includes(card.id)) {
      selected = selected.filter((id) => id !== card.id);
      transientStatus = null;
      render();
      return;
    }

    const picked = [...selectedIndices(), index];
    if (!windowContaining(picked)) {
      // Not next to the others (around the ends): start a new group from this card.
      selected = [card.id];
      setStatus("A group is three cards in a row. It can wrap from one end to the other.");
      return;
    }
    if (picked.length < GROUP_SIZE) {
      selected = picked.map((position) => state.row[position].id);
      const total = groupTotal(picked);
      setStatus(
        picked.length === 1
          ? `${cardValue(card)} so far. Pick two more next to it.`
          : `${picked.map((position) => cardValue(state.row[position])).join(" + ")} = ${total} so far. Pick one more.`,
      );
      return;
    }

    const sum = picked.map((position) => cardValue(state.row[position])).join(" + ");
    const total = groupTotal(picked);
    selected = [];
    if (!isScoringGroup(picked)) {
      setStatus(`${sum} = ${total}, not 10, 20 or 30.`);
      return;
    }
    clearGroup(picked, `${sum} = ${total}.`);
  }

  function clearGroup(indices, message) {
    shell.saveHistory();
    // Left to right as they sat in the row, so a wrapped group reads end-then-start.
    const ordered = windowContaining(indices);
    state.lastGroup = ordered.map((index) => state.row[index]);
    state.row = state.row.filter((_, index) => !indices.includes(index));
    selected = [];
    justTurnedId = null;
    finishMove(message);
  }

  function turnCard() {
    if (state.gameOver) return;
    if (!state.stock.length) {
      setStatus("The deck is empty.");
      return;
    }
    shell.saveHistory();
    const card = state.stock.pop();
    state.row.push(card);
    justTurnedId = card.id;
    // The ends just moved, so a half-picked group may no longer line up.
    if (!windowContaining(selectedIndices())) selected = [];
    finishMove();
  }

  function finishMove(message = null) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  function evaluateGame() {
    if (state.gameOver || state.stock.length) return;
    // With the deck used up, the row always holds 1, 4, 7… cards; one left is a win.
    if (score() === WIN_SCORE) {
      shell.win();
      return;
    }
    if (!hasScoringGroup()) {
      shell.reachDeadEnd();
    }
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "You cleared all 17 groups.";
    if (state.gameOver) return "No more groups add up.";
    if (!state.row.length) return "Tap the deck to turn a card.";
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
        `Turn a card, ${state.stock.length} card${state.stock.length === 1 ? "" : "s"} left`,
      );
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }

    const group = state.lastGroup;
    elements.lastGroup.innerHTML = group
      ? `<span class="last-group-label">Last group</span>${group
          .map((card) => `<span class="mini-card ${SUITS[card.suit].color} suit-${SUITS[card.suit].name}">${RANKS[card.rank]}<span class="pip">${SUITS[card.suit].symbol}</span></span>`)
          .join("")}<span class="last-group-total">= ${group.reduce((total, card) => total + cardValue(card), 0)}</span>`
      : "";
    elements.lastGroup.setAttribute(
      "aria-label",
      group ? `Last group: ${group.map((card) => card.label).join(", ")}` : "",
    );
  }

  /** Row positions to draw, with null where the tucked-away middle goes. */
  function visiblePositions() {
    const length = state.row.length;
    if (length <= Math.max(rowCapacity, END_CARDS * 2)) {
      return Array.from({ length }, (_, index) => index);
    }
    return [0, 1, 2, null, length - 3, length - 2, length - 1];
  }

  function renderRow() {
    const length = state.row.length;
    const picked = selectedIndices();
    elements.row.innerHTML = "";
    if (!length) {
      elements.row.innerHTML = `<div class="card-slot row-placeholder" aria-hidden="true"></div>`;
      return;
    }
    visiblePositions().forEach((index) => {
      if (index === null) {
        const hidden = length - END_CARDS * 2;
        const tucked = document.createElement("button");
        tucked.type = "button";
        tucked.className = "row-tucked";
        tucked.dataset.tucked = "";
        tucked.setAttribute(
          "aria-label",
          `${hidden} more card${hidden === 1 ? "" : "s"} in the middle. Press and hold to see the whole row.`,
        );
        tucked.innerHTML = `<span class="row-tucked-count">${hidden}</span><span class="row-tucked-label">more</span>`;
        elements.row.append(tucked);
        return;
      }
      const card = state.row[index];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "card-slot row-cell";
      button.dataset.index = String(index);
      button.disabled = Boolean(state.gameOver);
      const classes = [
        picked.includes(index) ? "selected" : "",
        !state.gameOver && !isPlayable(index) ? "is-blocked" : "",
        card.id === justTurnedId ? "is-new" : "",
      ].join(" ");
      button.innerHTML = cardMarkup(card, classes);
      const place =
        index === 0 ? "first card" : index === length - 1 ? "last card" : `card ${index + 1} of ${length}`;
      button.setAttribute("aria-label", `${card.label}, ${place}`);
      button.setAttribute("aria-pressed", String(picked.includes(index)));
      elements.row.append(button);
    });
  }

  function render() {
    clearHintOutlines();
    // Background redraws (options syncing on sign-in) leave an open fan alone;
    // anything that changes the row closes it.
    if (!elements.rowPreview.hidden && rowKey() !== previewRowKey) closeRow();
    if (selected.length && !windowContaining(selectedIndices())) selected = [];
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderDeck();
    renderRow();
    // The slide-in plays once, on the render right after the turn.
    justTurnedId = null;
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const cardButton = (index) => elements.row.querySelector(`[data-index="${index}"]`);
    const group = groupWindows().find(isScoringGroup);
    if (group) {
      const values = group.map((index) => cardValue(state.row[index]));
      return {
        message: `clear ${values.join(" + ")} = ${groupTotal(group)}.`,
        from: () => group.map(cardButton),
      };
    }
    if (state.stock.length) return { message: "turn another card.", from: () => [elements.stock] };
    return null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  /** Cards that fit across the row at full size, from the live card and gap sizes. */
  function measureRowCapacity() {
    const width = elements.row.clientWidth;
    const cardWidth = elements.stock.offsetWidth;
    if (!width || !cardWidth) return Infinity;
    const gap = parseFloat(window.getComputedStyle(elements.row).columnGap) || 0;
    return Math.max(END_CARDS * 2 + 1, Math.floor((width + gap) / (cardWidth + gap)));
  }

  function updateRowCapacity() {
    const next = measureRowCapacity();
    if (next === rowCapacity) return;
    rowCapacity = next;
    if (state) renderRow();
  }

  function rowKey() {
    return state.row.map((card) => card.id).join();
  }

  /** Fan out every card in the row, first to last, over the board. */
  function showRow() {
    if (!state.row.length) return;
    cancelRowLongPress();
    previewRowKey = rowKey();
    const rowRect = elements.row.getBoundingClientRect();
    elements.rowPreview.style.setProperty("--preview-left", `${rowRect.left}px`);
    elements.rowPreview.style.setProperty("--preview-top", `${Math.max(12, rowRect.top)}px`);
    elements.rowPreview.style.setProperty("--preview-width", `${rowRect.width}px`);
    elements.rowPreviewCards.replaceChildren();
    elements.rowPreview.hidden = false;

    // Paint the overlay first, then deal the cards in on the next frame.
    requestAnimationFrame(() => {
      if (elements.rowPreview.hidden) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const fragment = document.createDocumentFragment();
      const last = state.row.length - 1;
      state.row.forEach((card, index) => {
        const wrap = document.createElement("div");
        wrap.className = "row-preview-card";
        wrap.setAttribute("role", "listitem");
        const place = index === 0 ? ", first" : index === last ? ", last" : "";
        wrap.setAttribute("aria-label", `${card.label}${place}`);
        if (!reduceMotion) wrap.style.setProperty("--deal-delay", `${Math.min(index * 8, 120)}ms`);
        // The three at each end are the ones in play; the middle reads a little quieter.
        const inPlay = index < END_CARDS || index > last - END_CARDS;
        wrap.innerHTML = cardMarkup(card, inPlay ? "" : "is-middle");
        fragment.append(wrap);
      });
      elements.rowPreviewCards.replaceChildren(fragment);
      elements.rowPreview.focus({ preventScroll: true });
    });
  }

  function closeRow() {
    elements.rowPreview.hidden = true;
  }

  function cancelRowLongPress() {
    if (!rowLongPress) return;
    window.clearTimeout(rowLongPress.timer);
    rowLongPress = null;
  }

  /** Press and hold the "more" marker to see the whole row. */
  function startRowLongPress(event) {
    swallowNextClick = false;
    if (event.button !== 0 || !event.target.closest("[data-tucked]")) return;
    cancelRowLongPress();
    const { pointerId } = event;
    rowLongPress = {
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      timer: window.setTimeout(() => {
        if (rowLongPress?.pointerId !== pointerId) return;
        rowLongPress = null;
        swallowNextClick = true;
        showRow();
      }, 550),
    };
  }

  function moveRowLongPress(event) {
    if (rowLongPress?.pointerId !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - rowLongPress.startX, event.clientY - rowLongPress.startY);
    if (distance >= 7) cancelRowLongPress();
  }

  elements.stock.addEventListener("click", turnCard);
  elements.row.addEventListener("click", (event) => {
    // A plain tap on the "more" marker opens the whole row too.
    if (event.target.closest("[data-tucked]")) {
      showRow();
      return;
    }
    const cell = event.target.closest("[data-index]");
    if (cell) tapCard(Number(cell.dataset.index));
  });
  elements.row.addEventListener("pointerdown", startRowLongPress);
  elements.row.addEventListener("contextmenu", (event) => {
    if (event.target.closest("[data-tucked]")) event.preventDefault();
  });
  document.addEventListener("pointermove", moveRowLongPress);
  document.addEventListener("pointerup", cancelRowLongPress);
  document.addEventListener("pointercancel", cancelRowLongPress);
  // Capture, so the release that ends a press-and-hold is eaten before anything sees it.
  document.addEventListener(
    "click",
    (event) => {
      if (swallowNextClick) {
        swallowNextClick = false;
        event.stopPropagation();
        event.preventDefault();
        return;
      }
      if (!elements.rowPreview.hidden) {
        event.stopPropagation();
        event.preventDefault();
        closeRow();
      }
    },
    true,
  );
  elements.rowPreview.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeRow();
  });

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  rowCapacity = measureRowCapacity();
  if (!restoreSavedGame()) startNewGame();
  // Rotating or resizing changes how many cards fit before the middle tucks away.
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(updateRowCapacity).observe(elements.row);
  } else {
    window.addEventListener("resize", updateRowCapacity);
  }
})();
