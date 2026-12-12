import { createDeck, shuffle, cardMarkup, rankName } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const JACK = 10;
  const QUEEN = 11;
  const KING = 12;
  const TARGET = 13;
  const DRAW_COUNT = 3;
  const DEFAULT_STATUS =
    "Tap two cards that add up to 13 (a King goes on its own), or tap the deck to turn three.";
  const ROW_COUNT = 7;
  const PYRAMID_SIZE = (ROW_COUNT * (ROW_COUNT + 1)) / 2;

  /** Row and column of each pyramid spot, top row first. */
  const POSITIONS = Array.from({ length: ROW_COUNT }, (_, row) =>
    Array.from({ length: row + 1 }, (_, col) => ({ row, col })),
  ).flat();

  /** Every other row deals face down; the top card and the bottom row start face up. */
  const DEALT_FACE_DOWN = POSITIONS.map(({ row }) => row % 2 === 1);

  /** The two spots in the row below that overlap each spot (none for the bottom row). */
  const COVERED_BY = POSITIONS.map(({ row, col }) =>
    row === ROW_COUNT - 1 ? [] : [spotIndex(row + 1, col), spotIndex(row + 1, col + 1)],
  );

  function spotIndex(row, col) {
    return (row * (row + 1)) / 2 + col;
  }

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    waste: document.querySelector("#waste"),
    pyramid: document.querySelector("#pyramid"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** First card of a pair being made: a pyramid index, or "waste" for the top waste card. */
  let selected = null;
  let dragSession = null;
  let suppressCardClickUntil = 0;

  const shell = createGameShell({
    slug: "pyramid",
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
    lossMessage: () => `No more pairs can be made. You cleared ${score()} of ${PYRAMID_SIZE} pyramid cards.`,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      saved?.state?.stock &&
      saved.state.waste &&
      saved.state.pyramid?.length === PYRAMID_SIZE &&
      saved.state.faceDown?.length === PYRAMID_SIZE &&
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
    const deck = shuffle(createDeck());
    return {
      pyramid: deck.splice(-PYRAMID_SIZE),
      // Spots whose card hasn't been turned up yet; each turns up once nothing covers it.
      faceDown: [...DEALT_FACE_DOWN],
      stock: deck,
      waste: [],
      // How many of the latest draw are still fanned out on the waste.
      wasteShown: 0,
      gameOver: null,
    };
  }

  function startNewGame() {
    state = dealGame();
    originalDeal = clone(state);
    history = [];
    transientStatus = null;
    selected = null;
    shell.beginDeal();
    // A rare deal has no pair anywhere, even through the deck.
    evaluateGame();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    transientStatus = null;
    selected = null;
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
    selected = null;
    shell.reopenDeal();
    render();
  }

  /** Pip value for pairing: ace is 1, Jack 11, Queen 12, King 13. */
  function cardValue(card) {
    return card.rank + 1;
  }

  /** Pyramid cards cleared; all 28 wins. */
  function score() {
    return state.pyramid.filter((card) => !card).length;
  }

  function wasteTop() {
    return state.waste[state.waste.length - 1] ?? null;
  }

  /** The face-up card a ref ("waste" or a pyramid index) points at; null if gone or face down. */
  function cardAt(ref) {
    if (ref === "waste") return wasteTop();
    return state.faceDown[ref] ? null : (state.pyramid[ref] ?? null);
  }

  function isFaceDown(index) {
    return Boolean(state.pyramid[index]) && state.faceDown[index];
  }

  function isExposed(index) {
    return Boolean(state.pyramid[index]) && COVERED_BY[index].every((spot) => !state.pyramid[spot]);
  }

  /**
   * The one exposed card still covering `index`, or -1. A card covered only by that
   * card may pair with it.
   */
  function soleCover(index) {
    if (!state.pyramid[index] || state.faceDown[index]) return -1;
    const covers = COVERED_BY[index].filter((spot) => state.pyramid[spot]);
    return covers.length === 1 && isExposed(covers[0]) ? covers[0] : -1;
  }

  /** Could this card be half of a pair right now? */
  function isPlayable(ref) {
    if (ref === "waste") return Boolean(wasteTop());
    return isExposed(ref) || soleCover(ref) !== -1;
  }

  function isLoneKing(ref) {
    const card = cardAt(ref);
    return Boolean(card) && card.rank === KING && (ref === "waste" || isExposed(ref));
  }

  /** Whether the two cards are free to come off together (their values aside). */
  function canPairSpots(a, b) {
    if (a === "waste") return isExposed(b);
    if (b === "waste") return isExposed(a);
    return (isExposed(a) && isExposed(b)) || soleCover(a) === b || soleCover(b) === a;
  }

  function removeCards(refs) {
    shell.saveHistory();
    refs.forEach((ref) => {
      if (ref === "waste") {
        state.waste.pop();
        state.wasteShown = Math.max(1, state.wasteShown - 1);
      } else {
        state.pyramid[ref] = null;
      }
    });
    // Turn up any face-down card the pair uncovered.
    state.faceDown = state.faceDown.map((down, index) => down && !isExposed(index));
    selected = null;
    finishMove();
  }

  /** Remove `a` and `b` as a pair of 13; returns whether they came off. */
  function tryPair(a, b) {
    const first = cardAt(a);
    const second = cardAt(b);
    if (state.gameOver || !first || !second || a === b) return false;
    if (cardValue(first) + cardValue(second) !== TARGET) {
      setStatus(`${rankName(first.rank)} and ${rankName(second.rank)} don’t add up to 13.`);
      return false;
    }
    if (!canPairSpots(a, b)) {
      setStatus("One of those cards is still covered.");
      return false;
    }
    removeCards([a, b]);
    return true;
  }

  /** Tap on a pyramid card (an index) or the top waste card ("waste"). */
  function tapCard(ref) {
    if (state.gameOver) return;
    if (ref !== "waste" && isFaceDown(ref)) {
      setStatus("That card is face down. It turns up once nothing covers it.");
      return;
    }
    const card = cardAt(ref);
    if (!card) return;
    if (selected === ref) {
      selected = null;
      transientStatus = null;
      render();
      return;
    }
    if (isLoneKing(ref)) {
      removeCards([ref]);
      return;
    }
    if (selected !== null && cardAt(selected) && tryPair(selected, ref)) return;
    if (!isPlayable(ref)) {
      setStatus(`The ${card.label} is covered.`);
      return;
    }
    // Hold it as the first half of a pair (tryPair already explained any refusal).
    const mismatch = selected !== null && Boolean(cardAt(selected));
    selected = ref;
    if (mismatch) render();
    else setStatus(`Now tap a card that adds up to 13 with the ${rankName(card.rank)}.`);
  }

  function drawStock() {
    if (state.gameOver) return;
    if (selected === "waste") selected = null;
    if (!state.stock.length) {
      if (!state.waste.length) {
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

  function finishMove(message = null) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  /** Could any waste card come up on top by drawing (and turning the deck) with no plays? */
  function deckHasPlayableCard(playable) {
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
    const exposed = state.pyramid.filter((card, index) => card && isExposed(index)).map(cardValue);
    if (exposed.includes(TARGET)) return true;
    if (exposed.some((value, index) => exposed.indexOf(TARGET - value, index + 1) !== -1)) {
      return true;
    }
    const coverPair = state.pyramid.some((card, index) => {
      const cover = soleCover(index);
      return cover !== -1 && cardValue(card) + cardValue(state.pyramid[cover]) === TARGET;
    });
    if (coverPair) return true;
    // Turning cards never changes the pyramid, so only the exposed cards can take a waste card.
    return deckHasPlayableCard(
      (card) =>
        Boolean(card) && (card.rank === KING || exposed.includes(TARGET - cardValue(card))),
    );
  }

  function evaluateGame() {
    if (state.gameOver) return;
    if (score() === PYRAMID_SIZE) {
      shell.win();
      return;
    }
    if (!hasLegalMove()) {
      shell.reachDeadEnd();
    }
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "You cleared the pyramid.";
    if (state.gameOver) return "No more pairs can be made.";
    return DEFAULT_STATUS;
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
        `Turn ${DRAW_COUNT} cards, ${state.stock.length} card${state.stock.length === 1 ? "" : "s"} remain`,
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
      const classes = isTop ? `is-top${selected === "waste" ? " selected" : ""}` : "";
      elements.waste.insertAdjacentHTML("beforeend", cardMarkup(card, classes));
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
      visible.length ? `Top waste card: ${visible[visible.length - 1].label}` : "No turned cards",
    );
  }

  function renderPyramid() {
    elements.pyramid.innerHTML = "";
    state.pyramid.forEach((card, index) => {
      if (!card) return;
      const { row, col } = POSITIONS[index];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "card-slot pyramid-cell";
      button.dataset.cell = String(index);
      button.disabled = Boolean(state.gameOver);
      // Spots across from the left edge, and rows down; each row starts half a card in.
      button.style.setProperty("--x", String((ROW_COUNT - 1 - row) / 2 + col));
      button.style.setProperty("--y", String(row));
      if (state.faceDown[index]) {
        button.innerHTML = `<div class="playing-card card-back" aria-hidden="true"></div>`;
        button.setAttribute("aria-label", `Row ${row + 1}, card ${col + 1}: face down`);
        elements.pyramid.append(button);
        return;
      }
      const classes = [
        selected === index ? "selected" : "",
        COVERED_BY[index].some((spot) => state.pyramid[spot]) ? "is-covered" : "",
        !state.gameOver && !isPlayable(index) ? "is-blocked" : "",
      ].join(" ");
      button.innerHTML = cardMarkup(card, classes);
      button.setAttribute("aria-label", `Row ${row + 1}, card ${col + 1}: ${card.label}`);
      elements.pyramid.append(button);
    });
  }

  function render() {
    clearHintOutlines();
    if (selected !== null && !(cardAt(selected) && isPlayable(selected))) selected = null;
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderDeck();
    renderPyramid();
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const spot = (ref) =>
      ref === "waste"
        ? elements.waste.querySelector(".is-top")
        : elements.pyramid.querySelector(`[data-cell="${ref}"]`);
    const cardOf = (ref) => (ref === "waste" ? wasteTop() : state.pyramid[ref]);
    const alone = (ref) => ({
      message: `remove the ${cardOf(ref).label} on its own.`,
      from: () => [spot(ref)],
    });
    const pair = (a, b) => ({
      message: `pair the ${cardOf(a).label} with the ${cardOf(b).label} to make 13.`,
      from: () => [spot(a), spot(b)],
    });
    const exposed = state.pyramid
      .map((_, index) => index)
      .filter((index) => state.pyramid[index] && isExposed(index));
    const king = exposed.find((index) => state.pyramid[index].rank === KING);
    if (king !== undefined) return alone(king);
    for (const a of exposed) {
      const b = exposed.find(
        (other) =>
          other > a && cardValue(state.pyramid[a]) + cardValue(state.pyramid[other]) === TARGET,
      );
      if (b !== undefined) return pair(a, b);
    }
    for (let index = 0; index < state.pyramid.length; index += 1) {
      const cover = soleCover(index);
      if (
        cover !== -1 &&
        cardValue(state.pyramid[index]) + cardValue(state.pyramid[cover]) === TARGET
      ) {
        return pair(cover, index);
      }
    }
    const wasteCard = wasteTop();
    if (wasteCard) {
      if (wasteCard.rank === KING) return alone("waste");
      const partner = exposed.find(
        (index) => cardValue(state.pyramid[index]) + cardValue(wasteCard) === TARGET,
      );
      if (partner !== undefined) return pair("waste", partner);
    }
    const values = exposed.map((index) => cardValue(state.pyramid[index]));
    const deckHelps = deckHasPlayableCard(
      (card) => Boolean(card) && (card.rank === KING || values.includes(TARGET - cardValue(card))),
    );
    if (deckHelps) {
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

  /** The card ref under an element: a pyramid index, "waste", or null. */
  function refFromElement(element) {
    const cell = element?.closest("[data-cell]");
    if (cell) return Number(cell.dataset.cell);
    if (element?.closest("#waste") && wasteTop()) return "waste";
    return null;
  }

  function refCardElement(ref) {
    if (ref === "waste") return elements.waste.querySelector(".playing-card.is-top");
    return elements.pyramid.querySelector(`[data-cell="${ref}"] > .playing-card`);
  }

  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const source = refFromElement(event.target);
    if (source === null || !isPlayable(source)) return;
    const card = refCardElement(source);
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
      dropTarget: null,
    };
    // Capture on the slot itself: capturing on #pyramid would retarget the tap's click there.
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
    markDropTarget(intendedTarget(dragSession.source, dragSession.ghost.getBoundingClientRect()));
  }

  /** Every face-up card the dragged card could pair with right now. */
  function pairTargets(source) {
    const card = cardAt(source);
    if (!card) return [];
    const refs = ["waste", ...state.pyramid.map((_, index) => index)];
    return refs.filter((ref) => {
      const other = ref === source ? null : cardAt(ref);
      return (
        other && cardValue(card) + cardValue(other) === TARGET && canPairSpots(source, ref)
      );
    });
  }

  function overlapArea(a, b) {
    const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return width > 0 && height > 0 ? width * height : 0;
  }

  /**
   * Where a drop is meant to go, read loosely: the valid partner the dragged card
   * overlaps most, else the nearest one within reach of its center. With only one
   * valid partner the reach is wider, since there's no one else it could mean.
   * Returns null when no valid partner is plausibly meant.
   */
  function intendedTarget(source, ghostRect) {
    const targets = pairTargets(source)
      .map((ref) => ({ ref, rect: refCardElement(ref)?.getBoundingClientRect() }))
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
    if (best) return best.ref;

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
    return nearestDistance <= reach ? nearest.ref : null;
  }

  /** Light up the card the drop would pair with, so the outcome shows before letting go. */
  function markDropTarget(ref) {
    if (dragSession.dropTarget === ref) return;
    if (dragSession.dropTarget !== null) {
      refCardElement(dragSession.dropTarget)?.classList.remove("drop-target");
    }
    dragSession.dropTarget = ref;
    if (ref !== null) refCardElement(ref)?.classList.add("drop-target");
  }

  function cleanUpDrag() {
    if (!dragSession) return;
    markDropTarget(null);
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
    const intended = intendedTarget(source, dragSession.ghost.getBoundingClientRect());
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();

    if (intended !== null && tryPair(source, intended)) return;
    // No valid partner nearby: whatever is under the finger (the ghost ignores pointer
    // events) gets tryPair's explanation of why it can't pair.
    const target = refFromElement(document.elementFromPoint(event.clientX, event.clientY));
    if (target !== null && target !== source && tryPair(source, target)) return;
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
    if (wasteTop()) tapCard("waste");
  });
  elements.pyramid.addEventListener("click", (event) => {
    if (isSuppressedClick(event)) return;
    const cell = event.target.closest("[data-cell]");
    if (cell) tapCard(Number(cell.dataset.cell));
  });
  [elements.waste, elements.pyramid].forEach((element) =>
    element.addEventListener("pointerdown", startDrag),
  );
  elements.waste.addEventListener("contextmenu", (event) => event.preventDefault());
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
})();
