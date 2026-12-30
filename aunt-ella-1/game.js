import { SUITS, RANKS, createDeck, shuffle, cardMarkup } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const KING = 12;
  /** The only two-character rank: its corner is drawn tighter to fit the card. */
  const TEN = 9;
  const DECK_SIZE = 52;
  const COLUMN_COUNT = 7;
  /** Cards dealt face up onto each of columns 2-7 after the regular solitaire deal. */
  const EXTRA_UP = 4;
  /** Times a stuck player may start a new column with a King. */
  const CHEATS = 2;
  /** Every card on the foundations. */
  const WIN_SCORE = DECK_SIZE;
  const MAX_CARD_WIDTH = 96;
  const DEFAULT_STATUS =
    "Tap a card to move it up to its foundation, or onto the next higher card of its suit.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    foundations: document.querySelector("#foundations"),
    cheats: document.querySelector("#cheats"),
    tableau: document.querySelector("#tableau"),
    status: document.querySelector("#status"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
  };

  let state;
  let originalDeal;
  let history = [];
  let transientStatus = null;
  /** Id of the card that just turned face up, so only it plays the flip. */
  let justFlippedId = null;
  /**
   * With the game-over alert off, the new-column spot waits until the player taps the
   * cheat counter (being stuck isn't announced); this is whether they have.
   */
  let cheatRequested = false;
  /** A run of cards being dragged. */
  let dragSession = null;
  /** The click that ends a drag shouldn't also count as a tap on the card. */
  let suppressCardClickUntil = 0;

  const shell = createGameShell({
    slug: "aunt-ella-1",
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
    lossMessage: () => `No moves left. You put ${score()} of ${WIN_SCORE} cards up.`,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      Array.isArray(saved?.state?.columns) &&
      saved.state.columns.every((column) => Array.isArray(column?.down) && Array.isArray(column.up)) &&
      Array.isArray(saved.state.foundations) &&
      saved.state.foundations.length === SUITS.length &&
      Array.isArray(saved?.originalDeal?.columns)
    );
  }

  function restoreSavedGame() {
    return shell.restoreSavedGame(isValidSave, (deal) => {
      ({ state, originalDeal, history } = deal);
      transientStatus = null;
    });
  }

  /**
   * Regular solitaire first: column n gets n - 1 face-down cards and one face up.
   * Then the rest of the deck goes face up onto columns 2-7, four each.
   */
  function dealGame() {
    const deck = shuffle(createDeck());
    const columns = Array.from({ length: COLUMN_COUNT }, () => ({ down: [], up: [] }));
    for (let row = 0; row < COLUMN_COUNT; row += 1) {
      for (let index = row; index < COLUMN_COUNT; index += 1) {
        if (index === row) columns[index].up.push(deck.pop());
        else columns[index].down.push(deck.pop());
      }
    }
    for (let round = 0; round < EXTRA_UP; round += 1) {
      for (let index = 1; index < COLUMN_COUNT; index += 1) columns[index].up.push(deck.pop());
    }
    return {
      // Each column: face-down cards squared up underneath, then the face-up run, the
      // last card at the bottom (the one in play for building on).
      columns,
      // One per suit, in SUITS order, built up from the Ace.
      foundations: SUITS.map(() => []),
      cheatsLeft: CHEATS,
      gameOver: null,
    };
  }

  function resetTransient() {
    transientStatus = null;
    justFlippedId = null;
    cheatRequested = false;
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

  /** Cards on the foundations; all 52 wins. */
  function score() {
    return state.foundations.reduce((total, pile) => total + pile.length, 0);
  }

  function isEmpty(column) {
    return !column.down.length && !column.up.length;
  }

  function bottomCard(column) {
    return column.up[column.up.length - 1] ?? null;
  }

  function goesUp(card) {
    return state.foundations[card.suit].length === card.rank;
  }

  /** Building down by suit: the next lower card of the same suit. */
  function fitsOn(card, target) {
    return Boolean(target) && target.suit === card.suit && target.rank === card.rank + 1;
  }

  /** Whether moving this King would uncover something. If not, see kingColumnMoves. */
  function kingCanLeave(column, index) {
    return column.up[index].rank === KING && (index > 0 || column.down.length > 0);
  }

  /**
   * Every move the card at this spot can make right now, best first: up to its
   * foundation, onto the next higher card of its suit, or (a King) into an empty column.
   */
  function movesFor(columnIndex, index) {
    const column = state.columns[columnIndex];
    const card = column.up[index];
    if (!card) return [];
    const moves = [];
    if (index === column.up.length - 1 && goesUp(card)) {
      moves.push({ kind: "up", from: columnIndex, index });
    }
    state.columns.forEach((other, to) => {
      if (to !== columnIndex && fitsOn(card, bottomCard(other))) {
        moves.push({ kind: "build", from: columnIndex, index, to });
      }
    });
    if (kingCanLeave(column, index)) {
      state.columns.forEach((other, to) => {
        if (to !== columnIndex && isEmpty(other)) moves.push({ kind: "empty", from: columnIndex, index, to });
      });
    }
    return moves;
  }

  /**
   * A whole King column can move to an empty column, to arrange the board as the player
   * likes. It gets nowhere, so it's left out of movesFor: hints don't suggest it, and it
   * doesn't put off a cheat or the end of the game.
   */
  function kingColumnMoves(columnIndex, index) {
    const column = state.columns[columnIndex];
    if (column.up[index]?.rank !== KING || kingCanLeave(column, index)) return [];
    return state.columns.flatMap((other, to) =>
      isEmpty(other) ? [{ kind: "empty", from: columnIndex, index, to }] : [],
    );
  }

  function allMoves() {
    return state.columns.flatMap((column, columnIndex) =>
      column.up.flatMap((_, index) => movesFor(columnIndex, index)),
    );
  }

  /** Stuck with a cheat left and a King that could use it. */
  function canCheat() {
    return (
      state.cheatsLeft > 0 &&
      !allMoves().length &&
      state.columns.some((column) => column.up.some((_, index) => kingCanLeave(column, index)))
    );
  }

  /**
   * The new-column spot is out: by itself once the player is stuck with the game-over
   * alert on, or (alert off) once they've asked for it with the cheat counter.
   */
  function cheatOpen() {
    return !state.gameOver && (shell.options.alertOnGameOver || cheatRequested) && canCheat();
  }

  /** Tap on the cheat counter: ask for the new-column spot. */
  function requestCheat() {
    if (state.gameOver) return;
    if (!state.cheatsLeft) {
      setStatus("No cheats left.");
      return;
    }
    if (allMoves().length) {
      setStatus("A cheat is only for when there are no moves left, and there's still a move to make.");
      return;
    }
    if (!canCheat()) {
      setStatus("No King has cards above it to move to a new column.");
      return;
    }
    cheatRequested = true;
    setStatus("Move a King to the new column.");
  }

  /** Lift the run from this spot down, turning up the card it uncovers. */
  function liftRun(columnIndex, index) {
    const column = state.columns[columnIndex];
    const run = column.up.splice(index);
    if (!column.up.length && column.down.length) {
      const flipped = column.down.pop();
      column.up.push(flipped);
      justFlippedId = flipped.id;
    }
    return run;
  }

  function applyMove(move) {
    shell.saveHistory();
    justFlippedId = null;
    cheatRequested = false;
    const card = state.columns[move.from].up[move.index];
    const run = liftRun(move.from, move.index);
    const below = run.length - 1;
    const rest = below ? ` and the ${below === 1 ? "card" : `${below} cards`} below it` : "";
    let message;
    if (move.kind === "up") {
      state.foundations[card.suit].push(card);
      message = `Put the ${shortName(card)} up on its foundation.`;
    } else if (move.kind === "build") {
      const target = bottomCard(state.columns[move.to]);
      state.columns[move.to].up.push(...run);
      message = `Moved the ${shortName(card)}${rest} onto the ${shortName(target)}.`;
    } else if (move.kind === "empty") {
      state.columns[move.to].up.push(...run);
      message = `Moved the ${shortName(card)}${rest} into the empty column.`;
    } else {
      state.cheatsLeft -= 1;
      state.columns.push({ down: [], up: run });
      const left = state.cheatsLeft;
      message = `Cheat: moved the ${shortName(card)}${rest} to a new column. ${left ? "1 cheat left." : "No cheats left."}`;
    }
    finishMove(message);
  }

  /** Tap on a face-up card: make its best move, or say why it can't move. */
  function tapCard(columnIndex, index) {
    if (state.gameOver) return;
    const column = state.columns[columnIndex];
    const card = column.up[index];
    if (!card) return;
    const [move] = [...movesFor(columnIndex, index), ...kingColumnMoves(columnIndex, index)];
    if (move) {
      applyMove(move);
      return;
    }
    if (cheatOpen() && kingCanLeave(column, index)) {
      applyMove({ kind: "cheat", from: columnIndex, index });
      return;
    }
    if (card.rank === KING) {
      setStatus(
        kingCanLeave(column, index)
          ? "A King can only move into an empty column."
          : "This King can only move to an empty column, and there isn't one.",
      );
      return;
    }
    setStatus(`The ${shortName(card)} needs the ${RANKS[card.rank + 1]}${SUITS[card.suit].symbol} at the bottom of a column.`);
  }

  function finishMove(message = null) {
    transientStatus = message;
    evaluateGame();
    render();
  }

  /**
   * Won in all but the clicking: nothing face down, and putting up whichever card is
   * next for its suit and at the bottom of a column, over and over, clears every column.
   * Columns needn't be unbroken runs (a 9♥ elsewhere can go up between the 10♥ and 8♥
   * above and below it), but face up alone isn't enough: A♥ over 2♠ beside A♠ over 2♥
   * can never start.
   */
  function isWonInPlay() {
    if (state.columns.some((column) => column.down.length)) return false;
    const left = state.columns.map((column) => column.up.length);
    const next = state.foundations.map((pile) => pile.length);
    let progressed = true;
    while (progressed) {
      progressed = false;
      state.columns.forEach((column, i) => {
        while (left[i] && column.up[left[i] - 1].rank === next[column.up[left[i] - 1].suit]) {
          next[column.up[left[i] - 1].suit] += 1;
          left[i] -= 1;
          progressed = true;
        }
      });
    }
    return left.every((count) => count === 0);
  }

  /** Put every card still in the columns up on its foundation. */
  function finishFoundations() {
    state.columns.forEach((column) => {
      for (const card of column.up) state.foundations[card.suit].push(card);
      column.up = [];
    });
    state.foundations.forEach((pile) => pile.sort((a, b) => a.rank - b.rank));
  }

  function evaluateGame() {
    if (state.gameOver) return;
    // With the alert on, a win that only needs clicking out is called right away.
    if (shell.options.alertOnGameOver && score() < WIN_SCORE && isWonInPlay()) {
      finishFoundations();
      transientStatus = "Every card can go up from here.";
    }
    if (score() === WIN_SCORE) {
      shell.win();
      return;
    }
    if (allMoves().length || canCheat()) return;
    shell.reachDeadEnd();
  }

  function defaultStatus() {
    if (state.gameOver === "win") return "Every card is up on the foundations.";
    if (state.gameOver) return "No moves left.";
    if (cheatOpen() && !cheatRequested) {
      const left = state.cheatsLeft;
      return `No moves left. Move a King to a new column (${left} cheat${left === 1 ? "" : "s"} left).`;
    }
    return DEFAULT_STATUS;
  }

  /** The shared card face; a 10 is marked so its two-digit corner can be set tighter. */
  function columnCardMarkup(card, extraClass = "") {
    return cardMarkup(card, `${card.rank === TEN ? "is-ten " : ""}${extraClass}`);
  }

  function renderFoundations() {
    elements.foundations.innerHTML = "";
    state.foundations.forEach((pile, suitIndex) => {
      const slot = document.createElement("div");
      slot.className = "card-slot foundation";
      slot.dataset.foundation = String(suitIndex);
      const top = pile[pile.length - 1];
      if (top) {
        slot.innerHTML = columnCardMarkup(top);
        slot.setAttribute("aria-label", `${SUITS[suitIndex].name} foundation, up to the ${top.label}`);
      } else {
        slot.classList.add("empty-foundation");
        slot.dataset.suit = SUITS[suitIndex].symbol;
        slot.setAttribute("aria-label", `Empty ${SUITS[suitIndex].name} foundation`);
      }
      slot.setAttribute("role", "img");
      elements.foundations.append(slot);
    });
  }

  function renderCheats() {
    const left = state.cheatsLeft;
    elements.cheats.innerHTML = `<span class="cheat-label">Cheats</span><strong>${left}</strong>`;
    elements.cheats.disabled = Boolean(state.gameOver);
    elements.cheats.classList.toggle("is-spent", left === 0);
    elements.cheats.classList.toggle("is-open", cheatOpen());
    elements.cheats.setAttribute(
      "aria-label",
      `${left} cheat${left === 1 ? "" : "s"} left${left ? ". Use one when no moves are left" : ""}`,
    );
  }

  /** A length or count the stylesheet sets for the current layout (see styles.css). */
  function layoutValue(name, fallback) {
    const value = parseFloat(window.getComputedStyle(elements.board).getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  }

  /**
   * Card width that fits every column (and the new-column spot) across the board. On a
   * phone held sideways the foundations sit in a side panel (--side-columns cards wide)
   * left of the columns, so they share the width.
   */
  function layoutColumns(slots) {
    const boardStyle = window.getComputedStyle(elements.board);
    const width =
      elements.board.clientWidth -
      (parseFloat(boardStyle.paddingLeft) || 0) -
      (parseFloat(boardStyle.paddingRight) || 0);
    const gap = parseFloat(window.getComputedStyle(elements.tableau).columnGap) || 0;
    const sideColumns = layoutValue("--side-columns", 0);
    const sideRoom = sideColumns
      ? (parseFloat(boardStyle.columnGap) || 0) + gap * (sideColumns - 1)
      : 0;
    const byWidth = (width - sideRoom - gap * (slots - 1)) / (slots + sideColumns);
    // Bars a theme adds to the screen (lib/theme-base.css).
    const bars = layoutValue("--bar-height", 0) + layoutValue("--head-room", 0);
    const byHeight =
      (window.innerHeight - bars - layoutValue("--chrome-height", 190)) /
      layoutValue("--height-units", 4.6);
    const cardWidth = Math.max(28, Math.floor(Math.min(MAX_CARD_WIDTH, byWidth, byHeight)));
    elements.board.style.setProperty("--card-width", `${cardWidth}px`);
    elements.board.style.setProperty("--columns", String(slots));
    // The top bar sits outside main: it lines up with the side panel by this width.
    const root = document.documentElement.style;
    if (sideColumns) root.setProperty("--side-width", `${sideColumns * cardWidth + gap * (sideColumns - 1)}px`);
    else root.removeProperty("--side-width");
    return { cardWidth, cardHeight: cardWidth * 1.4 };
  }

  /**
   * How far down each face-up card sits below the one it covers. Long runs squeeze up
   * so the column fits on screen, but always keep each card's corner readable.
   */
  function runStep(length, startOffset, size) {
    const roomy = Math.max(size.cardHeight * 0.27, size.cardWidth * 0.42);
    if (length < 2) return roomy;
    const top = elements.tableau.getBoundingClientRect().top + window.scrollY;
    const below = layoutValue("--below-tableau", 70) + layoutValue("--bar-height", 0);
    const room = window.innerHeight - top - below - startOffset - size.cardHeight;
    // A covered card shows its corner in the strip above the next one.
    const readable = Math.max(16, size.cardWidth * layoutValue("--covered-strip", 0.36));
    return Math.max(readable, Math.min(roomy, room / (length - 1)));
  }

  function renderTableau() {
    const showNewColumn = cheatOpen();
    const size = layoutColumns(state.columns.length + (showNewColumn ? 1 : 0));
    elements.tableau.innerHTML = "";
    state.columns.forEach((column, columnIndex) => {
      const element = document.createElement("div");
      element.className = "column";
      element.dataset.column = String(columnIndex);
      element.setAttribute("role", "group");
      element.setAttribute("aria-label", `Column ${columnIndex + 1}`);

      if (isEmpty(column)) {
        element.innerHTML = `<div class="card-slot empty-column" data-hint="K" aria-label="Empty column, Kings only"></div>`;
        element.style.height = `${size.cardHeight}px`;
        elements.tableau.append(element);
        return;
      }

      // Face-down cards are squared up into one pile, with a count.
      const downOffset = column.down.length ? size.cardHeight * 0.24 : 0;
      if (column.down.length) {
        const pile = document.createElement("div");
        pile.className = "card-slot card-back down-pile";
        pile.dataset.down = String(columnIndex);
        pile.innerHTML = `<span class="stock-count">${column.down.length}</span>`;
        pile.setAttribute("role", "img");
        pile.setAttribute(
          "aria-label",
          `${column.down.length} face-down card${column.down.length === 1 ? "" : "s"}`,
        );
        element.append(pile);
      }

      const step = runStep(column.up.length, downOffset, size);
      column.up.forEach((card, index) => {
        const isBottom = index === column.up.length - 1;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "card-slot column-card";
        button.style.top = `${downOffset + index * step}px`;
        button.dataset.column = String(columnIndex);
        button.dataset.index = String(index);
        button.disabled = Boolean(state.gameOver);
        const classes = [
          isBottom ? "" : "is-covered",
          card.id === justFlippedId ? "is-flipped" : "",
        ].join(" ");
        button.innerHTML = columnCardMarkup(card, classes);
        button.setAttribute(
          "aria-label",
          `${card.label}${isBottom ? ", bottom card" : ""}, column ${columnIndex + 1}`,
        );
        element.append(button);
      });
      element.style.height = `${downOffset + (column.up.length - 1) * step + size.cardHeight}px`;
      elements.tableau.append(element);
    });

    if (showNewColumn) {
      const element = document.createElement("div");
      element.className = "column new-column";
      element.dataset.newColumn = "";
      element.style.height = `${size.cardHeight}px`;
      element.innerHTML = `<div class="card-slot empty-column is-cheat" aria-label="New column, for a King"><span class="new-column-label" aria-hidden="true">+</span></div>`;
      elements.tableau.append(element);
    }
  }

  function render() {
    clearHintOutlines();
    elements.score.textContent = String(score());
    elements.boardNewGame.hidden = !state.gameOver;
    elements.status.textContent = transientStatus ?? defaultStatus();
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderFoundations();
    renderCheats();
    renderTableau();
    // The flip plays once, on the render right after the card turns up.
    justFlippedId = null;
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const cardButton = (columnIndex, index) =>
      elements.tableau.querySelector(
        `.column-card[data-column="${columnIndex}"][data-index="${index}"]`,
      );
    // Cards going up come first, then moves onto another column (a column's bottom card
    // before one from the middle), and Kings into an empty column only when nothing else
    // can move. Which King is the player's call, so all that can move are outlined.
    const isBottom = ({ from, index }) => index === state.columns[from].up.length - 1;
    const order = ["up", "build", "empty"];
    const kingChoices = (place) => {
      const kings = state.columns.flatMap((column, from) =>
        column.up.flatMap((card, index) => (kingCanLeave(column, index) ? [{ card, from, index }] : [])),
      );
      const names = kings.map(({ card }) => shortName(card));
      return {
        message:
          kings.length === 1
            ? `move the ${names[0]} to ${place}.`
            : `move a King to ${place}: ${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}.`,
        from: () => kings.map(({ from, index }) => cardButton(from, index)),
        choices: true,
      };
    };
    const [move] = allMoves().sort(
      (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || isBottom(b) - isBottom(a),
    );
    if (move) {
      const card = state.columns[move.from].up[move.index];
      const from = () => [cardButton(move.from, move.index)];
      if (move.kind === "up") {
        return {
          message: `put the ${shortName(card)} up on its foundation.`,
          from,
          to: () => [elements.foundations.querySelector(`[data-foundation="${card.suit}"]`)],
        };
      }
      if (move.kind === "build") {
        const target = state.columns[move.to];
        return {
          message: `move the ${shortName(card)} onto the ${shortName(bottomCard(target))}.`,
          from,
          to: () => [cardButton(move.to, target.up.length - 1)],
        };
      }
      return {
        ...kingChoices("the empty column"),
        to: () => [elements.tableau.querySelector(`.column[data-column="${move.to}"] .empty-column`)],
      };
    }
    if (!canCheat()) return null;
    if (!cheatOpen()) {
      return {
        message: "no moves left. Tap Cheats to move a King to a new column.",
        from: () => [elements.cheats],
      };
    }
    return {
      ...kingChoices("the new column"),
      to: () => [elements.tableau.querySelector("[data-new-column] .empty-column")],
    };
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  /** Where a run picked up at this spot can be dropped, each with the element to aim at. */
  function dropTargets(columnIndex, index) {
    const moves = [...movesFor(columnIndex, index), ...kingColumnMoves(columnIndex, index)];
    const targets = moves.map((move) => ({
      move,
      element:
        move.kind === "up"
          ? elements.foundations.querySelector(`[data-foundation="${state.columns[columnIndex].up[index].suit}"]`)
          : elements.tableau.querySelector(`.column[data-column="${move.to}"]`),
    }));
    if (cheatOpen() && kingCanLeave(state.columns[columnIndex], index)) {
      targets.push({
        move: { kind: "cheat", from: columnIndex, index },
        element: elements.tableau.querySelector("[data-new-column]"),
      });
    }
    return targets.filter((target) => target.element);
  }

  function overlapArea(a, b) {
    const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return width > 0 && height > 0 ? width * height : 0;
  }

  /** The target the held card overlaps most, among these. */
  function mostOverlapped(targets, cardRect) {
    let best = null;
    let bestOverlap = 0;
    for (const target of targets) {
      const area = overlapArea(cardRect, target.rect);
      if (area > bestOverlap) {
        best = target;
        bestOverlap = area;
      }
    }
    return best;
  }

  /**
   * Where a drop is meant to go, read loosely (as in Pyramid). A foundation the held
   * card overlaps comes first. Then a column under the card's center, at any height:
   * long runs reach past the bottom of the screen, so a column is aimed at by its width
   * alone (to the middle of the gap on each side). Then the valid target the card
   * overlaps most, else the nearest one within reach of its center. With only one
   * valid target the reach is wider, since there's nothing else it could mean.
   */
  function intendedTarget(cardRect) {
    const targets = dragSession.targets.map((target) => ({
      ...target,
      rect: target.element.getBoundingClientRect(),
    }));
    if (!targets.length) return null;

    const foundation = mostOverlapped(
      targets.filter((target) => target.move.kind === "up"),
      cardRect,
    );
    if (foundation) return foundation;

    const centerX = cardRect.left + cardRect.width / 2;
    const centerY = cardRect.top + cardRect.height / 2;
    const halfGap = (parseFloat(window.getComputedStyle(elements.tableau).columnGap) || 0) / 2;
    const underCenter = targets.find(
      (target) =>
        target.move.kind !== "up" &&
        centerX >= target.rect.left - halfGap &&
        centerX < target.rect.right + halfGap,
    );
    if (underCenter) return underCenter;

    const best = mostOverlapped(targets, cardRect);
    if (best) return best;

    const reach = cardRect.width * (targets.length === 1 ? 2 : 1.25);
    let nearest = null;
    let nearestDistance = Infinity;
    for (const target of targets) {
      // Columns are tall: aim at the nearest point of the target, not its middle.
      const x = Math.max(target.rect.left, Math.min(centerX, target.rect.right));
      const y = Math.max(target.rect.top, Math.min(centerY, target.rect.bottom));
      const distance = Math.hypot(centerX - x, centerY - y);
      if (distance < nearestDistance) {
        nearest = target;
        nearestDistance = distance;
      }
    }
    return nearestDistance <= reach ? nearest : null;
  }

  /** Press on a face-up card: it may turn into a drag of it and everything below it. */
  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const button = event.target.closest(".column-card");
    if (!button) return;
    const columnIndex = Number(button.dataset.column);
    const index = Number(button.dataset.index);
    const cards = [...elements.tableau.querySelectorAll(`.column-card[data-column="${columnIndex}"]`)].filter(
      (element) => Number(element.dataset.index) >= index,
    );
    const rect = button.getBoundingClientRect();
    dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      columnIndex,
      index,
      cards,
      ghost: null,
      targets: dropTargets(columnIndex, index),
      over: null,
    };
    // Capture on the card itself: capturing on the tableau would retarget the tap's click there.
    button.setPointerCapture(event.pointerId);
  }

  function moveDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - dragSession.startX, event.clientY - dragSession.startY);
    if (!dragSession.ghost && distance < 7) return;

    event.preventDefault();
    if (!dragSession.ghost) {
      // The whole run travels together, keeping its fan.
      const ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      const firstTop = dragSession.cards[0].offsetTop;
      dragSession.cards.forEach((card) => {
        const copy = card.cloneNode(true);
        copy.removeAttribute("data-column");
        copy.style.top = `${card.offsetTop - firstTop}px`;
        ghost.append(copy);
        card.classList.add("drag-origin");
      });
      elements.board.append(ghost);
      document.body.classList.add("dragging");
      dragSession.ghost = ghost;
    }
    dragSession.ghost.style.left = `${event.clientX - dragSession.grabX}px`;
    dragSession.ghost.style.top = `${event.clientY - dragSession.grabY}px`;

    // Light up where the drop would land, so the outcome shows before letting go.
    const target = intendedTarget(dragSession.ghost.firstElementChild.getBoundingClientRect());
    const over = target?.element ?? null;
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
    dragSession.cards.forEach((card) => card.classList.remove("drag-origin"));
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
    const target = intendedTarget(dragSession.ghost.firstElementChild.getBoundingClientRect());
    const { columnIndex, index } = dragSession;
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();
    if (target) {
      applyMove(target.move);
      return;
    }
    // Dropped near nothing it can go on: say why, unless it went nowhere near a column.
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (hit?.closest(".column, .foundation") && !hit.closest(`.column[data-column="${columnIndex}"]`)) {
      const card = state.columns[columnIndex].up[index];
      setStatus(
        card.rank === KING
          ? "A King can only move into an empty column."
          : `The ${shortName(card)} can only go on the ${RANKS[card.rank + 1]}${SUITS[card.suit].symbol}, or up from the bottom of a column.`,
      );
      return;
    }
    render();
  }

  function cancelDrag(event) {
    if (dragSession?.pointerId === event.pointerId) cleanUpDrag();
  }

  elements.tableau.addEventListener("click", (event) => {
    if (Date.now() < suppressCardClickUntil) {
      event.stopPropagation();
      return;
    }
    const card = event.target.closest(".column-card");
    if (card) {
      tapCard(Number(card.dataset.column), Number(card.dataset.index));
      return;
    }
    if (event.target.closest(".down-pile")) {
      setStatus("Face-down cards turn up when the cards below them move away.");
    }
  });
  elements.tableau.addEventListener("pointerdown", startDrag);
  elements.cheats.addEventListener("click", requestCheat);
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  if (!restoreSavedGame()) startNewGame();
  // Rotating or resizing changes how wide the cards can be and how tight runs squeeze.
  let resizeFrame = 0;
  window.addEventListener("resize", () => {
    window.cancelAnimationFrame(resizeFrame);
    resizeFrame = window.requestAnimationFrame(() => {
      if (state && !dragSession) renderTableau();
    });
  });
})();
