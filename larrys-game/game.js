import { SUITS, RANKS, createDeck, shuffle, cardMarkup, rankName } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DEFAULT_STATUS = "Tap a card to play it, or drag it where it should go.";
  const PILE_COUNT = 4;
  const PILE_DEPTH = 3;
  const DRAW_COUNT = 3;

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    waste: document.querySelector("#waste"),
    piles: document.querySelector("#piles"),
    columns: document.querySelector("#columns"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = DEFAULT_STATUS;
  let dragSession = null;
  let suppressCardClickUntil = 0;

  const shell = createGameShell({
    slug: "larrys-game",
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
    lossMessage: () => `You finished with ${score()} of 52 cards in the columns.`,
    lossTitle: "No moves remain",
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      saved?.state?.stock &&
      saved?.state?.piles &&
      saved?.state?.columns &&
      saved?.originalDeal
    );
  }

  function restoreSavedGame() {
    return shell.restoreSavedGame(isValidSave, (deal) => {
      ({ state, originalDeal, history } = deal);
      transientStatus = DEFAULT_STATUS;
      render();
    });
  }

  function dealGame() {
    const deck = shuffle(createDeck());
    const piles = Array.from({ length: PILE_COUNT }, () => deck.splice(-PILE_DEPTH));
    const seed = deck.pop();

    return {
      stock: deck,
      waste: [],
      // How many of the latest draw are still fanned out on the waste.
      wasteShown: 0,
      piles,
      // In the order they were started; the seed's suit is always first.
      columns: [{ suit: seed.suit, cards: [seed] }],
      baseRank: seed.rank,
      gameOver: null,
    };
  }

  function startNewGame() {
    state = dealGame();
    originalDeal = clone(state);
    history = [];
    transientStatus = DEFAULT_STATUS;
    shell.beginDeal();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    transientStatus = DEFAULT_STATUS;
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
    transientStatus = DEFAULT_STATUS;
    shell.reopenDeal();
    render();
  }

  /** Columns line up by rank, starting from the key rank at the top. */
  function rowForRank(rank) {
    return (rank - state.baseRank + RANKS.length) % RANKS.length;
  }

  function rankForRow(row) {
    return (state.baseRank + row) % RANKS.length;
  }

  function columnHasRank(column, rank) {
    return column.cards.some((card) => card.rank === rank);
  }

  /** Index of the column `card` may join (possibly a new one), or -1. */
  function columnTarget(card) {
    const index = state.columns.findIndex((column) => column.suit === card.suit);
    if (index === -1) return card.rank === state.baseRank ? state.columns.length : -1;
    if (index === 0) return 0;
    return columnHasRank(state.columns[index - 1], card.rank) ? index : -1;
  }

  function columnBlockedReason(card) {
    const suit = SUITS[card.suit].name;
    const index = state.columns.findIndex((column) => column.suit === card.suit);
    if (index === -1) {
      return `Start a ${suit} column with the ${rankName(state.baseRank)} of ${suit} first.`;
    }
    const previousSuit = SUITS[state.columns[index - 1].suit].name;
    return `The ${card.label} needs the ${rankName(card.rank)} of ${previousSuit} in the column before it.`;
  }

  function score() {
    return state.columns.reduce((total, column) => total + column.cards.length, 0);
  }

  function topCard(source) {
    if (source.type === "waste") return state.waste[state.waste.length - 1];
    if (source.type === "pile") {
      const pile = state.piles[source.index];
      return pile[pile.length - 1];
    }
    return null;
  }

  function removeTopCard(source) {
    if (source.type === "waste") {
      state.wasteShown = Math.max(1, state.wasteShown - 1);
      return state.waste.pop();
    }
    return state.piles[source.index].pop();
  }

  function renderDeck() {
    elements.stock.className = "card-slot";
    elements.stock.innerHTML = "";
    elements.stock.disabled = Boolean(state.gameOver);

    if (state.stock.length > 0) {
      elements.stock.classList.add("card-back");
      elements.stock.innerHTML = `<span class="stock-count">${state.stock.length}</span>`;
      elements.stock.setAttribute(
        "aria-label",
        `Turn ${DRAW_COUNT} cards, ${state.stock.length} cards remain`,
      );
    } else if (state.waste.length > 0) {
      elements.stock.classList.add("recycle");
      elements.stock.setAttribute("aria-label", "Turn the deck over");
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }

    const fanned = Math.min(Math.max(state.wasteShown, 1), state.waste.length);
    const visible = state.waste.slice(state.waste.length - fanned);
    elements.waste.innerHTML = "";
    elements.waste.disabled = Boolean(state.gameOver);
    visible.forEach((card, index) => {
      const isTop = index === visible.length - 1;
      elements.waste.insertAdjacentHTML("beforeend", cardMarkup(card, isTop ? "is-top" : ""));
      elements.waste.lastElementChild.style.setProperty("--fan", String(index));
    });
    if (state.waste.length > 1) {
      elements.waste.insertAdjacentHTML(
        "beforeend",
        `<span class="pile-count">${state.waste.length}</span>`,
      );
    }
    elements.waste.setAttribute(
      "aria-label",
      visible.length ? `Revealed card: ${visible[visible.length - 1].label}` : "No revealed cards",
    );
  }

  function renderPiles() {
    elements.piles.innerHTML = "";
    state.piles.forEach((pile, index) => {
      const button = document.createElement("button");
      const card = pile[pile.length - 1];
      button.type = "button";
      button.className = "card-slot";
      button.dataset.pile = String(index);
      button.disabled = Boolean(state.gameOver);
      if (card) {
        button.innerHTML = cardMarkup(card);
        if (pile.length > 1) {
          button.insertAdjacentHTML("beforeend", `<span class="pile-count">${pile.length}</span>`);
        }
        button.setAttribute(
          "aria-label",
          `Pile ${index + 1}: ${card.label}, ${pile.length} card${pile.length === 1 ? "" : "s"}`,
        );
      } else {
        button.setAttribute("aria-label", `Empty pile ${index + 1}`);
      }
      elements.piles.append(button);
    });
  }

  function renderColumns() {
    elements.columns.innerHTML = "";

    const gutter = document.createElement("div");
    gutter.className = "rank-gutter";
    gutter.setAttribute("aria-hidden", "true");
    RANKS.forEach((_, row) => {
      const label = document.createElement("span");
      label.textContent = RANKS[rankForRow(row)];
      label.style.setProperty("--row", String(row));
      gutter.append(label);
    });
    elements.columns.append(gutter);

    for (let index = 0; index < SUITS.length; index += 1) {
      const column = state.columns[index];
      const element = document.createElement("div");
      element.className = "suit-column";
      element.dataset.column = String(index);
      element.setAttribute("role", "group");

      if (!column) {
        element.classList.add("is-empty");
        element.innerHTML = `<span class="column-start-rank" aria-hidden="true">${RANKS[state.baseRank]}</span>`;
        element.setAttribute(
          "aria-label",
          `Column ${index + 1}, not started; starts with any ${rankName(state.baseRank)}`,
        );
      } else {
        column.cards.forEach((card, cardIndex) => {
          const row = rowForRank(card.rank);
          const next = column.cards[cardIndex + 1];
          const covered = next && rowForRank(next.rank) === row + 1;
          element.insertAdjacentHTML("beforeend", cardMarkup(card, covered ? "is-covered" : ""));
          element.lastElementChild.style.setProperty("--row", String(row));
        });
        element.setAttribute(
          "aria-label",
          `${SUITS[column.suit].name} column, ${column.cards.length} of 13: ${column.cards
            .map((card) => RANKS[card.rank])
            .join(", ")}`,
        );
      }
      elements.columns.append(element);
    }
  }

  function render() {
    clearHintOutlines();
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = state.gameOver
      ? state.gameOver === "win"
        ? "You won the deal."
        : "No legal moves remain."
      : transientStatus;
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderDeck();
    renderPiles();
    renderColumns();
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const pileButton = (index) => elements.piles.querySelector(`[data-pile="${index}"]`);
    const columnElement = (index) =>
      elements.columns.querySelector(`.suit-column[data-column="${index}"]`);
    for (let index = 0; index < state.piles.length; index += 1) {
      const card = topCard({ type: "pile", index });
      const target = card ? columnTarget(card) : -1;
      if (target === -1) continue;
      return {
        message: `play the ${card.label} to its column.`,
        from: () => [pileButton(index)],
        to: () => [columnElement(target)],
      };
    }
    const wasteCard = topCard({ type: "waste" });
    if (wasteCard && columnTarget(wasteCard) !== -1) {
      const target = columnTarget(wasteCard);
      return {
        message: `play the ${wasteCard.label} to its column.`,
        from: () => [elements.waste.querySelector(".is-top")],
        to: () => [columnElement(target)],
      };
    }
    const empty = state.piles.findIndex((pile) => pile.length === 0);
    const from = state.piles.findIndex((pile) => pile.length > 1);
    if (empty !== -1 && from !== -1) {
      return {
        message: `move the ${topCard({ type: "pile", index: from }).label} into the empty pile.`,
        from: () => [pileButton(from)],
        to: () => [pileButton(empty)],
      };
    }
    if (deckHasPlayableCard()) {
      return {
        message: state.stock.length ? "turn cards from the deck." : "turn the deck over.",
        from: () => [elements.stock],
      };
    }
    return null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  function finishMove(message = DEFAULT_STATUS) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  function playToColumn(source) {
    if (state.gameOver) return false;
    const card = topCard(source);
    if (!card) return false;
    const target = columnTarget(card);
    if (target === -1) {
      setStatus(columnBlockedReason(card));
      return false;
    }

    shell.saveHistory();
    removeTopCard(source);
    if (target === state.columns.length) {
      state.columns.push({ suit: card.suit, cards: [] });
    }
    const column = state.columns[target];
    column.cards.push(card);
    column.cards.sort((a, b) => rowForRank(a.rank) - rowForRank(b.rank));
    finishMove();
    return true;
  }

  function moveToEmptyPile(fromIndex, toIndex) {
    if (state.gameOver) return false;
    if (fromIndex === toIndex || !state.piles[fromIndex].length) return false;
    if (state.piles[toIndex].length) {
      setStatus("A pile card can only move into an empty pile.");
      return false;
    }
    shell.saveHistory();
    state.piles[toIndex].push(state.piles[fromIndex].pop());
    finishMove();
    return true;
  }

  function drawStock() {
    if (state.gameOver) return;
    if (state.stock.length === 0) {
      if (state.waste.length === 0) {
        setStatus("The deck is empty.");
        return;
      }
      shell.saveHistory();
      state.stock = state.waste.reverse();
      state.waste = [];
      state.wasteShown = 0;
      finishMove("Deck turned over.");
      return;
    }

    shell.saveHistory();
    const count = Math.min(DRAW_COUNT, state.stock.length);
    for (let drawn = 0; drawn < count; drawn += 1) {
      state.waste.push(state.stock.pop());
    }
    state.wasteShown = count;
    finishMove();
  }

  function tapPile(index) {
    if (state.gameOver) return;
    const pile = state.piles[index];
    const card = pile[pile.length - 1];
    if (!card) return;
    if (columnTarget(card) !== -1) {
      playToColumn({ type: "pile", index });
      return;
    }
    const emptyIndex = state.piles.findIndex((other) => other.length === 0);
    // Moving a lone card only relocates the hole, so tap skips it (drag still can).
    if (emptyIndex !== -1 && pile.length > 1) {
      moveToEmptyPile(index, emptyIndex);
      return;
    }
    setStatus(columnBlockedReason(card));
  }

  /** Could any waste card come up on top by drawing (and turning the deck) with no plays? */
  function deckHasPlayableCard() {
    const playable = (card) => Boolean(card) && columnTarget(card) !== -1;
    let stock = [...state.stock];
    let waste = [...state.waste];
    if (playable(waste[waste.length - 1])) return true;

    // Finish this pass, then one full pass after turning over; later passes repeat it.
    let turnedOver = false;
    for (;;) {
      if (!stock.length) {
        if (turnedOver || !waste.length) return false;
        stock = waste.reverse();
        waste = [];
        turnedOver = true;
      }
      for (let drawn = 0; drawn < DRAW_COUNT && stock.length; drawn += 1) {
        waste.push(stock.pop());
      }
      if (playable(waste[waste.length - 1])) return true;
    }
  }

  function hasLegalMove() {
    const hasEmptyPile = state.piles.some((pile) => pile.length === 0);
    for (const pile of state.piles) {
      if (!pile.length) continue;
      if (columnTarget(pile[pile.length - 1]) !== -1) return true;
      // Moving a pile card into an empty pile only helps if it uncovers another card.
      if (hasEmptyPile && pile.length > 1) return true;
    }
    return deckHasPlayableCard();
  }

  function evaluateGame() {
    if (state.gameOver) return;
    if (score() === SUITS.length * RANKS.length) {
      shell.win();
      return;
    }
    if (!hasLegalMove()) {
      shell.reachDeadEnd();
    }
  }

  function sourceFromElement(element) {
    const pile = element.closest("[data-pile]");
    if (pile) {
      const index = Number(pile.dataset.pile);
      return state.piles[index].length ? { type: "pile", index } : null;
    }
    if (element.closest("#waste") && state.waste.length) return { type: "waste" };
    return null;
  }

  function sourceCardElement(source) {
    if (source.type === "waste") return elements.waste.querySelector(".playing-card.is-top");
    return elements.piles.querySelector(`[data-pile="${source.index}"] > .playing-card`);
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
    // Capture on the slot itself: capturing on #piles would retarget the tap's click there.
    (event.target.closest("[data-pile]") || elements.waste).setPointerCapture(event.pointerId);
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
      ghost.style.width = `${dragSession.card.offsetWidth}px`;
      ghost.style.height = `${dragSession.card.offsetHeight}px`;
      // Inside main so it inherits the board's card sizing (lower decks shrink cards).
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
    const pile = hit?.closest("[data-pile]");
    if (pile) {
      const index = Number(pile.dataset.pile);
      if (source.type === "pile" && source.index === index) {
        render();
      } else if (source.type !== "pile") {
        setStatus("Revealed cards can only be played to the columns.");
      } else {
        moveToEmptyPile(source.index, index);
      }
      return;
    }
    if (hit?.closest("#columns")) {
      playToColumn(source);
      return;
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
    if (isSuppressedClick(event) || !state.waste.length) return;
    playToColumn({ type: "waste" });
  });
  elements.piles.addEventListener("click", (event) => {
    if (isSuppressedClick(event)) return;
    const pile = event.target.closest("[data-pile]");
    if (pile) tapPile(Number(pile.dataset.pile));
  });
  [elements.waste, elements.piles].forEach((element) =>
    element.addEventListener("pointerdown", startDrag),
  );
  elements.waste.addEventListener("contextmenu", (event) => event.preventDefault());
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
})();
