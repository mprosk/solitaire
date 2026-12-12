import { SUITS, RANKS, createDeck, shuffle, cardMarkup, rankName } from "../lib/cards.js";
import { createGameShell, clone, clearHintOutlines } from "../lib/game-shell.js";

(() => {
  "use strict";

  const DEFAULT_STATUS = "Drag a card or stack to where it should go.";

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    waste: document.querySelector("#waste"),
    reserve: document.querySelector("#reserve"),
    foundations: document.querySelector("#foundations"),
    tableau: document.querySelector("#tableau"),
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
  let selection = null;
  let transientStatus = DEFAULT_STATUS;
  let dragSession = null;
  let suppressCardClickUntil = 0;
  let wasteLongPress = null;
  let wasteClickTimer = null;
  let wastePreviewOpenedAt = 0;

  const shell = createGameShell({
    slug: "hated-game",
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
      selection = null;
    },
    lossMessage: () =>
      `You finished with ${score()} of 52 cards in the up piles. Moves back out of those piles are not counted when detecting the end.`,
    lossTitle: "No moves remain",
    // An early win can leave a card or two to play, so the board stays worth a look.
    keepPlayingLabel: (won) => (won ? "Return to board" : "View board"),
    // Early wins leave cards out of the up piles but still count as a full clear.
    winScore: 52,
    onDeckPositionChange: render,
  });

  /** A saved game this version can put back on the board. */
  function isValidSave(saved) {
    return Boolean(
      saved?.state?.stock &&
      saved?.state?.tableau &&
      saved?.state?.foundations &&
      saved?.originalDeal
    );
  }

  function restoreSavedGame() {
    return shell.restoreSavedGame(isValidSave, (deal) => {
      ({ state, originalDeal, history } = deal);
      selection = null;
      transientStatus = DEFAULT_STATUS;
      render();
    });
  }

  function dealGame() {
    const deck = shuffle(createDeck());
    const draw = () => deck.pop();
    const firstThree = [draw(), draw(), draw()];
    const reserve = [draw(), draw(), draw()];
    const lastThree = [draw(), draw(), draw()];
    const seed = draw();
    const foundations = SUITS.map(() => []);
    foundations[seed.suit].push(seed);

    return {
      stock: deck,
      waste: [],
      reserve,
      tableau: [...firstThree, ...lastThree].map((card) => [card]),
      foundations,
      baseRank: seed.rank,
      gameOver: null,
      winDeclared: false,
    };
  }

  function startNewGame() {
    state = dealGame();
    originalDeal = clone(state);
    history = [];
    selection = null;
    transientStatus = DEFAULT_STATUS;
    shell.beginDeal();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    selection = null;
    transientStatus = DEFAULT_STATUS;
    shell.reopenDeal();
    render();
  }

  function buildStackedTestPile() {
    // Dev-only (?stacked=1): guarantee a 3-card legal tableau stack on pile 3
    // so drag layering can be tested without re-dealing for a lucky hand.
    // Only stock/waste/tableau cards are rearranged; reserve and foundations
    // are untouched so game invariants hold. Total card count is preserved.
    const pool = [...state.stock, ...state.waste, ...state.tableau.flat()];
    let triple = null;
    for (let a = 0; a < pool.length && !triple; a += 1) {
      for (let b = 0; b < pool.length && !triple; b += 1) {
        if (b === a || !canJoinTableau(pool[b], pool[a])) continue;
        for (let c = 0; c < pool.length && !triple; c += 1) {
          if (c === a || c === b || !canJoinTableau(pool[c], pool[b])) continue;
          triple = [pool[a], pool[b], pool[c]];
        }
      }
    }
    if (!triple) return false;
    const ids = new Set(triple.map((card) => card.id));
    state.stock = state.stock.filter((card) => !ids.has(card.id));
    state.waste = state.waste.filter((card) => !ids.has(card.id));
    const displaced = [];
    state.tableau = state.tableau.map((pile, index) => {
      if (index === 2) {
        displaced.push(...pile.filter((card) => !ids.has(card.id)));
        return triple;
      }
      const kept = pile.filter((card) => !ids.has(card.id));
      displaced.push(...pile.filter((card) => ids.has(card.id)));
      return kept;
    });
    state.stock.push(...displaced);
    transientStatus = "Test stack on pile 3 — drag its bottom card.";
    render();
    return true;
  }

  function undo() {
    const previous = history.pop();
    if (!previous) {
      setStatus("There is nothing to undo.");
      return;
    }

    state = previous;
    selection = null;
    transientStatus = DEFAULT_STATUS;
    shell.reopenDeal();
    render();
  }

  function rankBelow(rank) {
    return (rank + 12) % RANKS.length;
  }

  function rankAbove(rank) {
    return (rank + 1) % RANKS.length;
  }

  function isRed(card) {
    return SUITS[card.suit].color === "red";
  }

  function canJoinTableau(card, destinationCard) {
    return rankBelow(destinationCard.rank) === card.rank && isRed(card) !== isRed(destinationCard);
  }

  function canJoinFoundation(card, foundationIndex) {
    if (card.suit !== foundationIndex) return false;
    const pile = state.foundations[foundationIndex];
    if (pile.length === 0) return card.rank === state.baseRank;
    return rankAbove(pile[pile.length - 1].rank) === card.rank;
  }

  function score() {
    return state.foundations.reduce((total, pile) => total + pile.length, 0);
  }

  function setButtonCard(button, card, options = {}) {
    const { selected = false, count = 0 } = options;
    button.className = `card-slot${selected ? " selected" : ""}`;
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

    const wasteCard = state.waste[state.waste.length - 1];
    setButtonCard(elements.waste, wasteCard, {
      selected: selection?.type === "waste",
      count: state.waste.length,
    });
  }

  function renderFoundations() {
    elements.foundations.innerHTML = "";
    state.foundations.forEach((pile, index) => {
      const button = document.createElement("button");
      const card = pile[pile.length - 1];
      button.type = "button";
      button.dataset.foundation = String(index);
      button.dataset.suit = SUITS[index].symbol;
      setButtonCard(button, card, {
        selected: selection?.type === "foundation" && selection.index === index,
        count: pile.length,
      });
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

  function renderTableau() {
    elements.tableau.innerHTML = "";
    const cardWidth = elements.stock.getBoundingClientRect().width;
    const overlap = window.matchMedia("(max-width: 620px)").matches
      ? Math.max(cardWidth * 0.62, 25)
      : Math.max(cardWidth * 0.4, 21);

    state.tableau.forEach((pile, pileIndex) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tableau-pile";
      button.dataset.tableau = String(pileIndex);
      button.disabled = Boolean(state.gameOver);
      if (selection?.type === "tableau" && selection.index === pileIndex) {
        button.classList.add("selected");
      }

      pile.forEach((card, cardIndex) => {
        button.insertAdjacentHTML("beforeend", cardMarkup(card));
        const cardElement = button.lastElementChild;
        cardElement.style.top = `${cardIndex * overlap}px`;
        cardElement.style.zIndex = String(cardIndex + 1);
      });

      const pileHeight = Math.max(
        cardWidth * 1.4 * 2.15,
        cardWidth * 1.4 + Math.max(0, pile.length - 1) * overlap,
      );
      button.style.height = `${pileHeight}px`;
      button.setAttribute(
        "aria-label",
        pile.length
          ? `Stack ${pileIndex + 1}, ${pile.length} cards, ${pile[0].label} through ${pile[pile.length - 1].label}`
          : `Empty stack ${pileIndex + 1}`,
      );
      elements.tableau.append(button);
    });
  }

  function renderReserve() {
    const cards = state.reserve;
    const topCard = cards[cards.length - 1];
    const revealHidden = state.gameOver === "loss" && cards.length > 1;

    if (revealHidden) {
      elements.reserve.className = "card-slot reserve reserve--revealed";
      elements.reserve.innerHTML = "";
      elements.reserve.disabled = true;

      // Sideways cards are rotated 90°; fan along local X so they spread downward
      // on screen. ~10% overlap ⇒ step 90% of card width (the visual short side).
      const cardWidth = elements.stock.getBoundingClientRect().width || 60;
      const fanStep = cardWidth * 0.9;

      cards.forEach((card, index) => {
        const isTop = index === cards.length - 1;
        elements.reserve.insertAdjacentHTML(
          "beforeend",
          cardMarkup(card, isTop ? "" : "reserve-under-card"),
        );
        const cardElement = elements.reserve.lastElementChild;
        // Index 0 (buried) stays put; exposed top card steps downward.
        cardElement.style.setProperty("--reserve-fan-offset", `${index * fanStep}px`);
        cardElement.style.zIndex = String(index + 1);
      });
      elements.reserve.setAttribute(
        "aria-label",
        `Sideways pile revealed: ${cards.map((card) => card.label).join(", ")}`,
      );
      return;
    }

    setButtonCard(elements.reserve, topCard, {
      selected: selection?.type === "reserve",
      count: cards.length,
    });
    elements.reserve.classList.add("reserve");
    if (topCard) {
      elements.reserve.setAttribute(
        "aria-label",
        `${topCard.label}, ${cards.length} cards in sideways pile`,
      );
    } else {
      elements.reserve.setAttribute("aria-label", "Empty sideways pile");
    }
  }

  function render() {
    clearHintOutlines();
    const currentScore = score();
    elements.score.textContent = String(currentScore);
    elements.boardNewGame.hidden = !(state.gameOver || state.winDeclared);
    elements.status.textContent = state.gameOver
      ? state.gameOver === "win"
        ? "You won the deal."
        : "No scoring moves remain."
      : transientStatus;
    elements.undo.disabled = history.length === 0;
    elements.hint.disabled = Boolean(state.gameOver);
    renderStock();
    renderFoundations();
    renderTableau();
    renderReserve();
    shell.persistGame();
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    const tableau = state.tableau;
    const top = (pile) => pile[pile.length - 1];
    const foundation = (suit) => elements.foundations.querySelector(`[data-foundation="${suit}"]`);
    const pileButton = (index) => elements.tableau.querySelector(`[data-tableau="${index}"]`);
    const endCard = (index) => pileButton(index)?.lastElementChild;
    const goUp = (card, from) => ({
      message: `put the ${card.label} up.`,
      from: () => [from()],
      to: () => [foundation(card.suit)],
    });

    const reserveCard = top(state.reserve);
    if (reserveCard && canJoinFoundation(reserveCard, reserveCard.suit)) {
      return goUp(reserveCard, () => elements.reserve);
    }
    for (let index = 0; index < tableau.length; index += 1) {
      const card = top(tableau[index]);
      if (card && canJoinFoundation(card, card.suit)) return goUp(card, () => endCard(index));
    }
    const wasteCard = top(state.waste);
    if (wasteCard) {
      if (canJoinFoundation(wasteCard, wasteCard.suit)) return goUp(wasteCard, () => elements.waste);
      const empty = tableau.findIndex((pile) => !pile.length);
      if (empty !== -1) {
        return {
          message: `fill the empty stack with the ${wasteCard.label}.`,
          from: () => [elements.waste],
          to: () => [pileButton(empty)],
        };
      }
      const join = tableau.findIndex((pile) => pile.length && canJoinTableau(wasteCard, top(pile)));
      if (join !== -1) {
        return {
          message: `move the ${wasteCard.label} onto the ${top(tableau[join]).label}.`,
          from: () => [elements.waste],
          to: () => [endCard(join)],
        };
      }
    }

    // Stack moves: a whole stack, or an end card into an empty stack or onto another.
    // Rank 1 makes progress, rank 2 only frees or fills a stack, rank 3 only shuffles.
    const stackMoves = [];
    for (let from = 0; from < tableau.length; from += 1) {
      const source = tableau[from];
      if (!source.length) continue;
      for (let to = 0; to < tableau.length; to += 1) {
        const destination = tableau[to];
        if (from === to) continue;
        if (!destination.length) {
          if (source.length > 1) {
            stackMoves.push({
              rank: 2,
              from,
              to,
              whole: false,
              message: `drag the ${top(source).label} into the empty stack.`,
            });
          }
          continue;
        }
        if (canJoinTableau(source[0], top(destination))) {
          stackMoves.push({
            rank: source.length > 1 ? 1 : 2,
            from,
            to,
            whole: true,
            message:
              source.length > 1
                ? `move the stack starting with the ${source[0].label} onto the ${top(destination).label}.`
                : `move the ${source[0].label} onto the ${top(destination).label}.`,
          });
        } else if (source.length > 1 && canJoinTableau(top(source), top(destination))) {
          const uncovered = source[source.length - 2];
          stackMoves.push({
            rank: canJoinFoundation(uncovered, uncovered.suit) ? 1 : 3,
            from,
            to,
            whole: false,
            message: `drag the ${top(source).label} onto the ${top(destination).label}.`,
          });
        }
      }
    }
    // Following hints shouldn't go in circles: pass over moves back to an earlier position.
    const seen = new Set(history.map((past) => JSON.stringify(past)));
    const goesBack = (move) => {
      const next = clone(state);
      const moving = move.whole ? next.tableau[move.from].splice(0) : [next.tableau[move.from].pop()];
      next.tableau[move.to].push(...moving);
      return seen.has(JSON.stringify(next));
    };
    const asHint = (move) => ({
      message: move.message,
      from: () => [move.whole ? pileButton(move.from) : endCard(move.from)],
      to: () => [tableau[move.to].length ? endCard(move.to) : pileButton(move.to)],
    });
    // Any real move beats turning the deck, which is nearly always possible.
    const fresh = stackMoves.filter((move) => !goesBack(move)).sort((a, b) => a.rank - b.rank);
    if (fresh[0]) return asHint(fresh[0]);
    if (state.stock.length) return { message: "turn a card from the deck.", from: () => [elements.stock] };
    // Last resorts: an up-pile card back down onto a stack, then a move back.
    for (let suit = 0; suit < state.foundations.length; suit += 1) {
      const card = top(state.foundations[suit]);
      if (!card) continue;
      const to = tableau.findIndex((pile, index) => {
        if (!pile.length || !canJoinTableau(card, top(pile))) return false;
        const next = clone(state);
        next.tableau[index].push(next.foundations[suit].pop());
        return !seen.has(JSON.stringify(next));
      });
      if (to === -1) continue;
      return {
        message: `move the ${card.label} back down onto the ${top(tableau[to]).label}.`,
        from: () => [foundation(suit)],
        to: () => [endCard(to)],
      };
    }
    return stackMoves[0] ? asHint(stackMoves[0]) : null;
  }

  function setStatus(message) {
    transientStatus = message;
    render();
  }

  function select(source) {
    if (state.gameOver) return;
    if (selection?.type === source.type && selection?.index === source.index) {
      selection = null;
      transientStatus = DEFAULT_STATUS;
    } else {
      selection = source;
      transientStatus = "Now select a destination.";
    }
    render();
  }

  function sourceCardForTableau(source) {
    if (source.type === "tableau") return state.tableau[source.index][0];
    if (source.type === "reserve") return state.reserve[state.reserve.length - 1];
    if (source.type === "waste") return state.waste[state.waste.length - 1];
    if (source.type === "foundation") {
      const pile = state.foundations[source.index];
      return pile[pile.length - 1];
    }
    return null;
  }

  function sourceCardForFoundation(source) {
    if (source.type === "tableau") {
      const pile = state.tableau[source.index];
      return pile[pile.length - 1];
    }
    if (source.type === "waste") return state.waste[state.waste.length - 1];
    if (source.type === "reserve") return state.reserve[state.reserve.length - 1];
    return null;
  }

  function removeSingleSourceCard(source) {
    if (source.type === "reserve") return state.reserve.pop();
    if (source.type === "waste") return state.waste.pop();
    if (source.type === "foundation") return state.foundations[source.index].pop();
    return null;
  }

  function tryMoveToTableau(destinationIndex, options = {}) {
    if (!selection) return false;
    if (selection.type === "reserve") {
      setStatus("The sideways pile can only play into an up pile.");
      return true;
    }
    if (selection.type === "tableau" && selection.index === destinationIndex) {
      selection = null;
      transientStatus = DEFAULT_STATUS;
      render();
      return true;
    }

    const destination = state.tableau[destinationIndex];

    if (selection.type === "tableau") {
      const sourcePile = state.tableau[selection.index];
      if (!sourcePile.length) return false;

      const moveSingleCard = Boolean(shell.options.singleCard);
      const card = moveSingleCard ? sourcePile[sourcePile.length - 1] : sourcePile[0];

      if (destination.length === 0) {
        // Empty slots may be filled from the waste, or by the end card of a
        // stack — not by dropping a whole multi-card stack.
        if (!moveSingleCard && sourcePile.length > 1) {
          setStatus("Move only the end card of a stack into an empty slot, or fill it from the revealed pile.");
          return true;
        }
      } else if (!canJoinTableau(card, destination[destination.length - 1])) {
        setStatus("Those cards do not join in immediate descending, alternating-color order.");
        return true;
      }

      shell.saveHistory();
      if (moveSingleCard) {
        destination.push(sourcePile.pop());
      } else {
        destination.push(...sourcePile);
        state.tableau[selection.index] = [];
      }
      finishMove();
      return true;
    }

    const card = sourceCardForTableau(selection);
    if (!card) return false;

    if (destination.length === 0) {
      if (selection.type !== "waste") {
        setStatus("Only the end card of a stack or the revealed deck card can fill an empty slot.");
        return true;
      }
    } else if (!canJoinTableau(card, destination[destination.length - 1])) {
      setStatus("Those cards do not join in immediate descending, alternating-color order.");
      return true;
    }

    shell.saveHistory();
    state.tableau[destinationIndex].push(removeSingleSourceCard(selection));
    finishMove();
    return true;
  }

  function tryMoveToFoundation(destinationIndex) {
    if (!selection) return false;
    if (!["tableau", "waste", "reserve"].includes(selection.type)) {
      setStatus("That card cannot move to an up pile.");
      return true;
    }

    const card = sourceCardForFoundation(selection);
    if (!card || !canJoinFoundation(card, destinationIndex)) {
      setStatus("That card is not the next rank in this suit.");
      return true;
    }

    shell.saveHistory();
    if (selection.type === "tableau") {
      state.foundations[destinationIndex].push(state.tableau[selection.index].pop());
    } else if (selection.type === "reserve") {
      state.foundations[destinationIndex].push(state.reserve.pop());
    } else {
      state.foundations[destinationIndex].push(state.waste.pop());
    }
    finishMove();
    return true;
  }

  function finishMove() {
    selection = null;
    transientStatus = DEFAULT_STATUS;
    evaluateGame();
    render();
  }

  function drawStock() {
    if (state.gameOver) return;
    selection = null;
    if (state.stock.length === 0) {
      setStatus("The deck is empty. There is no second pass.");
      return;
    }
    const emptyIndex = state.tableau.findIndex((pile) => pile.length === 0);
    if (emptyIndex !== -1) {
      if (state.waste.length > 0) {
        setStatus("Fill every empty stack from the revealed pile before turning another card.");
        return;
      }

      shell.saveHistory();
      state.tableau[emptyIndex].push(state.stock.pop());
      transientStatus = "The top deck card filled the empty stack.";
      evaluateGame();
      render();
      return;
    }

    shell.saveHistory();
    state.waste.push(state.stock.pop());
    transientStatus = DEFAULT_STATUS;
    evaluateGame();
    render();
  }

  function hasProductiveMove() {
    const emptyIndex = state.tableau.findIndex((pile) => pile.length === 0);
    if (state.stock.length > 0 && emptyIndex === -1) return true;

    const wasteCard = state.waste[state.waste.length - 1];
    if (wasteCard) {
      if (emptyIndex !== -1) return true;
      if (
        state.tableau.some(
          (pile) => pile.length && canJoinTableau(wasteCard, pile[pile.length - 1]),
        )
      ) {
        return true;
      }
      if (canJoinFoundation(wasteCard, wasteCard.suit)) return true;
    }

    const reserveCard = state.reserve[state.reserve.length - 1];
    if (reserveCard && canJoinFoundation(reserveCard, reserveCard.suit)) {
      return true;
    }
    for (let sourceIndex = 0; sourceIndex < state.tableau.length; sourceIndex += 1) {
      const source = state.tableau[sourceIndex];
      if (!source.length) continue;
      if (canJoinFoundation(source[source.length - 1], source[source.length - 1].suit)) {
        return true;
      }
      for (
        let destinationIndex = 0;
        destinationIndex < state.tableau.length;
        destinationIndex += 1
      ) {
        if (sourceIndex === destinationIndex) continue;
        const destination = state.tableau[destinationIndex];
        if (!destination.length) {
          // End card may fill an empty slot. A lone card only relocates the
          // hole; peeling from a multi-card stack is real progress.
          if (source.length > 1) return true;
          continue;
        }
        const exposed = destination[destination.length - 1];
        // Whole-stack moves empty a column and count as progress.
        if (canJoinTableau(source[0], exposed)) return true;
        // Bottom-card peels are reversible tableau shuffles; only count them
        // when they uncover a card that can play to an up pile.
        if (
          source.length > 1 &&
          canJoinTableau(source[source.length - 1], exposed) &&
          canJoinFoundation(source[source.length - 2], source[source.length - 2].suit)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function evaluateGame() {
    const fullyCleared = score() === 52;
    const earlyWin =
      state.stock.length === 0 && state.waste.length <= 1 && state.reserve.length <= 1;

    if (fullyCleared) {
      state.gameOver = "win";
    }

    if ((fullyCleared || earlyWin) && !state.winDeclared) {
      state.winDeclared = true;
      void shell.submitDealOutcome("win");
      shell.showResult("win");
    }

    if (fullyCleared || earlyWin) {
      return;
    }

    if (!state.winDeclared && state.stock.length === 0 && !hasProductiveMove()) {
      shell.reachDeadEnd();
    }
  }

  function showWasteStack() {
    if (!state.waste.length) return;
    const wasteRect = elements.waste.getBoundingClientRect();
    const overlap = window.matchMedia("(max-width: 620px)").matches
      ? Math.max(wasteRect.width * 0.62, 25)
      : Math.max(wasteRect.width * 0.4, 21);
    // Cap entry travel so late-game piles don't animate thousands of px.
    const maxEntry = Math.min(overlap * 6, 120);

    elements.wastePreview.style.setProperty("--waste-left", `${wasteRect.left}px`);
    elements.wastePreview.style.setProperty("--waste-top", `${wasteRect.top}px`);
    elements.wasteCards.replaceChildren();
    elements.wastePreview.hidden = false;
    wastePreviewOpenedAt = Date.now();

    // Paint the solid overlay first, then mount cards on the next frame.
    requestAnimationFrame(() => {
      if (elements.wastePreview.hidden) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const fragment = document.createDocumentFragment();
      state.waste.forEach((card, index) => {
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

  function closeWasteStack() {
    elements.wastePreview.hidden = true;
  }

  function cancelWasteLongPress() {
    if (!wasteLongPress) return;
    window.clearTimeout(wasteLongPress.timer);
    wasteLongPress = null;
  }

  function cancelWasteClick() {
    if (!wasteClickTimer) return;
    window.clearTimeout(wasteClickTimer);
    wasteClickTimer = null;
  }

  function startWasteLongPress(event) {
    if (state.gameOver || !state.waste.length || event.button !== 0) return;
    cancelWasteLongPress();
    const pointerId = event.pointerId;
    wasteLongPress = {
      pointerId,
      timer: window.setTimeout(() => {
        if (!wasteLongPress || wasteLongPress.pointerId !== pointerId) return;
        suppressCardClickUntil = Date.now() + 500;
        if (dragSession?.pointerId === pointerId) cleanUpDrag();
        wasteLongPress = null;
        showWasteStack();
      }, 550),
    };
  }

  function sourceFromElement(element) {
    const tableau = element.closest("[data-tableau]");
    if (tableau) {
      const index = Number(tableau.dataset.tableau);
      return state.tableau[index].length ? { type: "tableau", index } : null;
    }

    const foundation = element.closest("[data-foundation]");
    if (foundation) {
      const index = Number(foundation.dataset.foundation);
      return state.foundations[index].length ? { type: "foundation", index } : null;
    }

    if (element.closest("#waste") && state.waste.length) return { type: "waste" };
    if (element.closest("#reserve") && state.reserve.length) return { type: "reserve" };
    return null;
  }

  function dragOriginElement(element) {
    return (
      element.closest("[data-tableau]") ||
      element.closest("[data-foundation]") ||
      element.closest("#waste") ||
      element.closest("#reserve")
    );
  }

  // Tableau cards receive pointer events; map a point to the card whose
  // visible overlap band it lands in. Returns null outside the cards.
  function tableauCardAtPoint(pileButton, clientX, clientY) {
    const cards = [...pileButton.querySelectorAll(":scope > .playing-card")];
    if (!cards.length) return null;

    const pileRect = pileButton.getBoundingClientRect();
    const y = clientY - pileRect.top;
    const x = clientX - pileRect.left;
    if (x < -4 || x > pileRect.width + 4) return null;
    if (y < 0) return null;
    const lastCard = cards[cards.length - 1];
    const cardsBottom = lastCard.offsetTop + lastCard.offsetHeight;
    if (y > cardsBottom) return null;

    const overlap =
      cards.length > 1
        ? Math.max(lastCard.offsetTop - cards[cards.length - 2].offsetTop, 1)
        : cards[0].offsetHeight;

    let index = Math.floor(y / overlap);
    if (index < 0) index = 0;
    if (index >= cards.length) index = cards.length - 1;

    return {
      element: cards[index],
      index,
      isBottom: index === cards.length - 1,
    };
  }

  function positionDragGhost(event) {
    if (!dragSession?.ghost) return;
    dragSession.ghost.style.left = `${event.clientX - dragSession.ghost.offsetWidth / 2}px`;
    dragSession.ghost.style.top = `${event.clientY - 24}px`;
  }

  function startDrag(event) {
    if (state.gameOver || event.button !== 0) return;
    const source = sourceFromElement(event.target);
    const origin = dragOriginElement(event.target);
    if (!source || !origin) return;

    let grabbedCard = event.target.closest(".playing-card");
    let grabbedBottomCard = false;
    let tableauCount = 0;
    if (source.type === "tableau") {
      const cards = [...origin.querySelectorAll(":scope > .playing-card")];
      tableauCount = cards.length;
      if (grabbedCard && cards.includes(grabbedCard)) {
        grabbedBottomCard = grabbedCard === cards[cards.length - 1];
      } else {
        const hit = tableauCardAtPoint(origin, event.clientX, event.clientY);
        if (hit) {
          grabbedCard = hit.element;
          grabbedBottomCard = hit.isBottom;
        }
      }
    }

    dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      source,
      origin,
      grabbedCard,
      grabbedBottomCard,
      tableauCount,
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
    if (distance >= 7) cancelWasteLongPress();
    if (!dragSession.ghost && distance < 7) return;

    event.preventDefault();
    if (!dragSession.ghost) {
      // Fake (opaque) wash only when peeling the exposed card off a
      // multi-card stack. A lone card or a whole stack uses real
      // translucency on the origin pile — nothing sits above to ghost through.
      const singleFromMulti =
        Boolean(dragSession.grabbedBottomCard && dragSession.grabbedCard) &&
        dragSession.tableauCount > 1;
      const ghost = (
        singleFromMulti ? dragSession.grabbedCard : dragSession.origin
      ).cloneNode(true);
      ghost.removeAttribute("id");
      ghost
        .querySelectorAll(".pile-count, .reserve-under-card")
        .forEach((decoration) => decoration.remove());
      ghost.classList.remove("selected", "drag-origin");
      ghost.classList.add("drag-ghost");
      ghost.style.width = `${dragSession.origin.offsetWidth}px`;
      ghost.style.top = "";
      ghost.style.left = "";
      document.body.append(ghost);
      if (
        Boolean(dragSession.grabbedBottomCard && dragSession.grabbedCard) &&
        dragSession.tableauCount > 1
      ) {
        dragSession.grabbedCard.classList.add("drag-origin");
      } else {
        dragSession.origin.classList.add("drag-origin");
      }
      document.body.classList.add("dragging");
      dragSession.ghost = ghost;
    }
    positionDragGhost(event);
  }

  function cleanUpDrag() {
    if (!dragSession) return;
    dragSession.ghost?.remove();
    dragSession.grabbedCard?.classList.remove("drag-origin");
    dragSession.origin.classList.remove("drag-origin");
    document.body.classList.remove("dragging");
    dragSession = null;
  }

  function pointDistance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function rectCenter(rect) {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  // Exposed card for a tableau pile, or the empty-slot card area at the top.
  function tableauDropAnchor(pileButton) {
    const cards = pileButton.querySelectorAll(":scope > .playing-card");
    if (cards.length) {
      return cards[cards.length - 1].getBoundingClientRect();
    }
    const rect = pileButton.getBoundingClientRect();
    const height = Math.min(rect.height, elements.stock.getBoundingClientRect().height || rect.width * 1.4);
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height,
      right: rect.left + rect.width,
      bottom: rect.top + height,
    };
  }

  function cardMovingToTableau(source, options = {}) {
    if (source.type === "reserve") return null;
    if (source.type === "tableau") {
      const pile = state.tableau[source.index];
      if (!pile.length) return null;
      return shell.options.singleCard ? pile[pile.length - 1] : pile[0];
    }
    return sourceCardForTableau(source);
  }

  function canDropOnTableau(source, destinationIndex, options = {}) {
    if (source.type === "reserve") return false;
    if (source.type === "tableau" && source.index === destinationIndex) return false;
    const card = cardMovingToTableau(source, options);
    if (!card) return false;
    const destination = state.tableau[destinationIndex];
    if (destination.length === 0) {
      if (source.type === "waste") return true;
      if (source.type !== "tableau") return false;
      const pile = state.tableau[source.index];
      // End card drag, or a lone card (the end by definition).
      return Boolean(shell.options.singleCard) || pile.length === 1;
    }
    return canJoinTableau(card, destination[destination.length - 1]);
  }

  function canDropOnFoundation(source, destinationIndex) {
    if (!["tableau", "waste", "reserve"].includes(source.type)) return false;
    const card = sourceCardForFoundation(source);
    return Boolean(card && canJoinFoundation(card, destinationIndex));
  }

  // Targets whose horizontal center lies on the dragged side of the origin
  // column's center — never the opposite side, even if nearer.
  function isOnDragSide(targetRect, originRect, side) {
    const targetMidX = targetRect.left + targetRect.width / 2;
    const originMidX = originRect.left + originRect.width / 2;
    return side === "right" ? targetMidX > originMidX : targetMidX < originMidX;
  }

  function tableauTopEdge() {
    let top = Infinity;
    elements.tableau.querySelectorAll("[data-tableau]").forEach((pileButton) => {
      top = Math.min(top, pileButton.getBoundingClientRect().top);
    });
    return top;
  }

  // Midpoint above the tableau top ⇒ more than half the card is above that edge.
  function isAimingAtFoundations(midpoint) {
    const top = tableauTopEdge();
    return Number.isFinite(top) && midpoint.y < top;
  }

  function findNearestLegalFoundation(source, midpoint) {
    let best = null;
    elements.foundations.querySelectorAll("[data-foundation]").forEach((slot) => {
      const index = Number(slot.dataset.foundation);
      if (!canDropOnFoundation(source, index)) return;
      const dist = pointDistance(midpoint, rectCenter(slot.getBoundingClientRect()));
      if (!best || dist < best.dist) {
        best = { type: "foundation", index, dist };
      }
    });
    return best;
  }

  function findNearestLegalTableau(source, midpoint, originRect, side, options = {}) {
    let best = null;
    elements.tableau.querySelectorAll("[data-tableau]").forEach((pileButton) => {
      const index = Number(pileButton.dataset.tableau);
      if (!canDropOnTableau(source, index, options)) return;
      const anchor = tableauDropAnchor(pileButton);
      // Side filter is for tableau-to-tableau only; waste/foundation ignore it.
      if (side && !isOnDragSide(anchor, originRect, side)) return;
      const dist = pointDistance(midpoint, rectCenter(anchor));
      if (!best || dist < best.dist) {
        best = { type: "tableau", index, dist };
      }
    });
    return best;
  }

  function hasLeftOriginSlot(midpoint, originRect) {
    return (
      midpoint.x < originRect.left ||
      midpoint.x > originRect.right ||
      midpoint.y < originRect.top ||
      midpoint.y > originRect.bottom
    );
  }

  function finishDrag(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) return;
    cancelWasteLongPress();
    if (!dragSession.ghost) {
      cleanUpDrag();
      transientStatus = DEFAULT_STATUS;
      elements.status.textContent = DEFAULT_STATUS;
      return;
    }

    const source = dragSession.source;
    const moveSingleCard = Boolean(dragSession.grabbedBottomCard);
    const originRect = dragSession.origin.getBoundingClientRect();
    const ghostRect = dragSession.ghost.getBoundingClientRect();
    const midpoint = {
      x: ghostRect.left + ghostRect.width / 2,
      y: ghostRect.top + ghostRect.height / 2,
    };
    suppressCardClickUntil = Date.now() + 250;
    cleanUpDrag();

    selection = source;
    let target = null;

    // Above the tableau: foundations ignore the side rule and beat tableau plays.
    if (isAimingAtFoundations(midpoint)) {
      target = findNearestLegalFoundation(source, midpoint);
    }

    if (!target) {
      const fromTableau = source.type === "tableau";
      if (fromTableau) {
        // Tableau: midpoint must clear the origin column left or right; only
        // consider targets on that side so opposite-side plays never auto-snap.
        const side =
          midpoint.x < originRect.left ? "left" : midpoint.x > originRect.right ? "right" : null;
        if (!side) {
          selection = null;
          transientStatus = DEFAULT_STATUS;
          elements.status.textContent = DEFAULT_STATUS;
          render();
          return;
        }
        target = findNearestLegalTableau(source, midpoint, originRect, side, {
          singleCard: moveSingleCard,
        });
      } else {
        // Waste / foundation / reserve: leaving the slot in any direction
        // (including down onto the tableau) is enough; nearest legal wins.
        if (!hasLeftOriginSlot(midpoint, originRect)) {
          selection = null;
          transientStatus = DEFAULT_STATUS;
          elements.status.textContent = DEFAULT_STATUS;
          render();
          return;
        }
        target = findNearestLegalTableau(source, midpoint, originRect, null, {
          singleCard: moveSingleCard,
        });
      }
    }

    if (!target) {
      selection = null;
      setStatus("That card or stack cannot be placed there.");
      return;
    }

    if (target.type === "tableau") {
      tryMoveToTableau(target.index, { singleCard: moveSingleCard });
    } else {
      tryMoveToFoundation(target.index);
    }

    if (selection) {
      selection = null;
      render();
    }
  }

  function cancelDrag(event) {
    cancelWasteLongPress();
    if (dragSession?.pointerId === event.pointerId) cleanUpDrag();
  }

  function moveSourceToFoundation(source) {
    if (state.gameOver) return;
    const card = sourceCardForFoundation(source);
    if (!card || !canJoinFoundation(card, card.suit)) {
      setStatus("That card is not ready to move to an up pile.");
      return;
    }
    selection = source;
    tryMoveToFoundation(card.suit);
  }

  function moveWasteOnDoubleClick() {
    if (state.gameOver || !state.waste.length) return;
    const source = { type: "waste" };
    const card = sourceCardForFoundation(source);
    if (card && canJoinFoundation(card, card.suit)) {
      selection = source;
      tryMoveToFoundation(card.suit);
      return;
    }

    const emptyIndex = state.tableau.findIndex((pile) => pile.length === 0);
    if (emptyIndex !== -1) {
      selection = source;
      tryMoveToTableau(emptyIndex);
      return;
    }

    setStatus("That card has no automatic destination.");
  }

  elements.stock.addEventListener("click", drawStock);
  elements.waste.addEventListener("click", (event) => {
    if (Date.now() < suppressCardClickUntil) {
      event.stopPropagation();
      return;
    }
    if (state.gameOver || !state.waste.length) return;
    if (event.target.closest(".pile-count")) {
      cancelWasteClick();
      showWasteStack();
      return;
    }
    cancelWasteClick();
    if (event.detail > 1) return;
    wasteClickTimer = window.setTimeout(() => {
      wasteClickTimer = null;
      if (state.gameOver || !state.waste.length) return;
      const emptyIndex = state.tableau.findIndex((pile) => pile.length === 0);
      if (emptyIndex === -1) {
        transientStatus = DEFAULT_STATUS;
        elements.status.textContent = DEFAULT_STATUS;
        return;
      }
      selection = { type: "waste" };
      tryMoveToTableau(emptyIndex);
    }, 300);
  });
  elements.waste.addEventListener("dblclick", () => {
    cancelWasteClick();
    if (Date.now() < suppressCardClickUntil || state.gameOver || !state.waste.length) return;
    moveWasteOnDoubleClick();
  });
  elements.waste.addEventListener("pointerdown", startWasteLongPress);
  elements.waste.addEventListener("contextmenu", (event) => event.preventDefault());
  [elements.waste, elements.reserve, elements.tableau, elements.foundations].forEach(
    (element) => element.addEventListener("pointerdown", startDrag),
  );
  elements.tableau.addEventListener("dblclick", (event) => {
    const pile = event.target.closest("[data-tableau]");
    if (!pile) return;
    moveSourceToFoundation({ type: "tableau", index: Number(pile.dataset.tableau) });
  });
  elements.reserve.addEventListener("dblclick", () => {
    moveSourceToFoundation({ type: "reserve" });
  });
  document.addEventListener("pointermove", moveDrag, { passive: false });
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", cancelDrag);

  elements.wastePreview.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeWasteStack();
  });
  document.addEventListener("click", () => {
    if (
      !elements.wastePreview.hidden &&
      Date.now() - wastePreviewOpenedAt > 150
    ) {
      closeWasteStack();
    }
  });

  window.addEventListener("resize", render);

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  const queryParams = new URLSearchParams(window.location.search);
  if (queryParams.has("stacked")) {
    // Deterministic visual-test deal; bypasses the session restore so every
    // reload lands on the same testable board.
    startNewGame();
    // Never send dev deals to the leaderboard (flag survives restart + restore).
    state.devDeal = true;
    originalDeal.devDeal = true;
    buildStackedTestPile();
  } else if (!restoreSavedGame()) startNewGame();
})();
