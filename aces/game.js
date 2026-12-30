import { SUITS, RANKS, createDeck, shuffle, cardMarkup } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DECK_SIZE = 52;
  const PILE_COUNT = 4;
  /** Everything but the four Aces, which nothing outranks. */
  const WIN_SCORE = DECK_SIZE - PILE_COUNT;
  const DEFAULT_STATUS =
    "Tap a bottom card to discard it when a higher card of its suit is showing, or deal four more.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    piles: document.querySelector("#piles"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** An empty pile the player tapped: the next card tapped moves there. */
  let targetPile = null;
  /** Ids of the cards just dealt, so only they play the deal-in. */
  let justDealtIds = [];
  /** A bottom card being dragged toward an empty pile. */
  let dragSession = null;
  /** The click that ends a drag shouldn't also count as a tap on the card. */
  let suppressCardClickUntil = 0;

  const shell = createGameShell({
    slug: "aces",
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
      targetPile = null;
    },
    lossMessage: () => `No more cards can go. You discarded ${score()} of ${WIN_SCORE} cards.`,
    onDeckPositionChange: () => {
      // The deck moving above or below the piles changes how much room they have.
      if (state) renderPiles();
    },
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      Array.isArray(saved?.state?.stock) &&
      Array.isArray(saved.state.discard) &&
      Array.isArray(saved.state.piles) &&
      saved.state.piles.length === PILE_COUNT &&
      saved.state.piles.every(Array.isArray) &&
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
      // Face down; the last card is the next one dealt.
      stock: shuffle(createDeck()),
      // Four piles, first card at the top; the last card is the bottom one, in play.
      piles: Array.from({ length: PILE_COUNT }, () => []),
      // Discarded cards, the latest last.
      discard: [],
      gameOver: null,
    };
  }

  function resetTransient() {
    transientStatus = null;
    targetPile = null;
    justDealtIds = [];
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

  /** Aces high: 2 is lowest, Ace highest. */
  function rankValue(card) {
    return card.rank === 0 ? RANKS.length : card.rank;
  }

  function shortName(card) {
    return `${RANKS[card.rank]}${SUITS[card.suit].symbol}`;
  }

  /** Cards discarded; 48 (all but the Aces) wins. */
  function score() {
    return state.discard.length;
  }

  function bottomCard(pileIndex) {
    const pile = state.piles[pileIndex];
    return pile[pile.length - 1] ?? null;
  }

  /** A higher card of the same suit at the bottom of another pile, if one is showing. */
  function outrankingCard(card) {
    let best = null;
    for (let index = 0; index < PILE_COUNT; index += 1) {
      const other = bottomCard(index);
      if (!other || other.id === card.id || other.suit !== card.suit) continue;
      if (rankValue(other) > rankValue(card) && (!best || rankValue(other) > rankValue(best))) {
        best = other;
      }
    }
    return best;
  }

  function emptyPileIndex() {
    return state.piles.findIndex((pile) => pile.length === 0);
  }

  /** A move into an empty pile only helps when it uncovers a card. */
  function canFillEmptyPile() {
    return emptyPileIndex() !== -1 && state.piles.some((pile) => pile.length > 1);
  }

  function hasLegalMove() {
    if (canFillEmptyPile()) return true;
    for (let index = 0; index < PILE_COUNT; index += 1) {
      const card = bottomCard(index);
      if (card && outrankingCard(card)) return true;
    }
    return false;
  }

  /** Tap on a card in a pile. */
  function tapCard(pileIndex, cardIndex) {
    if (state.gameOver) return;
    const pile = state.piles[pileIndex];
    const card = pile[cardIndex];
    if (!card) return;
    if (cardIndex !== pile.length - 1) {
      setStatus("Only the bottom card of each pile can be played.");
      return;
    }

    if (targetPile !== null) {
      const to = targetPile;
      targetPile = null;
      if (state.piles[to].length) {
        setStatus(DEFAULT_STATUS);
        return;
      }
      if (pile.length === 1) {
        setStatus(`The ${shortName(card)} is already on its own.`);
        return;
      }
      moveCard(pileIndex, to);
      return;
    }

    const higher = outrankingCard(card);
    if (higher) {
      discardCard(pileIndex, `Discarded the ${shortName(card)}: the ${shortName(higher)} is higher.`);
      return;
    }
    const empty = emptyPileIndex();
    if (empty !== -1 && pile.length > 1) {
      moveCard(pileIndex, empty);
      return;
    }
    setStatus(
      card.rank === 0
        ? "Aces are high: nothing outranks them."
        : `The ${shortName(card)} needs a higher ${SUITS[card.suit].name.slice(0, -1)} showing to go.`,
    );
  }

  /** Tap on an empty pile: pick it as where the next card tapped goes. */
  function tapEmptyPile(pileIndex) {
    if (state.gameOver || state.piles[pileIndex].length) return;
    if (targetPile === pileIndex) {
      targetPile = null;
      setStatus(DEFAULT_STATUS);
      return;
    }
    if (!state.piles.some((pile) => pile.length > 1)) {
      setStatus("No pile has a card to spare for the empty space.");
      return;
    }
    targetPile = pileIndex;
    setStatus("Tap a bottom card to move it into the empty space.");
  }

  function discardCard(pileIndex, message) {
    shell.saveHistory();
    state.discard.push(state.piles[pileIndex].pop());
    justDealtIds = [];
    finishMove(message);
  }

  function moveCard(fromIndex, toIndex) {
    shell.saveHistory();
    const card = state.piles[fromIndex].pop();
    state.piles[toIndex].push(card);
    justDealtIds = [];
    finishMove(`Moved the ${shortName(card)} into the empty space.`);
  }

  function dealRound() {
    if (state.gameOver) return;
    if (!state.stock.length) {
      setStatus("The deck is empty.");
      return;
    }
    // Empty piles get filled from the board first, whenever a pile has a card to spare.
    if (canFillEmptyPile()) {
      setStatus("Fill the empty pile with a bottom card before dealing.");
      return;
    }
    shell.saveHistory();
    targetPile = null;
    justDealtIds = [];
    for (let index = 0; index < PILE_COUNT && state.stock.length; index += 1) {
      const card = state.stock.pop();
      state.piles[index].push(card);
      justDealtIds.push(card.id);
    }
    finishMove();
  }

  function finishMove(message = null) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  function evaluateGame() {
    if (state.gameOver) return;
    // Nothing outranks an Ace, so 48 discards means the deck is used up too.
    if (score() === WIN_SCORE) {
      shell.win();
      return;
    }
    if (state.stock.length || hasLegalMove()) return;
    shell.reachDeadEnd();
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "Only the four Aces are left.";
    if (state.gameOver) return "No more cards can go.";
    if (state.piles.every((pile) => !pile.length)) return "Tap the deck to deal four cards.";
    if (state.stock.length && canFillEmptyPile()) {
      return "Fill the empty pile with a bottom card before dealing.";
    }
    return DEFAULT_STATUS;
  }

  function renderDeck() {
    elements.stock.className = "card-slot";
    elements.stock.innerHTML = "";
    elements.stock.disabled = Boolean(state.gameOver) || !state.stock.length;
    if (state.stock.length > 0) {
      elements.stock.classList.add("card-back");
      elements.stock.innerHTML = `<span class="stock-count">${state.stock.length}</span>`;
      const deals = Math.ceil(state.stock.length / PILE_COUNT);
      elements.stock.setAttribute(
        "aria-label",
        `Deal four cards, ${deals} deal${deals === 1 ? "" : "s"} left`,
      );
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }
  }

  /**
   * How far down each card in a pile sits below the one it covers. Long piles squeeze
   * up so the whole board fits on screen, but always keep each card's corner readable.
   */
  function pileStep(length) {
    const cardHeight = elements.stock.offsetHeight || 100;
    const cardWidth = elements.stock.offsetWidth || 70;
    const roomy = Math.max(cardHeight * 0.27, cardWidth * 0.42);
    if (length < 2) return roomy;
    const lowerDeck = elements.board.dataset.deckPosition.startsWith("lower");
    const top = elements.piles.getBoundingClientRect().top + window.scrollY;
    // A theme's bar along the bottom of the screen (lib/theme-base.css).
    const bar = parseFloat(getComputedStyle(elements.board).getPropertyValue("--bar-height")) || 0;
    // Status line and margins under the piles, and the deck too when it sits below.
    const below = bar + 70 + (lowerDeck ? cardHeight + 40 : 0);
    const room = window.innerHeight - top - below - cardHeight;
    const fit = room / (length - 1);
    const readable = Math.max(18, cardWidth * 0.36);
    return Math.max(readable, Math.min(roomy, fit));
  }

  function renderPiles() {
    elements.piles.innerHTML = "";
    state.piles.forEach((pile, pileIndex) => {
      const column = document.createElement("div");
      column.className = "pile";
      column.setAttribute("role", "group");
      column.setAttribute("aria-label", `Pile ${pileIndex + 1}`);

      if (!pile.length) {
        const slot = document.createElement("button");
        slot.type = "button";
        slot.className = `card-slot pile-empty${targetPile === pileIndex ? " is-target" : ""}`;
        slot.dataset.empty = String(pileIndex);
        slot.disabled = Boolean(state.gameOver);
        slot.setAttribute("aria-label", `Empty pile ${pileIndex + 1}`);
        slot.setAttribute("aria-pressed", String(targetPile === pileIndex));
        column.append(slot);
        elements.piles.append(column);
        return;
      }

      const step = pileStep(pile.length);
      column.style.setProperty("--pile-step", `${step}px`);
      column.style.setProperty("--pile-length", String(pile.length));
      pile.forEach((card, cardIndex) => {
        const isBottom = cardIndex === pile.length - 1;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "card-slot pile-card";
        button.style.setProperty("--pile-index", String(cardIndex));
        button.dataset.pile = String(pileIndex);
        button.dataset.index = String(cardIndex);
        button.disabled = Boolean(state.gameOver);
        const classes = [
          isBottom ? "" : "is-covered",
          justDealtIds.includes(card.id) ? "is-new" : "",
        ].join(" ");
        button.innerHTML = cardMarkup(card, classes);
        button.setAttribute(
          "aria-label",
          `${card.label}${isBottom ? ", bottom card" : ", covered"}, pile ${pileIndex + 1}`,
        );
        if (!isBottom) button.tabIndex = -1;
        column.append(button);
      });
      elements.piles.append(column);
    });
  }

  function render() {
    clearHintOutlines();
    if (targetPile !== null && state.piles[targetPile]?.length) targetPile = null;
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderDeck();
    renderPiles();
    // The deal-in plays once, on the render right after the deal.
    justDealtIds = [];
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const cardButton = (pileIndex) =>
      elements.piles.querySelector(
        `[data-pile="${pileIndex}"][data-index="${state.piles[pileIndex].length - 1}"]`,
      );
    for (let index = 0; index < PILE_COUNT; index += 1) {
      const card = bottomCard(index);
      const higher = card && outrankingCard(card);
      if (!higher) continue;
      const higherPile = state.piles.findIndex((pile) => pile[pile.length - 1]?.id === higher.id);
      return {
        message: `discard the ${shortName(card)}, since the ${shortName(higher)} is higher.`,
        from: () => [cardButton(index)],
        to: () => [cardButton(higherPile)],
      };
    }
    if (canFillEmptyPile()) {
      const from = state.piles.findIndex((pile) => pile.length > 1);
      const to = emptyPileIndex();
      return {
        message: `move the ${shortName(bottomCard(from))} into the empty pile.`,
        from: () => [cardButton(from)],
        to: () => [elements.piles.querySelector(`[data-empty="${to}"]`)],
      };
    }
    if (state.stock.length) return { message: "deal four more cards.", from: () => [elements.stock] };
    return null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  /** Press on a bottom card: it may turn into a drag toward an empty pile. */
  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const button = event.target.closest("[data-pile]");
    if (!button) return;
    const pileIndex = Number(button.dataset.pile);
    if (Number(button.dataset.index) !== state.piles[pileIndex].length - 1) return;
    const card = button.querySelector(".playing-card");
    const rect = card.getBoundingClientRect();
    dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      pileIndex,
      card,
      ghost: null,
      over: null,
    };
    // Capture on the card itself: capturing on #piles would retarget the tap's click there.
    button.setPointerCapture(event.pointerId);
  }

  /** The empty pile under the pointer, if any (the ghost is see-through to hit tests). */
  function emptyPileAt(x, y) {
    return document.elementFromPoint(x, y)?.closest("[data-empty]") ?? null;
  }

  function moveDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - dragSession.startX, event.clientY - dragSession.startY);
    if (!dragSession.ghost && distance < 7) return;

    event.preventDefault();
    if (!dragSession.ghost) {
      const ghost = dragSession.card.cloneNode(true);
      ghost.classList.add("drag-ghost");
      ghost.classList.remove("is-new");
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

    const over = emptyPileAt(event.clientX, event.clientY);
    if (over !== dragSession.over) {
      dragSession.over?.classList.remove("is-drop");
      over?.classList.add("is-drop");
      dragSession.over = over;
    }
  }

  function cleanUpDrag() {
    if (!dragSession) return;
    dragSession.ghost?.remove();
    dragSession.over?.classList.remove("is-drop");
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

    const from = dragSession.pileIndex;
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();

    const target = emptyPileAt(event.clientX, event.clientY);
    if (!target) {
      render();
      return;
    }
    const pile = state.piles[from];
    if (pile.length === 1) {
      setStatus(`The ${shortName(pile[0])} is already on its own.`);
      return;
    }
    targetPile = null;
    moveCard(from, Number(target.dataset.empty));
  }

  function cancelDrag(event) {
    if (dragSession?.pointerId === event.pointerId) cleanUpDrag();
  }

  elements.stock.addEventListener("click", dealRound);
  elements.piles.addEventListener("click", (event) => {
    if (Date.now() < suppressCardClickUntil) {
      event.stopPropagation();
      return;
    }
    const empty = event.target.closest("[data-empty]");
    if (empty) {
      tapEmptyPile(Number(empty.dataset.empty));
      return;
    }
    const cell = event.target.closest("[data-pile]");
    if (cell) tapCard(Number(cell.dataset.pile), Number(cell.dataset.index));
  });
  elements.piles.addEventListener("pointerdown", startDrag);
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
  // Rotating or resizing changes how tightly long piles need to squeeze.
  let resizeFrame = 0;
  window.addEventListener("resize", () => {
    window.cancelAnimationFrame(resizeFrame);
    resizeFrame = window.requestAnimationFrame(() => {
      if (state) renderPiles();
    });
  });
})();
