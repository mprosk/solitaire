import { SUITS, RANKS, createDeck, shuffle, cardMarkup, rankName } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DEFAULT_STATUS = "Drag a card to where it should go.";
  const FILL_STATUS = "Fill the empty spot in the cross before turning another card.";
  const CARD_COUNT = 52;
  /** Cross stacks in DOM order; the stylesheet places them by nth-child. */
  const CROSS_NAMES = ["Top", "Left", "Center", "Right", "Bottom"];
  /**
   * End-of-game search budgets (positions visited). In simulations every deal with a
   * scoring move left found it within ~15k positions; only stuck deals need more, so
   * hitting the worker's cap means the deal is over. The inline fallback (no workers)
   * keeps the main thread snappy with a small cap and assumes a move when it runs out.
   */
  const WORKER_SEARCH_LIMIT = 400000;
  const INLINE_SEARCH_LIMIT = 20000;
  const HINT_STATUS = "There’s still a way to score: try moving cards between stacks, or taking a card back down.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    waste: document.querySelector("#waste"),
    foundations: document.querySelector("#foundations"),
    cross: document.querySelector("#cross"),
    status: document.querySelector("#status"),
    wastePreview: document.querySelector("#waste-preview"),
    wasteCards: document.querySelector("#waste-cards"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  let dragSession = null;
  let suppressCardClickUntil = 0;
  let stackLongPress = null;
  let wasteClickTimer = null;
  /** Bumped whenever the position changes, so a stale search answer is ignored. */
  let searchId = 0;
  /** @type {Worker | null} */
  let searchWorker = null;
  let searchWorkerBusy = false;
  let searchWorkerFailed = false;
  /** Set when the deck is out, nothing obvious is left, but a scoring sequence exists. */
  let hint = null;
  let hintTimer = null;
  let wastePreviewOpenedAt = 0;

  const shell = createGameShell({
    slug: "aunt-ellas-cross",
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
    lossMessage: () => `You finished with ${score()} of ${CARD_COUNT} cards in the up piles.`,
    lossTitle: "No moves remain",
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      saved?.state?.stock &&
      saved.state.cross?.length === CROSS_NAMES.length &&
      saved.state.foundations?.length === SUITS.length &&
      saved?.originalDeal
    );
  }

  function restoreSavedGame() {
    return shell.restoreSavedGame(isValidSave, (deal) => {
      ({ state, originalDeal, history } = deal);
      transientStatus = null;
      evaluateGame();
      render();
    });
  }

  function dealGame() {
    const deck = shuffle(createDeck());
    const cross = CROSS_NAMES.map(() => [deck.pop()]);
    const seed = deck.pop();
    const foundations = SUITS.map(() => []);
    foundations[seed.suit].push(seed);

    return {
      stock: deck,
      waste: [],
      cross,
      foundations,
      baseRank: seed.rank,
      gameOver: null,
    };
  }

  function startNewGame() {
    cancelSearch();
    state = dealGame();
    originalDeal = clone(state);
    history = [];
    transientStatus = null;
    shell.beginDeal();
    render();
  }

  function restartGame() {
    cancelSearch();
    state = clone(originalDeal);
    history = [];
    transientStatus = null;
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
    shell.reopenDeal();
    evaluateGame();
    render();
  }

  function topOf(pile) {
    return pile[pile.length - 1];
  }

  function rankBelow(rank) {
    return (rank + 12) % RANKS.length;
  }

  function rankAbove(rank) {
    return (rank + 1) % RANKS.length;
  }

  /** One rank lower (2–A–K wraps), any suit. */
  function canJoinCross(card, destinationCard) {
    return rankBelow(destinationCard.rank) === card.rank;
  }

  function canJoinFoundationPile(card, pile) {
    if (pile.length === 0) return card.rank === state.baseRank;
    return rankAbove(topOf(pile).rank) === card.rank;
  }

  function canJoinFoundation(card, foundationIndex) {
    return card.suit === foundationIndex && canJoinFoundationPile(card, state.foundations[foundationIndex]);
  }

  function score() {
    return state.foundations.reduce((total, pile) => total + pile.length, 0);
  }

  function emptyCrossIndex() {
    return state.cross.findIndex((pile) => pile.length === 0);
  }

  /** @param {{type: "waste" | "cross" | "foundation", index?: number}} source */
  function sourcePile(source) {
    if (source.type === "waste") return state.waste;
    if (source.type === "cross") return state.cross[source.index];
    return state.foundations[source.index];
  }

  /** @param {{type: "cross" | "foundation", index: number}} destination */
  function destinationPile(destination) {
    return destination.type === "cross"
      ? state.cross[destination.index]
      : state.foundations[destination.index];
  }

  /** Why `source`'s top card can't go to `destination`, or null when it can. */
  function moveRefusal(source, destination) {
    const card = topOf(sourcePile(source));
    if (!card) return "There is no card there to move.";
    if (destination.type === "foundation") {
      if (source.type === "foundation") return "That card is already up.";
      return canJoinFoundation(card, destination.index)
        ? null
        : "That card is not the next rank in this suit.";
    }
    if (source.type === "cross" && source.index === destination.index) {
      return "That card is already there.";
    }
    const pile = state.cross[destination.index];
    if (!pile.length) {
      return source.type === "foundation"
        ? "Fill an empty spot from the revealed pile or another stack."
        : null;
    }
    return canJoinCross(card, topOf(pile))
      ? null
      : "That card is not one rank below the stack’s top card.";
  }

  function moveCard(source, destination) {
    if (state.gameOver) return false;
    const refusal = moveRefusal(source, destination);
    if (refusal) {
      setStatus(refusal);
      return false;
    }
    shell.saveHistory();
    destinationPile(destination).push(sourcePile(source).pop());
    finishMove();
    return true;
  }

  /**
   * Double-click: send `source`'s top card to its up pile, else onto a cross stack it
   * joins, else into an empty spot (never a stack's last card, which only moves the hole).
   */
  function autoMove(source) {
    const card = topOf(sourcePile(source));
    if (!card || state.gameOver) return false;
    const crossIndexes = state.cross.map((_, index) => index);
    const lastCard = source.type === "cross" && state.cross[source.index].length === 1;
    const destinations = [
      { type: "foundation", index: card.suit },
      ...crossIndexes
        .filter((index) => state.cross[index].length)
        .map((index) => ({ type: "cross", index })),
      ...crossIndexes
        .filter((index) => !state.cross[index].length && !lastCard)
        .map((index) => ({ type: "cross", index })),
    ];
    const destination = destinations.find((option) => !moveRefusal(source, option));
    if (!destination) {
      setStatus("That card has no automatic destination.");
      return false;
    }
    return moveCard(source, destination);
  }

  function finishMove() {
    transientStatus = null;
    evaluateGame();
    render();
  }

  function drawStock() {
    if (state.gameOver) return;
    if (state.stock.length === 0) {
      setStatus("The deck is empty. There is no second pass.");
      return;
    }
    const emptyIndex = emptyCrossIndex();
    if (emptyIndex !== -1) {
      if (state.waste.length > 0) {
        setStatus(FILL_STATUS);
        return;
      }

      shell.saveHistory();
      state.cross[emptyIndex].push(state.stock.pop());
      transientStatus = "The top deck card filled the empty spot.";
      evaluateGame();
      render();
      return;
    }

    shell.saveHistory();
    state.waste.push(state.stock.pop());
    finishMove();
  }

  /**
   * A move anyone would see: a card that can go up, or a place for the revealed card.
   * While one exists (or the deck still has cards) there's no need to search.
   */
  function hasObviousMove() {
    if (state.stock.length) return true;
    if (state.cross.some((pile) => pile.length && canJoinFoundation(topOf(pile), topOf(pile).suit))) {
      return true;
    }
    const wasteCard = topOf(state.waste);
    if (!wasteCard) return false;
    if (canJoinFoundation(wasteCard, wasteCard.suit)) return true;
    return state.cross.some((pile) => !pile.length || canJoinCross(wasteCard, topOf(pile)));
  }

  /** Drop any search in flight; a busy worker is terminated so it stops using CPU. */
  function cancelSearch() {
    searchId += 1;
    hint = null;
    if (searchWorker && searchWorkerBusy) {
      searchWorker.terminate();
      searchWorker = null;
      searchWorkerBusy = false;
    }
  }

  /** Run the deep end-of-game search off the main thread; answer lands in finishSearch. */
  function requestSearch() {
    const id = ++searchId;
    const run = async () => {
      const { encodePosition, findScoringMove } = await import("./move-search.js");
      const position = encodePosition(state);
      if (!searchWorkerFailed && typeof Worker === "function") {
        try {
          if (!searchWorker) {
            searchWorker = new Worker(new URL("./move-search-worker.js", import.meta.url), {
              type: "module",
            });
            searchWorker.addEventListener("message", (event) => {
              searchWorkerBusy = false;
              // Hitting the worker's cap only happens on stuck deals: treat it as over.
              finishSearch(event.data.id, {
                found: event.data.found && !event.data.capped,
                move: event.data.move,
              });
            });
            searchWorker.addEventListener("error", () => {
              // Module workers unsupported or the file failed to load: search inline.
              searchWorkerFailed = true;
              searchWorkerBusy = false;
              searchWorker = null;
              if (id === searchId) requestSearch();
            });
          }
          searchWorkerBusy = true;
          searchWorker.postMessage({ id, position, limit: WORKER_SEARCH_LIMIT });
          return;
        } catch {
          searchWorkerFailed = true;
        }
      }
      // Inline fallback: small budget, and running out means "assume a move remains".
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      if (id !== searchId) return;
      const result = findScoringMove(position, INLINE_SEARCH_LIMIT);
      finishSearch(id, result.capped ? { found: true, move: null } : result);
    };
    void run().catch(() => {});
  }

  /** @param {number} id @param {{ found: boolean, move: object | null }} result */
  function finishSearch(id, result) {
    if (id !== searchId || !state || state.gameOver) return;
    // A menu Hint shown while the search ran is out of date now (its outline goes on
    // the next render), so don't leave its text behind.
    if (transientStatus?.startsWith("Hint:")) transientStatus = null;
    if (!result.found) {
      if (shell.reachDeadEnd()) render();
      return;
    }
    hint = result.move ? { move: result.move } : null;
    render();
  }

  function evaluateGame() {
    cancelSearch();
    if (state.gameOver) return;
    if (score() === CARD_COUNT) {
      shell.win();
      return;
    }
    // Only search when nothing obvious is left; most turns stop here.
    if (!hasObviousMove()) requestSearch();
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "You won the deal.";
    if (state.gameOver) return "No scoring moves remain.";
    if (hint) return HINT_STATUS;
    if (state.stock.length && state.waste.length && emptyCrossIndex() !== -1) return FILL_STATUS;
    return DEFAULT_STATUS;
  }

  function setButtonCard(button, card, count = 0) {
    button.innerHTML = card ? cardMarkup(card) : "";
    button.setAttribute("aria-label", card ? card.label : "Empty");
    button.disabled = Boolean(state.gameOver);
    if (count > 1) {
      button.insertAdjacentHTML("beforeend", `<span class="pile-count">${count}</span>`);
    }
  }

  function renderStock() {
    elements.stock.className = "card-slot";
    elements.stock.innerHTML = "";
    elements.stock.disabled = Boolean(state.gameOver);

    if (state.stock.length > 0) {
      elements.stock.classList.add("card-back");
      elements.stock.innerHTML = `<span class="stock-count">${state.stock.length}</span>`;
      elements.stock.setAttribute("aria-label", `Draw from deck, ${state.stock.length} cards remain`);
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }

    setButtonCard(elements.waste, topOf(state.waste), state.waste.length);
  }

  function renderFoundations() {
    elements.foundations.innerHTML = "";
    state.foundations.forEach((pile, index) => {
      const button = document.createElement("button");
      const card = topOf(pile);
      button.type = "button";
      button.className = "card-slot";
      button.dataset.foundation = String(index);
      button.dataset.suit = SUITS[index].symbol;
      setButtonCard(button, card, pile.length);
      if (!card) {
        button.classList.add("empty-foundation");
        button.insertAdjacentHTML(
          "beforeend",
          `<span class="foundation-start-rank" aria-hidden="true">${RANKS[state.baseRank]}</span>`,
        );
        button.setAttribute(
          "aria-label",
          `Empty ${SUITS[index].name} up pile; starts with ${rankName(state.baseRank)}`,
        );
      }
      elements.foundations.append(button);
    });
  }

  function renderCross() {
    elements.cross.innerHTML = "";
    state.cross.forEach((pile, index) => {
      const button = document.createElement("button");
      const card = topOf(pile);
      button.type = "button";
      button.className = `card-slot cross-pile${card ? "" : " is-empty"}`;
      button.dataset.cross = String(index);
      setButtonCard(button, card, pile.length);
      button.setAttribute(
        "aria-label",
        card
          ? `${CROSS_NAMES[index]} stack, ${pile.length} card${pile.length === 1 ? "" : "s"}, ${card.label} on top`
          : `${CROSS_NAMES[index]} spot, empty`,
      );
      elements.cross.append(button);
    });
  }

  function render() {
    clearHintHighlight();
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    if (!transientStatus && hint?.move && !state.gameOver) {
      const showMe = document.createElement("button");
      showMe.type = "button";
      showMe.className = "status-hint";
      showMe.textContent = "Show me";
      showMe.addEventListener("click", showHint);
      elements.status.append(" ", showMe);
    }
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderStock();
    renderFoundations();
    renderCross();
    shell.persistGame();
  }

  /** @param {{ type: string, index?: number }} spot */
  function spotElement(spot) {
    if (spot.type === "waste") return elements.waste;
    if (spot.type === "cross") return elements.cross.querySelector(`[data-cross="${spot.index}"]`);
    return elements.foundations.querySelector(`[data-foundation="${spot.index}"]`);
  }

  /** Outline the card to move and where it goes, for a few seconds. */
  function showHint() {
    if (!hint?.move) return;
    clearHintHighlight();
    spotElement(hint.move.from)?.classList.add("hint-from");
    spotElement(hint.move.to)?.classList.add("hint-to");
    hintTimer = window.setTimeout(clearHintHighlight, 2600);
  }

  function clearHintHighlight() {
    window.clearTimeout(hintTimer);
    hintTimer = null;
    clearHintOutlines();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const describe = (move) => {
      const card = topOf(sourcePile(move.from));
      const target = move.to.type === "cross" ? topOf(state.cross[move.to.index]) : null;
      let where = "up on its pile";
      if (move.to.type === "cross") where = target ? `onto the ${target.label}` : "into the empty spot";
      return {
        message: `move the ${card.label} ${where}.`,
        from: () => [spotElement(move.from)],
        to: () => [spotElement(move.to)],
      };
    };
    // Following hints shouldn't go in circles: pass over moves back to an earlier position.
    const seen = new Set(history.map((past) => JSON.stringify(past)));
    const pileIn = (position, spot) => {
      if (spot.type === "waste") return position.waste;
      return spot.type === "cross" ? position.cross[spot.index] : position.foundations[spot.index];
    };
    const goesBack = (move) => {
      const next = clone(state);
      pileIn(next, move.to).push(pileIn(next, move.from).pop());
      return seen.has(JSON.stringify(next));
    };
    // The end-of-game search found a move toward a score: show it, unless it only goes
    // back (its first step from one position can be undoing the last one).
    if (hint?.move && !goesBack(hint.move)) return describe(hint.move);

    const sources = [
      { type: "waste" },
      ...state.cross.map((_, index) => ({ type: "cross", index })),
    ].filter((source) => sourcePile(source).length);
    // Up piles first, then the cross (a stack's last card never moves into a hole).
    for (const source of sources) {
      const to = { type: "foundation", index: topOf(sourcePile(source)).suit };
      if (!moveRefusal(source, to) && !goesBack({ from: source, to })) {
        return describe({ from: source, to });
      }
    }
    const crossMoves = sources.flatMap((source) => {
      const lastCard = source.type === "cross" && sourcePile(source).length === 1;
      return state.cross
        .map((pile, index) => ({ pile, spot: { type: "cross", index } }))
        .filter(({ pile }) => pile.length || !lastCard)
        .filter(({ spot }) => !moveRefusal(source, spot))
        .map(({ spot }) => ({ from: source, to: spot }));
    });
    // A move off a stack helps when it uncovers a card that can go up, or empties a spot
    // for the deck to fill; any other move between stacks just shuffles them.
    const helps = (move) => {
      if (move.from.type === "waste") return true;
      const pile = sourcePile(move.from);
      const uncovered = pile[pile.length - 2];
      if (!uncovered) return state.stock.length > 0 || state.waste.length > 0;
      return canJoinFoundation(uncovered, uncovered.suit);
    };
    const fresh = crossMoves.filter((move) => !goesBack(move));
    // Any real move beats turning the deck, which is nearly always possible.
    const best = fresh.find(helps) ?? fresh[0];
    if (best) return describe(best);
    if (state.stock.length) return { message: "turn a card from the deck.", from: () => [elements.stock] };
    // Last resorts: an up-pile card back down onto the cross (the search's own way out
    // of a tight spot), then the search's move even if it goes back.
    const lowering = state.foundations
      .map((_, index) => ({ type: "foundation", index }))
      .filter((source) => sourcePile(source).length)
      .flatMap((source) =>
        state.cross
          .map((_, index) => ({ from: source, to: { type: "cross", index } }))
          .filter((move) => state.cross[move.to.index].length && !moveRefusal(move.from, move.to)),
      );
    const move =
      lowering.find((option) => !goesBack(option)) ?? hint?.move ?? crossMoves[0];
    return move ? describe(move) : null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  /** Fan out every card in a pile (the revealed pile or a cross stack) over the board. */
  function showStack(source) {
    const pile = sourcePile(source);
    if (!pile.length) return;
    const origin =
      source.type === "waste" ? elements.waste : elements.cross.children[source.index];
    const originRect = origin.getBoundingClientRect();
    const overlap = window.matchMedia("(max-width: 620px)").matches
      ? Math.max(originRect.width * 0.62, 25)
      : Math.max(originRect.width * 0.4, 21);
    // Cap entry travel so late-game piles don't animate thousands of px.
    const maxEntry = Math.min(overlap * 6, 120);
    // Lift the fan when it would run off the bottom (the cross's lower stack).
    const fanHeight = (pile.length - 1) * overlap + originRect.height;
    const top = Math.max(12, Math.min(originRect.top, window.innerHeight - 12 - fanHeight));

    // Cross cards are larger than the top row's; carry the origin's sizes along.
    const sizes = getComputedStyle(origin);
    ["--card-width", "--card-height", "--corner-font-size"].forEach((name) => {
      elements.wastePreview.style.setProperty(name, sizes.getPropertyValue(name));
    });
    elements.wastePreview.setAttribute(
      "aria-label",
      source.type === "waste"
        ? "Revealed cards, top card fully exposed"
        : `${CROSS_NAMES[source.index]} stack, top card fully exposed`,
    );
    elements.wastePreview.style.setProperty("--waste-left", `${originRect.left}px`);
    elements.wastePreview.style.setProperty("--waste-top", `${top}px`);
    elements.wasteCards.replaceChildren();
    elements.wastePreview.hidden = false;
    wastePreviewOpenedAt = Date.now();

    // Paint the solid overlay first, then mount cards on the next frame.
    requestAnimationFrame(() => {
      if (elements.wastePreview.hidden) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const fragment = document.createDocumentFragment();
      pile.forEach((card, index) => {
        const wrap = document.createElement("div");
        wrap.className = "waste-card-wrap";
        wrap.setAttribute("role", "listitem");
        wrap.setAttribute("aria-label", card.label);
        if (!reduceMotion) {
          wrap.style.setProperty("--waste-delay", `${Math.min(index * 8, 96)}ms`);
          wrap.style.setProperty("--waste-duration", `160ms`);
          wrap.style.setProperty(
            "--waste-entry-offset",
            `-${Math.min(index * overlap * 0.35, maxEntry)}px`,
          );
        }
        wrap.innerHTML = cardMarkup(card, "waste-history-card");
        fragment.append(wrap);
      });
      elements.wasteCards.replaceChildren(fragment);
      elements.wastePreview.focus({ preventScroll: true });
    });
  }

  function closeStack() {
    elements.wastePreview.hidden = true;
  }

  function cancelStackLongPress() {
    if (!stackLongPress) return;
    window.clearTimeout(stackLongPress.timer);
    stackLongPress = null;
  }

  function cancelWasteClick() {
    if (!wasteClickTimer) return;
    window.clearTimeout(wasteClickTimer);
    wasteClickTimer = null;
  }

  /** Long-press the revealed pile or a cross stack to view every card in it. */
  function startStackLongPress(event) {
    if (state.gameOver || event.button !== 0) return;
    const source = sourceFromElement(event.target);
    if (!source || source.type === "foundation") return;
    cancelStackLongPress();
    const pointerId = event.pointerId;
    stackLongPress = {
      pointerId,
      timer: window.setTimeout(() => {
        if (!stackLongPress || stackLongPress.pointerId !== pointerId) return;
        suppressCardClickUntil = Date.now() + 500;
        if (dragSession?.pointerId === pointerId) cleanUpDrag();
        stackLongPress = null;
        showStack(source);
      }, 550),
    };
  }

  function sourceFromElement(element) {
    const cross = element.closest("[data-cross]");
    if (cross) {
      const index = Number(cross.dataset.cross);
      return state.cross[index].length ? { type: "cross", index } : null;
    }

    const foundation = element.closest("[data-foundation]");
    if (foundation) {
      const index = Number(foundation.dataset.foundation);
      return state.foundations[index].length ? { type: "foundation", index } : null;
    }

    if (element.closest("#waste") && state.waste.length) return { type: "waste" };
    return null;
  }

  function positionDragGhost(event) {
    if (!dragSession?.ghost) return;
    dragSession.ghost.style.left = `${event.clientX - dragSession.ghost.offsetWidth / 2}px`;
    dragSession.ghost.style.top = `${event.clientY - 24}px`;
  }

  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const source = sourceFromElement(event.target);
    const origin = event.target.closest("[data-cross], [data-foundation], #waste");
    if (!source || !origin) return;

    dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      source,
      origin,
      ghost: null,
    };
    origin.setPointerCapture(event.pointerId);
  }

  function moveDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    const distance = Math.hypot(
      event.clientX - dragSession.startX,
      event.clientY - dragSession.startY,
    );
    if (distance >= 7) cancelStackLongPress();
    if (!dragSession.ghost && distance < 7) return;

    event.preventDefault();
    if (!dragSession.ghost) {
      const ghost = dragSession.origin.querySelector(":scope > .playing-card").cloneNode(true);
      ghost.classList.add("drag-ghost");
      // Cross cards are larger than the top row's; the ghost lives in body, so carry
      // the origin's sizes along.
      const sizes = getComputedStyle(dragSession.origin);
      ["--card-width", "--card-height", "--corner-font-size"].forEach((name) => {
        ghost.style.setProperty(name, sizes.getPropertyValue(name));
      });
      ghost.style.width = `${dragSession.origin.offsetWidth}px`;
      document.body.append(ghost);
      dragSession.origin.classList.add("drag-origin");
      document.body.classList.add("dragging");
      dragSession.ghost = ghost;
    }
    positionDragGhost(event);
  }

  function cleanUpDrag() {
    if (!dragSession) return;
    dragSession.ghost?.remove();
    dragSession.origin.classList.remove("drag-origin");
    document.body.classList.remove("dragging");
    dragSession = null;
  }

  function rectCenter(rect) {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  /** Nearest pile the dragged card may legally land on. */
  function findNearestLegalTarget(source, midpoint) {
    let best = null;
    document.querySelectorAll("[data-cross], [data-foundation]").forEach((slot) => {
      const destination = slot.dataset.cross
        ? { type: "cross", index: Number(slot.dataset.cross) }
        : { type: "foundation", index: Number(slot.dataset.foundation) };
      if (moveRefusal(source, destination)) return;
      const center = rectCenter(slot.getBoundingClientRect());
      const dist = Math.hypot(midpoint.x - center.x, midpoint.y - center.y);
      if (!best || dist < best.dist) best = { destination, dist };
    });
    return best?.destination ?? null;
  }

  function finishDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    cancelStackLongPress();
    if (!dragSession.ghost) {
      // A tap: the click handlers take it from here.
      cleanUpDrag();
      return;
    }

    const { source } = dragSession;
    const originRect = dragSession.origin.getBoundingClientRect();
    const midpoint = rectCenter(dragSession.ghost.getBoundingClientRect());
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();

    // Dropped back on its own spot: nothing to do.
    if (
      midpoint.x >= originRect.left &&
      midpoint.x <= originRect.right &&
      midpoint.y >= originRect.top &&
      midpoint.y <= originRect.bottom
    ) {
      render();
      return;
    }

    const destination = findNearestLegalTarget(source, midpoint);
    if (!destination) {
      setStatus("That card cannot be placed there.");
      return;
    }
    moveCard(source, destination);
  }

  function cancelDrag(event) {
    cancelStackLongPress();
    if (dragSession?.pointerId === event.pointerId) cleanUpDrag();
  }

  /** Revealed card on a single click: fill an empty spot in the cross, if there is one. */
  function fillFromWaste() {
    const emptyIndex = emptyCrossIndex();
    if (emptyIndex === -1) return;
    moveCard({ type: "waste" }, { type: "cross", index: emptyIndex });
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
    if (state.gameOver || !state.waste.length) return;
    if (event.target.closest(".pile-count")) {
      cancelWasteClick();
      showStack({ type: "waste" });
      return;
    }
    cancelWasteClick();
    if (event.detail > 1) return;
    // Wait out a possible double-click, which prefers the up pile.
    wasteClickTimer = window.setTimeout(() => {
      wasteClickTimer = null;
      if (!state.gameOver && state.waste.length) fillFromWaste();
    }, 300);
  });
  elements.waste.addEventListener("dblclick", () => {
    cancelWasteClick();
    if (Date.now() < suppressCardClickUntil || state.gameOver || !state.waste.length) return;
    autoMove({ type: "waste" });
  });
  [elements.waste, elements.cross].forEach((element) => {
    element.addEventListener("pointerdown", startStackLongPress);
    element.addEventListener("contextmenu", (event) => event.preventDefault());
  });
  [elements.waste, elements.cross, elements.foundations].forEach((element) =>
    element.addEventListener("pointerdown", startDrag),
  );
  elements.cross.addEventListener("click", (event) => {
    if (isSuppressedClick(event) || state.gameOver) return;
    const pile = event.target.closest("[data-cross]");
    if (pile && event.target.closest(".pile-count")) {
      showStack({ type: "cross", index: Number(pile.dataset.cross) });
    }
  });
  elements.cross.addEventListener("dblclick", (event) => {
    const pile = event.target.closest("[data-cross]");
    if (!pile || Date.now() < suppressCardClickUntil) return;
    autoMove({ type: "cross", index: Number(pile.dataset.cross) });
  });
  elements.foundations.addEventListener("dblclick", (event) => {
    const pile = event.target.closest("[data-foundation]");
    if (!pile || Date.now() < suppressCardClickUntil) return;
    autoMove({ type: "foundation", index: Number(pile.dataset.foundation) });
  });
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  elements.wastePreview.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeStack();
  });
  document.addEventListener("click", () => {
    if (!elements.wastePreview.hidden && Date.now() - wastePreviewOpenedAt > 150) {
      closeStack();
    }
  });

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
})();
