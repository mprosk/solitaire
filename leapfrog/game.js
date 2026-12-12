import { SUITS, RANKS, createDeck, shuffle, cardMarkup } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DECK_SIZE = 52;
  /** A stack can land on the one right before it, or leapfrog over one to two back. */
  const REACH = [1, 2];
  /** Every card in one stack: 51 stacks merged away. */
  const WIN_SCORE = DECK_SIZE - 1;
  const DEFAULT_STATUS =
    "Put a stack on the one before it or two back when the top cards share a suit or rank, or deal a card.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    row: document.querySelector("#row"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** Row position of a stack picked up by a tap, waiting for the player to pick where it goes. */
  let selected = null;
  /** Id of the card just dealt, so only it plays the deal-in. */
  let justDealtId = null;
  /** A stack being dragged onto another. */
  let dragSession = null;
  /** The click that ends a drag shouldn't also count as a tap on the stack. */
  let suppressCardClickUntil = 0;

  const shell = createGameShell({
    slug: "leapfrog",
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
      selected = null;
    },
    lossMessage: () => `No more stacks can move. You stacked ${score()} of ${WIN_SCORE} cards.`,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      Array.isArray(saved?.state?.stock) &&
      Array.isArray(saved.state.row) &&
      saved.state.row.every((stack) => Array.isArray(stack) && stack.length > 0) &&
      Array.isArray(saved?.originalDeal?.stock)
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
      // Face down; the last card is the next one dealt.
      stock: shuffle(createDeck()),
      // Stacks left to right; each new card starts a stack on the right-hand end.
      // A stack lists its cards bottom first, so its last card is the one showing.
      row: [],
      gameOver: null,
    };
  }

  function resetTransient() {
    transientStatus = null;
    selected = null;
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

  /** Cards merged into stacks to their left; 51 (one stack left) wins. */
  function score() {
    return DECK_SIZE - state.stock.length - state.row.length;
  }

  function topCard(index) {
    const stack = state.row[index];
    return stack[stack.length - 1];
  }

  function matches(a, b) {
    return a.suit === b.suit || a.rank === b.rank;
  }

  /** Row positions the stack at this position can go onto: one back and two back. */
  function targetsFor(index) {
    const card = topCard(index);
    return REACH.map((step) => index - step).filter(
      (target) => target >= 0 && matches(card, topCard(target)),
    );
  }

  function hasLegalMove() {
    return state.row.some((_, index) => targetsFor(index).length > 0);
  }

  function describeTarget(from, to) {
    return `${from - to === 1 ? "the stack before it" : "two back"} (${shortName(topCard(to))})`;
  }

  /** Tap on a stack: move it, pick it up, or put the picked-up stack on it. */
  function tapStack(index) {
    if (state.gameOver || !state.row[index]) return;

    if (selected !== null) {
      const from = selected;
      selected = null;
      if (from === index) {
        setStatus(DEFAULT_STATUS);
        return;
      }
      if (targetsFor(from).includes(index)) {
        moveStack(from, index);
        return;
      }
      // Not a place the picked-up stack can go: treat this as a fresh tap.
    }

    const targets = targetsFor(index);
    const card = topCard(index);
    if (!targets.length) {
      setStatus(
        index === 0
          ? "The first stack has nothing before it to go on."
          : `The ${shortName(card)} doesn't match the stack before it or two back.`,
      );
      return;
    }
    if (targets.length === 1) {
      moveStack(index, targets[0]);
      return;
    }
    selected = index;
    setStatus(
      `The ${shortName(card)} can go on ${describeTarget(index, targets[0])} or ${describeTarget(index, targets[1])}. Tap one.`,
    );
  }

  function moveStack(from, to) {
    shell.saveHistory();
    const moving = state.row[from];
    const below = topCard(to);
    state.row[to] = state.row[to].concat(moving);
    state.row.splice(from, 1);
    selected = null;
    justDealtId = null;
    finishMove(`Put the ${shortName(moving[moving.length - 1])} on the ${shortName(below)}.`);
  }

  function dealCard() {
    if (state.gameOver) return;
    if (!state.stock.length) {
      setStatus("The deck is empty.");
      return;
    }
    shell.saveHistory();
    const card = state.stock.pop();
    state.row.push([card]);
    selected = null;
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
    if (hasLegalMove()) return;
    shell.reachDeadEnd();
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "Every card is in one stack.";
    if (state.gameOver) return "No more stacks can move.";
    if (!state.row.length) return "Tap the deck to deal a card.";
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
        `Deal a card, ${state.stock.length} card${state.stock.length === 1 ? "" : "s"} left`,
      );
    } else {
      elements.stock.setAttribute("aria-label", "Deck is empty");
    }
  }

  function renderRow() {
    elements.row.innerHTML = "";
    if (!state.row.length) {
      elements.row.innerHTML = `<div class="card-slot row-placeholder" aria-hidden="true"></div>`;
      return;
    }
    const targets = selected === null ? [] : targetsFor(selected);
    const length = state.row.length;
    state.row.forEach((stack, index) => {
      const card = stack[stack.length - 1];
      const button = document.createElement("button");
      button.type = "button";
      button.className = `card-slot stack${stack.length > 1 ? " is-stacked" : ""}`;
      button.dataset.stack = String(index);
      button.disabled = Boolean(state.gameOver);
      const classes = [
        index === selected ? "selected" : "",
        targets.includes(index) ? "is-target" : "",
        card.id === justDealtId ? "is-new" : "",
      ].join(" ");
      button.innerHTML =
        cardMarkup(card, classes) +
        (stack.length > 1 ? `<span class="stack-count">${stack.length}</span>` : "");
      const place = `stack ${index + 1} of ${length}`;
      const depth = stack.length > 1 ? `, ${stack.length} cards` : "";
      button.setAttribute("aria-label", `${card.label}${depth}, ${place}`);
      button.setAttribute("aria-pressed", String(index === selected));
      elements.row.append(button);
    });
  }

  function render() {
    clearHintOutlines();
    if (selected !== null && !state.row[selected]) selected = null;
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderDeck();
    renderRow();
    // The deal-in plays once, on the render right after the deal.
    justDealtId = null;
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const stackButton = (index) => elements.row.querySelector(`[data-stack="${index}"]`);
    for (let index = 0; index < state.row.length; index += 1) {
      const [target] = targetsFor(index);
      if (target === undefined) continue;
      return {
        message: `put the ${shortName(topCard(index))} on the ${shortName(topCard(target))}.`,
        from: () => [stackButton(index)],
        to: () => [stackButton(target)],
      };
    }
    if (state.stock.length) return { message: "deal another card.", from: () => [elements.stock] };
    return null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  /** Press on a stack: it may turn into a drag onto another stack. */
  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const button = event.target.closest("[data-stack]");
    if (!button) return;
    const card = button.querySelector(".playing-card");
    const rect = card.getBoundingClientRect();
    dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      from: Number(button.dataset.stack),
      card,
      ghost: null,
      over: null,
    };
    // Capture on the stack itself: capturing on #row would retarget the tap's click there.
    button.setPointerCapture(event.pointerId);
  }

  /** The stack under the pointer, if any (the ghost is see-through to hit tests). */
  function stackAt(x, y) {
    return document.elementFromPoint(x, y)?.closest("[data-stack]") ?? null;
  }

  function stackElement(index) {
    return elements.row.querySelector(`[data-stack="${index}"]`);
  }

  function overlapArea(a, b) {
    const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return width > 0 && height > 0 ? width * height : 0;
  }

  /**
   * Where a drop is meant to go, read loosely (as in Pyramid): the valid target the
   * dragged card overlaps most, else the nearest one within reach of its center. With
   * only one valid target the reach is wider, since there's nothing else it could mean.
   * Returns null when no valid target is plausibly meant.
   */
  function intendedTarget(from, ghostRect) {
    const targets = targetsFor(from)
      .map((index) => ({ index, rect: stackElement(index)?.getBoundingClientRect() }))
      .filter((target) => target.rect);
    if (!targets.length) return null;

    let best = null;
    let bestOverlap = 0;
    for (const target of targets) {
      const area = overlapArea(ghostRect, target.rect);
      if (area > bestOverlap) {
        best = target;
        bestOverlap = area;
      }
    }
    if (best) return best.index;

    const centerX = ghostRect.left + ghostRect.width / 2;
    const centerY = ghostRect.top + ghostRect.height / 2;
    const reach = ghostRect.width * (targets.length === 1 ? 2 : 1.25);
    let nearest = null;
    let nearestDistance = Infinity;
    for (const target of targets) {
      const distance = Math.hypot(
        centerX - (target.rect.left + target.rect.width / 2),
        centerY - (target.rect.top + target.rect.height / 2),
      );
      if (distance < nearestDistance) {
        nearest = target;
        nearestDistance = distance;
      }
    }
    return nearestDistance <= reach ? nearest.index : null;
  }

  function moveDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - dragSession.startX, event.clientY - dragSession.startY);
    if (!dragSession.ghost && distance < 7) return;

    event.preventDefault();
    if (!dragSession.ghost) {
      const ghost = dragSession.card.cloneNode(true);
      ghost.classList.add("drag-ghost");
      ghost.classList.remove("is-new", "selected");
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

    // Light up the stack the drop would land on, so the outcome shows before letting go.
    const intended = intendedTarget(dragSession.from, dragSession.ghost.getBoundingClientRect());
    const over = intended === null ? null : stackElement(intended);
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

    const { from } = dragSession;
    const intended = intendedTarget(from, dragSession.ghost.getBoundingClientRect());
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();

    if (intended !== null) {
      moveStack(from, intended);
      return;
    }
    // No valid target nearby: whatever is under the finger gets an explanation.
    const hit = stackAt(event.clientX, event.clientY);
    const to = hit ? Number(hit.dataset.stack) : null;
    if (to === null || to === from) {
      render();
      return;
    }
    if (!targetsFor(from).includes(to)) {
      setStatus(
        from - to > 2 || to > from
          ? "A stack can only go on the one before it or two back."
          : `The ${shortName(topCard(from))} doesn't match the ${shortName(topCard(to))}.`,
      );
      return;
    }
    moveStack(from, to);
  }

  function cancelDrag(event) {
    if (dragSession?.pointerId === event.pointerId) cleanUpDrag();
  }

  elements.stock.addEventListener("click", dealCard);
  elements.row.addEventListener("click", (event) => {
    if (Date.now() < suppressCardClickUntil) {
      event.stopPropagation();
      return;
    }
    const stack = event.target.closest("[data-stack]");
    if (stack) tapStack(Number(stack.dataset.stack));
  });
  elements.row.addEventListener("pointerdown", startDrag);
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
})();
