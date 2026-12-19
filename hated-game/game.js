(() => {
  "use strict";

  /**
   * A random v4 UUID for each deal's result. randomUUID only exists on secure pages
   * (HTTPS or localhost), so a phone testing over the LAN builds one from
   * getRandomValues, which works everywhere.
   */
  function newResultId() {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  const SUITS = [
    { symbol: "♠", name: "spades", color: "black" },
    { symbol: "♥", name: "hearts", color: "red" },
    { symbol: "♣", name: "clubs", color: "black" },
    { symbol: "♦", name: "diamonds", color: "red" },
  ];
  const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const DEFAULT_STATUS = "Drag a card or stack to where it should go.";
  const VERSION = "v2.23";
  const GAME_SLUG = "hated-game";
  const STORAGE_KEY = "hated-game:save-v1";
  const OPTIONS_KEY = "hated-game:options-v1";
  const DECK_POSITIONS = ["upper-left", "upper-right", "lower-left", "lower-right"];
  const DEFAULT_OPTIONS = { deckPosition: "upper-left", alertOnGameOver: true };

  const elements = {
    board: document.querySelector("main"),
    score: document.querySelector("#score"),
    stock: document.querySelector("#stock"),
    waste: document.querySelector("#waste"),
    reserve: document.querySelector("#reserve"),
    foundations: document.querySelector("#foundations"),
    tableau: document.querySelector("#tableau"),
    status: document.querySelector("#status"),
    menu: document.querySelector("#menu-drawer"),
    menuBackdrop: document.querySelector("#menu-backdrop"),
    menuButton: document.querySelector("#menu-button"),
    rules: document.querySelector("#rules-dialog"),
    options: document.querySelector("#options-dialog"),
    alertOnGameOver: document.querySelector("#alert-on-game-over"),
    wastePreview: document.querySelector("#waste-preview"),
    wasteCards: document.querySelector("#waste-cards"),
    result: document.querySelector("#result-dialog"),
    resultSymbol: document.querySelector("#result-symbol"),
    resultTitle: document.querySelector("#result-title"),
    resultMessage: document.querySelector("#result-message"),
    resultActions: document.querySelector(".result-actions"),
    resultNewGame: document.querySelector("#result-new-game"),
    keepPlaying: document.querySelector("#keep-playing"),
    boardNewGame: document.querySelector("#board-new-game"),
    undo: document.querySelector("#undo"),
    hint: document.querySelector("#hint"),
    resultLoginPrompt: document.querySelector("#result-login-prompt"),
    resultLogin: document.querySelector("#result-login"),
    resultLeaderboard: document.querySelector("#result-leaderboard"),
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
  let options = loadOptions();
  let dealResultId = newResultId();
  let dealResultSubmitted = false;
  /** client_result_id with an insert in flight, so auth events don't double-submit. */
  let submittingResultId = null;
  /**
   * With the game-over alert off, a dead end doesn't end the deal: the player plays on
   * until they see it for themselves. This is the best score reached at a dead end
   * (null if none yet); it's recorded as a loss on New game or when they leave.
   */
  let deadEndScore = null;
  /** The board (as JSON) where that dead end was last seen; a match means it's still lost. */
  let deadEndPosition = null;

  /** Auth/leaderboard load on demand so the first paint isn't fighting the CDN. */
  let account = null;
  let leaderboard = null;
  let supabaseApi = null;
  let authFeaturesPromise = null;

  function ensureGuyGamesStyles() {
    if (document.getElementById("gg-ui-css")) return;
    const link = document.createElement("link");
    link.id = "gg-ui-css";
    link.rel = "stylesheet";
    link.href = "../lib/guygames-ui.css?v=2.23";
    document.head.append(link);
  }

  function loadAuthFeatures() {
    if (authFeaturesPromise) return authFeaturesPromise;
    ensureGuyGamesStyles();
    authFeaturesPromise = Promise.all([
      import("../lib/account-ui.js"),
      import("../lib/leaderboard-ui.js"),
      import("../lib/supabase.js"),
    ]).then(([accountUi, leaderboardUi, supabase]) => {
      supabaseApi = supabase;
      leaderboard = leaderboardUi.createLeaderboardUi({
        gameSlug: "hated-game",
        defaultSort: "wins",
      });
      account = accountUi.mountAccountUi({
        loginButton: document.querySelector("#menu-login"),
        logoutButton: document.querySelector("#menu-logout"),
        screenNameEl: document.querySelector("[data-gg-screen-name]"),
        onAuthChange: ({ user }) => {
          if (user) submitPendingWin();
          void syncOptions(user);
        },
      });
      return { account, leaderboard, supabase };
    });
    return authFeaturesPromise;
  }

  /**
   * Where options start before this game has any saved: the built-in defaults, with
   * whatever the player applied to all games on top (lib/game-options.js writes it).
   */
  function baseOptions() {
    try {
      const shared = JSON.parse(window.localStorage.getItem("guygames:default-options"));
      return {
        ...DEFAULT_OPTIONS,
        ...(typeof shared?.alertOnGameOver === "boolean" && {
          alertOnGameOver: shared.alertOnGameOver,
        }),
      };
    } catch {
      return { ...DEFAULT_OPTIONS };
    }
  }

  /** Saved options (local or from the account) with anything missing or invalid defaulted. */
  function normalizeOptions(saved) {
    const base = baseOptions();
    return {
      deckPosition: DECK_POSITIONS.includes(saved?.deckPosition)
        ? saved.deckPosition
        : base.deckPosition,
      alertOnGameOver:
        typeof saved?.alertOnGameOver === "boolean" ? saved.alertOnGameOver : base.alertOnGameOver,
    };
  }

  function loadOptions() {
    try {
      return normalizeOptions(JSON.parse(window.localStorage.getItem(OPTIONS_KEY)));
    } catch {
      // Fall back to defaults when storage is unavailable or corrupt.
      return baseOptions();
    }
  }

  function persistLocalOptions() {
    try {
      window.localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
    } catch {
      // Options still apply for this session when storage is unavailable.
    }
  }

  /** Save locally, and to the account when signed in so options follow the player. */
  function persistOptions() {
    persistLocalOptions();
    if (account?.getState().user) {
      void supabaseApi.saveGameSettings(GAME_SLUG, options).catch(() => {
        // Offline: this device keeps the change; the account catches up on the next save.
      });
    }
  }

  /** User id whose saved options have been loaded, so token refreshes don't refetch. */
  let optionsSyncedFor = null;

  /**
   * On sign-in, the account's saved options win; an account with none saved for this
   * game yet takes this device's, with anything the player applied to all games on top.
   */
  async function syncOptions(user) {
    if (!user) {
      optionsSyncedFor = null;
      return;
    }
    if (optionsSyncedFor === user.id) return;
    optionsSyncedFor = user.id;
    try {
      const { data, defaults, error } = await supabaseApi.fetchGameSettings(GAME_SLUG);
      if (error) throw error;
      if (defaults) {
        void import("../lib/game-options.js").then(({ rememberDefaults }) =>
          rememberDefaults(defaults),
        );
      }
      options = normalizeOptions(data ? { ...defaults, ...data } : { ...options, ...defaults });
      persistLocalOptions();
      applyOptions();
      render();
      if (!data) await supabaseApi.saveGameSettings(GAME_SLUG, options);
    } catch {
      // Retry on the next auth event.
      optionsSyncedFor = null;
    }
  }

  function applyDeckPosition(position = options.deckPosition) {
    const next = DECK_POSITIONS.includes(position) ? position : DEFAULT_OPTIONS.deckPosition;
    options.deckPosition = next;
    elements.board.dataset.deckPosition = next;
    document.querySelectorAll('input[name="deck-position"]').forEach((input) => {
      input.checked = input.value === next;
    });
  }

  function setDeckPosition(position) {
    if (!DECK_POSITIONS.includes(position) || position === options.deckPosition) return;
    applyDeckPosition(position);
    persistOptions();
    render();
  }

  function applyOptions() {
    applyDeckPosition();
    elements.alertOnGameOver.checked = options.alertOnGameOver;
  }

  function setAlertOnGameOver(enabled) {
    options.alertOnGameOver = enabled;
    persistOptions();
    // Turning the alert back on while stuck ends the deal now.
    if (enabled && state && !state.gameOver) {
      evaluateGame();
      render();
    }
  }

  function createDeck() {
    return SUITS.flatMap((suit, suitIndex) =>
      RANKS.map((rank, rankIndex) => ({
        id: `${suitIndex}-${rankIndex}`,
        suit: suitIndex,
        rank: rankIndex,
        label: `${rank} of ${suit.name}`,
      })),
    );
  }

  function shuffle(cards) {
    for (let index = cards.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
    }
    return cards;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /**
   * Saved per tab (sessionStorage) and per browser (localStorage). Android discards a
   * backgrounded home-screen app, or a back swipe closes it, and the relaunch starts a
   * fresh session with empty sessionStorage: without the localStorage copy that dealt a
   * new game out from under the player. The tab's own copy still wins, so two tabs
   * each keep their game across reloads.
   */
  function persistGame() {
    if (!state || !originalDeal) return;
    const saved = JSON.stringify({
      state,
      originalDeal,
      history: history.slice(-20),
      dealResultId,
      dealResultSubmitted,
      deadEndScore,
    });
    for (const storageName of ["sessionStorage", "localStorage"]) {
      try {
        window[storageName].setItem(STORAGE_KEY, saved);
      } catch {
        // The game remains playable when browser storage is unavailable.
      }
    }
  }

  function readSavedGame() {
    for (const storageName of ["sessionStorage", "localStorage"]) {
      try {
        const saved = window[storageName].getItem(STORAGE_KEY);
        if (saved) return JSON.parse(saved);
      } catch {
        // Try the other one.
      }
    }
    return null;
  }

  function restoreSavedGame() {
    try {
      const saved = readSavedGame();
      if (
        !saved?.state?.stock ||
        !saved?.state?.tableau ||
        !saved?.state?.foundations ||
        !saved?.originalDeal
      ) {
        return false;
      }
      state = saved.state;
      originalDeal = saved.originalDeal;
      history = Array.isArray(saved.history) ? saved.history : [];
      dealResultId = saved.dealResultId || newResultId();
      dealResultSubmitted = Boolean(saved.dealResultSubmitted);
      deadEndScore = Number.isInteger(saved.deadEndScore) ? saved.deadEndScore : null;
      selection = null;
      transientStatus = DEFAULT_STATUS;
      render();
      return true;
    } catch {
      return false;
    }
  }

  function hasProgress() {
    return Boolean(
      state &&
        !state.gameOver &&
        !state.winDeclared &&
        history.length > 0 &&
        score() < 52,
    );
  }

  /** Active deal that is not at a final win/loss end state (includes a fresh deal). */
  function isActiveDeal() {
    return Boolean(state && !state.gameOver && !state.winDeclared);
  }

  /** @param {"win" | "loss" | "forfeit"} outcome */
  function dealResultPayload(outcome, clientResultId, resultScore = score()) {
    return {
      game_slug: "hated-game",
      outcome,
      // Early wins leave cards out of the up piles but still count as a full clear.
      score: outcome === "win" ? 52 : resultScore,
      extra: {},
      client_result_id: clientResultId,
    };
  }

  /**
   * Record this deal's result for a signed-in player. Signed-out results are dropped;
   * a declared win stays in `state` so signing in right after can still credit it.
   * @param {"win" | "loss" | "forfeit"} outcome
   * @param {number} [resultScore] defaults to the current score
   */
  async function submitDealOutcome(outcome, resultScore) {
    if (dealResultSubmitted || state.devDeal) return;
    // Capture before awaiting: "New game" can replace the deal while auth loads.
    const clientResultId = dealResultId;
    if (submittingResultId === clientResultId) return;
    const payload = dealResultPayload(outcome, clientResultId, resultScore);

    submittingResultId = clientResultId;
    try {
      await loadAuthFeatures();
      const {
        data: { session },
      } = await supabaseApi.getSession();
      if (!session) return;
      // A failed send stays queued in the outbox and is retried, so it counts as sent.
      const { error, queued } = await supabaseApi.insertGameResult(payload);
      // Only while the deal is still over: undo or restart may have reopened it mid-request.
      if ((!error || queued) && clientResultId === dealResultId && (state?.gameOver || state?.winDeclared)) {
        dealResultSubmitted = true;
        persistGame();
      }
    } catch {
      // Offline or auth failed; a pending win retries on the next sign-in event.
    } finally {
      if (submittingResultId === clientResultId) submittingResultId = null;
    }
  }

  /** Called on auth changes: credit a win the player earned before signing in. */
  function submitPendingWin() {
    if (state?.winDeclared && !dealResultSubmitted) void submitDealOutcome("win");
  }

  /** Alert off and the board is still at its dead end: the deal is already lost. */
  function isAtDeadEnd() {
    return deadEndPosition !== null && deadEndPosition === JSON.stringify(state);
  }

  function requestNewGame() {
    if (isActiveDeal()) {
      const signedIn = Boolean(account?.getState().user);
      // Nothing left to forfeit at a dead end, so don't ask as if the game were still on.
      const ok =
        isAtDeadEnd() ||
        window.confirm(
          signedIn
            ? "Forfeit this game? It will be counted as a game loss on the leaderboard."
            : "Start a new game? This deal will be lost.",
        );
      if (!ok) return;
      // A deal that hit a dead end (alert off) is a loss at its best dead-end score.
      const outcome = deadEndScore === null ? "forfeit" : "loss";
      // Deal right away: the result is captured up front and goes out in the background.
      // Waiting on the network here left the tap looking ignored, and a second tap's
      // deal was then thrown away when the first one finally landed.
      void submitDealOutcome(outcome, Math.max(score(), deadEndScore ?? 0));
      startNewGame();
      return;
    }
    startNewGame();
  }

  function requestRestart() {
    if (
      !hasProgress() ||
      window.confirm("Restart this deal? Your current progress will be lost.")
    ) {
      restartGame();
    }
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
    dealResultId = newResultId();
    dealResultSubmitted = false;
    deadEndScore = null;
    deadEndPosition = null;
    closeDialog(elements.result);
    closeMenu();
    render();
  }

  function restartGame() {
    state = clone(originalDeal);
    history = [];
    selection = null;
    transientStatus = DEFAULT_STATUS;
    // Same deal, same client_result_id: replaying it can only improve the recorded result.
    dealResultSubmitted = false;
    closeMenu();
    closeDialog(elements.result);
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

  function saveHistory() {
    history.push(clone(state));
    if (history.length > 100) history.shift();
  }

  function undo() {
    const previous = history.pop();
    if (!previous) {
      setStatus("There is nothing to undo.");
      return;
    }

    state = previous;
    // Undoing out of a game over reopens the deal: its next finish replaces the
    // recorded result if it's better (record_game_result keeps the best).
    dealResultSubmitted = false;
    selection = null;
    transientStatus = DEFAULT_STATUS;
    closeMenu();
    closeDialog(elements.result);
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

  function cardMarkup(card, extraClass = "") {
    const suit = SUITS[card.suit];
    return `
      <div class="playing-card ${suit.color} ${extraClass}" aria-hidden="true">
        <span class="corner"><span>${RANKS[card.rank]}</span><span>${suit.symbol}</span></span>
        <span class="suit-large">${suit.symbol}</span>
      </div>
    `;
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
          `Empty ${SUITS[index].name} up pile; starts with ${RANKS[state.baseRank]}`,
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
    clearMenuHint();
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
    persistGame();
  }

  /**
   * The most cards the up piles have held since the deck, revealed pile or sideways
   * pile last changed. A card taken down and put back up only gets back to this.
   */
  function bestScoreThisStage() {
    const sameStage = (past) =>
      past.stock.length === state.stock.length &&
      past.waste.length === state.waste.length &&
      past.reserve.length === state.reserve.length;
    let best = score();
    for (let index = history.length - 1; index >= 0 && sameStage(history[index]); index -= 1) {
      best = Math.max(best, history[index].foundations.reduce((total, pile) => total + pile.length, 0));
    }
    return best;
  }

  /** A legal move for the menu Hint, with getters for the elements to outline; null if none. */
  function findHint() {
    // At a dead end (alert off) every move only shuffles cards in circles.
    if (!state.stock.length && !hasProductiveMove()) return null;
    // Putting up a card that was just taken down isn't progress: hinting it, then
    // taking it back down again, went in circles.
    const best = bestScoreThisStage();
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
      if (card && canJoinFoundation(card, card.suit) && score() + 1 > best) {
        return goUp(card, () => endCard(index));
      }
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
    // Deck turned over: hint the first move of the shortest run that gets somewhere,
    // even if it takes cards back down from the up piles on the way. Against the best
    // score this stage, so following the hints doesn't put the same card up and down.
    if (!state.stock.length) {
      const found = searchProgress(best) ?? (best > score() ? searchProgress(score()) : null);
      const move = found?.move;
      if (move?.type === "up") return goUp(top(tableau[move.from]), () => endCard(move.from));
      if (move?.type === "down") {
        const card = top(state.foundations[move.suit]);
        return {
          message: `move the ${card.label} back down onto the ${top(tableau[move.to]).label}.`,
          from: () => [foundation(move.suit)],
          to: () => [endCard(move.to)],
        };
      }
      if (move?.type === "stack" || move?.type === "end") {
        const whole = move.type === "stack";
        const card = whole ? tableau[move.from][0] : top(tableau[move.from]);
        const onto = top(tableau[move.to]);
        const message = !onto
          ? `drag the ${card.label} into the empty stack.`
          : whole && tableau[move.from].length > 1
            ? `move the stack starting with the ${card.label} onto the ${onto.label}.`
            : `${whole ? "move" : "drag"} the ${card.label} onto the ${onto.label}.`;
        return asHint({ from: move.from, to: move.to, whole, message });
      }
    }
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

  /** Menu "Hint": outline one legal move in gold. Any legal move will do, not the best one. */
  function showMenuHint() {
    closeMenu();
    if (state.gameOver) return;
    // Start the hinted move from scratch: drop any half-picked move.
    selection = null;
    const found = findHint();
    if (!found) {
      setStatus("No moves left.");
      return;
    }
    setStatus(`Hint: ${found.message}`);
    const from = found.from().filter(Boolean);
    from.forEach((element) => element.classList.add("hint-from"));
    (found.to?.() ?? []).forEach((element) => element?.classList.add("hint-to"));
    from[0]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function clearMenuHint() {
    document.querySelectorAll(".hint-from, .hint-to").forEach((element) => {
      element.classList.remove("hint-from", "hint-to");
    });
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

      const moveSingleCard = Boolean(options.singleCard);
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

      saveHistory();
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

    saveHistory();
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

    saveHistory();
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

      saveHistory();
      state.tableau[emptyIndex].push(state.stock.pop());
      transientStatus = "The top deck card filled the empty stack.";
      evaluateGame();
      render();
      return;
    }

    saveHistory();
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
    return searchProgress(score()) !== null;
  }

  /**
   * Whether some run of stack moves (and cards taken back down from the up piles)
   * gets the up piles past `baseline` or lets the revealed card play. Shuffling cards
   * between stacks isn't progress on its own: a lone card moved onto another stack
   * only moves the hole, and following such moves can go in circles forever.
   * Returns null when there is no such run, else `{ move }`: the run's first move
   * (null when the search gave up on a board with too many positions to check).
   */
  function searchProgress(baseline) {
    // The end-of-game check after a move and the hint search the same board: reuse it.
    const boardKey = JSON.stringify(state);
    if (progressCache.boardKey !== boardKey) progressCache = { boardKey, results: new Map() };
    if (!progressCache.results.has(baseline)) {
      progressCache.results.set(baseline, searchProgressUncached(baseline));
    }
    return progressCache.results.get(baseline);
  }
  let progressCache = { boardKey: null, results: new Map() };

  function searchProgressUncached(baseline) {
    const MAX_POSITIONS = 20000;
    const wasteCard = state.waste[state.waste.length - 1];
    const fitsUp = (card, foundations) => {
      const pile = foundations[card.suit];
      if (!pile.length) return card.rank === state.baseRank;
      return rankAbove(pile[pile.length - 1].rank) === card.rank;
    };
    const keyOf = (position) =>
      JSON.stringify([
        position.tableau.map((pile) => pile.map((card) => card.id).join()).sort(),
        position.foundations.map((pile) => pile.length),
      ]);

    const queue = [
      { tableau: clone(state.tableau), foundations: clone(state.foundations), parent: -1, move: null },
    ];
    // Walk back to the move that left the current board.
    const firstMove = (index, last) => {
      let move = last;
      for (let at = index; queue[at].parent !== -1; at = queue[at].parent) move = queue[at].move;
      return { move };
    };
    const seen = new Set([keyOf(queue[0])]);
    for (let head = 0; head < queue.length; head += 1) {
      if (seen.size > MAX_POSITIONS) return { move: null }; // Too many to check: don't end the deal.
      const { tableau, foundations } = queue[head];
      const nextPositions = [];
      const push = (move, mutate) => {
        const next = { tableau: clone(tableau), foundations: clone(foundations), parent: head, move };
        mutate(next);
        nextPositions.push(next);
      };

      for (let from = 0; from < tableau.length; from += 1) {
        const source = tableau[from];
        if (!source.length) continue;
        const end = source[source.length - 1];
        if (fitsUp(end, foundations)) {
          // A card going up past the baseline is progress; one only put back is a return.
          const upScore = foundations.reduce((total, pile) => total + pile.length, 1);
          if (upScore > baseline) return firstMove(head, { type: "up", from });
          push({ type: "up", from }, (next) => next.foundations[end.suit].push(next.tableau[from].pop()));
        }
        for (let to = 0; to < tableau.length; to += 1) {
          if (from === to) continue;
          const destination = tableau[to];
          if (!destination.length) {
            if (source.length > 1) {
              push({ type: "end", from, to }, (next) => next.tableau[to].push(next.tableau[from].pop()));
            }
            continue;
          }
          const exposed = destination[destination.length - 1];
          if (canJoinTableau(source[0], exposed)) {
            push({ type: "stack", from, to }, (next) => next.tableau[to].push(...next.tableau[from].splice(0)));
          } else if (source.length > 1 && canJoinTableau(end, exposed)) {
            push({ type: "end", from, to }, (next) => next.tableau[to].push(next.tableau[from].pop()));
          }
        }
      }

      if (wasteCard) {
        const to = tableau.findIndex(
          (pile) => !pile.length || canJoinTableau(wasteCard, pile[pile.length - 1]),
        );
        if (to !== -1) return firstMove(head, { type: "waste", to });
      }

      for (let suit = 0; suit < foundations.length; suit += 1) {
        const pile = foundations[suit];
        const card = pile[pile.length - 1];
        if (!card) continue;
        tableau.forEach((destination, to) => {
          if (destination.length && canJoinTableau(card, destination[destination.length - 1])) {
            push({ type: "down", suit, to }, (next) => next.tableau[to].push(next.foundations[suit].pop()));
          }
        });
      }

      for (const next of nextPositions) {
        const key = keyOf(next);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(next);
      }
    }
    return null;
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
      void submitDealOutcome("win");
      showResult("win");
    }

    if (fullyCleared || earlyWin) {
      return;
    }

    if (!state.winDeclared && state.stock.length === 0 && !hasProductiveMove()) {
      // Alert off: no telling. Play goes on (and undo) until they choose New game.
      if (!options.alertOnGameOver) {
        deadEndScore = Math.max(deadEndScore ?? 0, score());
        deadEndPosition = JSON.stringify(state);
        persistGame();
        return;
      }
      state.gameOver = "loss";
      void submitDealOutcome("loss", Math.max(score(), deadEndScore ?? 0));
      showResult("loss");
    }
  }

  async function showResult(result) {
    // With the alert off, the board's New game button and status line mark the end.
    if (!options.alertOnGameOver) {
      if (result === "win") celebrate();
      return;
    }
    const won = result === "win";
    elements.resultSymbol.textContent = won ? "♛" : "♠";
    elements.resultTitle.textContent = won ? "You won!" : "No moves remain";
    elements.resultMessage.textContent = won
      ? ""
      : `You finished with ${score()} of 52 cards in the up piles. Moves back out of those piles are not counted when detecting the end.`;
    elements.resultMessage.hidden = won;
    elements.resultNewGame.hidden = false;
    elements.resultActions.classList.remove("single-action");
    elements.keepPlaying.textContent = won ? "Return to board" : "View board";
    elements.keepPlaying.hidden = false;

    let showLoginCta = false;
    if (won && elements.resultLoginPrompt) {
      try {
        await loadAuthFeatures();
        const {
          data: { session },
        } = await supabaseApi.getSession();
        showLoginCta = !session;
      } catch {
        showLoginCta = true;
      }
      elements.resultLoginPrompt.hidden = !showLoginCta;
    } else if (elements.resultLoginPrompt) {
      elements.resultLoginPrompt.hidden = true;
    }
    // A signed-in win is on the board now; signed out, the account prompt comes first.
    elements.resultLeaderboard.hidden = !won || showLoginCta;

    openDialog(elements.result);
    // After the dialog opens so the confetti layer stacks above it.
    if (won) celebrate();
  }

  function celebrate() {
    void import("../lib/confetti.js")
      .then(({ launchConfetti }) => launchConfetti(elements.board))
      .catch(() => {});
  }

  function openDialog(dialog) {
    if (!dialog.open) dialog.showModal();
  }

  function closeDialog(dialog) {
    if (dialog.open) dialog.close();
  }

  function openMenu() {
    elements.menu.classList.add("is-open");
    elements.menu.setAttribute("aria-hidden", "false");
    elements.menuBackdrop.hidden = false;
    elements.menuButton.setAttribute("aria-expanded", "true");
  }

  function closeMenu() {
    elements.menu.classList.remove("is-open");
    elements.menu.setAttribute("aria-hidden", "true");
    elements.menuBackdrop.hidden = true;
    elements.menuButton.setAttribute("aria-expanded", "false");
  }

  function scheduleIdle(callback) {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(callback, { timeout: 4000 });
    } else {
      window.setTimeout(callback, 1);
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
      return options.singleCard ? pile[pile.length - 1] : pile[0];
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
      return Boolean(options.singleCard) || pile.length === 1;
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

  elements.menuButton.addEventListener("click", openMenu);
  document.querySelector("#close-menu").addEventListener("click", closeMenu);
  elements.menuBackdrop.addEventListener("click", closeMenu);
  document.querySelector("#new-game").addEventListener("click", requestNewGame);
  document.querySelector("#restart-game").addEventListener("click", requestRestart);
  document.querySelector("#hint").addEventListener("click", showMenuHint);
  document.querySelector("#undo").addEventListener("click", undo);
  document.querySelector("#show-rules").addEventListener("click", () => {
    closeMenu();
    openDialog(elements.rules);
  });
  document.querySelector("#close-rules").addEventListener("click", () => closeDialog(elements.rules));
  document.querySelector("#rules-done").addEventListener("click", () => closeDialog(elements.rules));
  document.querySelector("#menu-login").addEventListener("click", closeMenu);
  document.querySelector("#menu-logout").addEventListener("click", closeMenu);
  document.querySelector("#show-options").addEventListener("click", () => {
    closeMenu();
    applyOptions();
    openDialog(elements.options);
  });
  document.querySelector("#show-leaderboard").addEventListener("click", () => {
    closeMenu();
    void loadAuthFeatures().then(({ leaderboard: board }) => {
      board.open({ gameSlug: "hated-game" });
    });
  });
  document.querySelector("#close-options").addEventListener("click", () => closeDialog(elements.options));
  document.querySelector("#options-done").addEventListener("click", () => closeDialog(elements.options));
  document.querySelectorAll('input[name="deck-position"]').forEach((input) => {
    input.addEventListener("change", () => {
      if (input.checked) setDeckPosition(input.value);
    });
  });
  elements.alertOnGameOver.addEventListener("change", async () => {
    const enabled = elements.alertOnGameOver.checked;
    // Ask first: turning the alert on while stuck ends the deal, which shouldn't
    // happen underneath the question.
    ensureGuyGamesStyles();
    try {
      const { offerToApplyToAllGames } = await import("../lib/game-options.js");
      await offerToApplyToAllGames("alertOnGameOver", enabled);
    } catch {
      // Couldn't ask (module failed to load): it applies to this game.
    }
    setAlertOnGameOver(enabled);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && elements.menu.classList.contains("is-open")) {
      closeMenu();
      return;
    }

    // H (any case, no modifiers) shows a hint, as the menu's Hint button does.
    const hKey = event.key === "h" || event.key === "H" || (event.code === "KeyH" && /[^\x00-\x7f]/.test(event.key));
    if (hKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
      const typing =
        event.target instanceof HTMLElement &&
        (event.target.closest("input, textarea, select, [contenteditable='true']") ||
          event.target.isContentEditable);
      if (!typing && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        showMenuHint();
      }
      return;
    }

    // event.key covers remapped Latin layouts (AZERTY, Dvorak); event.code covers
    // non-Latin layouts (Cyrillic, Greek, …) whose Z key types another letter.
    const zKey =
      event.key === "z" ||
      event.key === "Z" ||
      (event.code === "KeyZ" && /[^\x00-\x7f]/.test(event.key));
    const undoKey = zKey && (event.metaKey || event.ctrlKey) && !event.altKey;
    if (!undoKey || event.shiftKey) return;

    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.closest("input, textarea, select, [contenteditable='true']") ||
        target.isContentEditable)
    ) {
      return;
    }

    event.preventDefault();
    undo();
  });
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
  elements.resultNewGame.addEventListener("click", requestNewGame);
  elements.boardNewGame.addEventListener("click", requestNewGame);
  elements.keepPlaying.addEventListener("click", () => closeDialog(elements.result));
  elements.resultLeaderboard.addEventListener("click", () => {
    closeDialog(elements.result);
    void loadAuthFeatures().then(({ leaderboard: board }) => {
      board.open({ gameSlug: "hated-game" });
    });
  });
  elements.resultLogin?.addEventListener("click", () => {
    closeDialog(elements.result);
    void loadAuthFeatures().then(({ account: auth }) => auth.openLogin({ title: "Create account" }));
  });

  /** Leaving a deal that hit a dead end (alert off) records its loss. */
  function sendDeadEndOnExit() {
    if (deadEndScore === null || !state || state.gameOver || state.winDeclared) return;
    if (state.devDeal || !supabaseApi) return;
    supabaseApi.sendGameResultOnExit(
      dealResultPayload("loss", dealResultId, Math.max(score(), deadEndScore)),
    );
  }
  window.addEventListener("pagehide", sendDeadEndOnExit);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") sendDeadEndOnExit();
  });

  // ../sw-register.js switches to a newly downloaded build only when this says it's safe.
  window.guyGamesCanUpdate = () => !hasProgress();

  let allowUnload = false;

  window.addEventListener("resize", render);
  window.addEventListener("beforeunload", (event) => {
    if (allowUnload || !hasProgress()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  document.querySelector("#back-to-picker").addEventListener("click", (event) => {
    event.preventDefault();
    allowUnload = true;
    window.location.assign(new URL("../", window.location.href).href);
  });

  // Lets the picker's leaderboard open on this game (key: LAST_GAME_KEY in lib/games.js).
  try {
    window.sessionStorage.setItem("guygames:last-game", "hated-game");
  } catch {
    // The picker falls back to its first game.
  }

  // Deal / restore immediately — do not wait on auth CDN or GitHub version hash.
  applyOptions();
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

  // After first paint + load: quietly warm auth so menu/login/submit never hitch.
  // Interaction paths still await the same promise if the user gets there first.
  window.addEventListener("load", () => {
    scheduleIdle(() => {
      void loadAuthFeatures();
      void import("../lib/build-info.js").then(({ mountBuildInfo }) =>
        mountBuildInfo(document.querySelector("#build-info"), VERSION),
      );
    });
  });
})();
