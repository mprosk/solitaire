/**
 * Everything the games share around the play itself: options, saving the deal, the
 * leaderboard result for each deal, the menu and dialogs, sign-in, and leaving the page.
 * Each game keeps its own board, rules and rendering and hands the rest to
 * createGameShell.
 *
 * Loaded up front with the game, so it stays small: sign-in, the leaderboard, options
 * shared across games and confetti all load on demand.
 */
import { VERSION } from "./version.js";

/**
 * A random v4 UUID for each deal's result. randomUUID only exists on secure pages
 * (HTTPS or localhost), so a phone testing over the LAN builds one from
 * getRandomValues, which works everywhere.
 */
export function newResultId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Takes the menu Hint's gold outlines off the board (lib/hint-outline.js draws them). */
export function clearHintOutlines() {
  document.querySelectorAll(".hint-from, .hint-to").forEach((element) => {
    element.classList.remove("hint-from", "hint-to", "hint-choice");
  });
}

export function scheduleIdle(callback) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(callback, { timeout: 4000 });
  } else {
    window.setTimeout(callback, 1);
  }
}

/**
 * Whether a key event is this letter. event.key covers remapped Latin layouts (AZERTY,
 * Dvorak); event.code covers non-Latin layouts (Cyrillic, Greek, …) whose key there
 * types another letter.
 */
function isLetterKey(event, letter) {
  return (
    event.key?.toLowerCase() === letter ||
    (event.code === `Key${letter.toUpperCase()}` && /[^\x00-\x7f]/.test(event.key))
  );
}

function isTyping(target) {
  return (
    target instanceof HTMLElement &&
    (Boolean(target.closest("input, textarea, select, [contenteditable='true']")) ||
      target.isContentEditable)
  );
}

const DECK_POSITIONS = ["upper-left", "upper-right", "lower-left", "lower-right"];
const DEFAULT_OPTIONS = { deckPosition: "upper-left", alertOnGameOver: true };
/** Options the player applied to all games (DEFAULT_OPTIONS_KEY in lib/game-options.js). */
const SHARED_OPTIONS_KEY = "guygames:default-options";
/** Lets the picker's leaderboard open on this game (LAST_GAME_KEY in lib/games.js). */
const LAST_GAME_KEY = "guygames:last-game";
const HISTORY_LIMIT = 100;
/** Undo steps kept in the saved game. */
const SAVED_HISTORY_LIMIT = 20;

function ensureGuyGamesStyles() {
  if (document.getElementById("gg-ui-css")) return;
  const link = document.createElement("link");
  link.id = "gg-ui-css";
  link.rel = "stylesheet";
  link.href = new URL("guygames-ui.css", import.meta.url).href;
  document.head.append(link);
}

/**
 * @typedef {object} GameShellConfig
 * @property {string} slug Game id: the leaderboard's game_slug and the storage key prefix.
 * @property {HTMLElement} board The game's <main>: takes the deck position and the confetti.
 * @property {() => { state: any, originalDeal: any, history: any[] }} deal The current
 *   deal, read fresh on every call. `state.gameOver` is null, "win" or "loss";
 *   `state.winDeclared` (a win that leaves cards to play) and `state.devDeal` (never
 *   recorded) are optional.
 * @property {() => number} score
 * @property {() => void} render
 * @property {() => void} evaluateGame
 * @property {() => void} startNewGame
 * @property {() => void} restartGame
 * @property {() => void} undo
 * @property {(message: string) => void} setStatus Show a passing message in the status line.
 * @property {() => HintMove | "searching" | null} findHint A legal move for the menu Hint,
 *   or null if none; "searching" if the game will call resumeHint once it knows.
 * @property {() => void} [beforeHint] Drop any half-picked move before showing a hint.
 * @property {() => string} lossMessage The result dialog's text when a deal is lost.
 * @property {string} [lossTitle] The result dialog's title when a deal is lost.
 * @property {(won: boolean) => string} [keepPlayingLabel] The result dialog's
 *   "View board" button, when this game words it differently.
 * @property {number} [winScore] Score recorded for a win, when a win can come early.
 * @property {() => void} [onDeckPositionChange] Re-lay the board after the deck moves.
 */

/**
 * @typedef {object} HintMove
 * @property {string} message Follows "Hint: " in the status line.
 * @property {() => (Element | null)[]} from The card or run to move.
 * @property {boolean} [choices] `from` is several cards that could each make the move, not
 *   one run: each gets its own outline.
 * @property {() => (Element | null)[]} [to] Where it goes.
 */

/** @param {GameShellConfig} config */
export function createGameShell(config) {
  const { slug, board } = config;
  const storageKey = `${slug}:save-v1`;
  const optionsKey = `${slug}:options-v1`;

  const elements = {
    menu: document.querySelector("#menu-drawer"),
    menuBackdrop: document.querySelector("#menu-backdrop"),
    menuButton: document.querySelector("#menu-button"),
    rules: document.querySelector("#rules-dialog"),
    options: document.querySelector("#options-dialog"),
    alertOnGameOver: document.querySelector("#alert-on-game-over"),
    result: document.querySelector("#result-dialog"),
    resultSymbol: document.querySelector("#result-symbol"),
    resultTitle: document.querySelector("#result-title"),
    resultMessage: document.querySelector("#result-message"),
    resultNewGame: document.querySelector("#result-new-game"),
    /** Only in games whose result dialog offers it. */
    resultUndo: document.querySelector("#result-undo"),
    keepPlaying: document.querySelector("#keep-playing"),
    boardNewGame: document.querySelector("#board-new-game"),
    resultLoginPrompt: document.querySelector("#result-login-prompt"),
    resultLogin: document.querySelector("#result-login"),
    resultLeaderboard: document.querySelector("#result-leaderboard"),
    buildInfo: document.querySelector("#build-info"),
  };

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
  /** A hint was asked for while the game was still searching for one. */
  let hintWaiting = false;

  /** Auth/leaderboard load on demand so the first paint isn't fighting the CDN. */
  let account = null;
  let supabaseApi = null;
  let authFeaturesPromise = null;

  function loadAuthFeatures() {
    if (authFeaturesPromise) return authFeaturesPromise;
    ensureGuyGamesStyles();
    authFeaturesPromise = Promise.all([
      import("./account-ui.js"),
      import("./leaderboard-ui.js"),
      import("./supabase.js"),
    ]).then(([accountUi, leaderboardUi, supabase]) => {
      supabaseApi = supabase;
      const leaderboard = leaderboardUi.createLeaderboardUi({
        gameSlug: slug,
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

  function openLeaderboard() {
    void loadAuthFeatures().then(({ leaderboard }) => {
      leaderboard.open({ gameSlug: slug });
    });
  }

  // ---- Options ----

  /**
   * Where options start before this game has any saved: the built-in defaults, with
   * whatever the player applied to all games on top (lib/game-options.js writes it).
   */
  function baseOptions() {
    try {
      const shared = JSON.parse(window.localStorage.getItem(SHARED_OPTIONS_KEY));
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
      return normalizeOptions(JSON.parse(window.localStorage.getItem(optionsKey)));
    } catch {
      // Fall back to defaults when storage is unavailable or corrupt.
      return baseOptions();
    }
  }

  function persistLocalOptions() {
    try {
      window.localStorage.setItem(optionsKey, JSON.stringify(options));
    } catch {
      // Options still apply for this session when storage is unavailable.
    }
  }

  /** Save locally, and to the account when signed in so options follow the player. */
  function persistOptions() {
    persistLocalOptions();
    if (account?.getState().user) {
      void supabaseApi.saveGameSettings(slug, options).catch(() => {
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
      const { data, defaults, error } = await supabaseApi.fetchGameSettings(slug);
      if (error) throw error;
      if (defaults) {
        void import("./game-options.js").then(({ rememberDefaults }) =>
          rememberDefaults(defaults),
        );
      }
      options = normalizeOptions(data ? { ...defaults, ...data } : { ...options, ...defaults });
      persistLocalOptions();
      applyOptions();
      config.render();
      if (!data) await supabaseApi.saveGameSettings(slug, options);
    } catch {
      // Retry on the next auth event.
      optionsSyncedFor = null;
    }
  }

  function applyDeckPosition(position = options.deckPosition) {
    const next = DECK_POSITIONS.includes(position) ? position : DEFAULT_OPTIONS.deckPosition;
    options.deckPosition = next;
    board.dataset.deckPosition = next;
    document.querySelectorAll('input[name="deck-position"]').forEach((input) => {
      input.checked = input.value === next;
    });
  }

  function setDeckPosition(position) {
    if (!DECK_POSITIONS.includes(position) || position === options.deckPosition) return;
    applyDeckPosition(position);
    persistOptions();
    config.onDeckPositionChange?.();
  }

  function applyOptions() {
    applyDeckPosition();
    elements.alertOnGameOver.checked = options.alertOnGameOver;
  }

  function setAlertOnGameOver(enabled) {
    options.alertOnGameOver = enabled;
    persistOptions();
    // Turning the alert back on while stuck ends the deal now.
    const { state } = config.deal();
    if (enabled && state && !state.gameOver) {
      config.evaluateGame();
      config.render();
    }
  }

  // ---- The deal: saving it, and its leaderboard result ----

  /** Still being played: not won, lost or declared won. */
  function isDealActive() {
    const { state } = config.deal();
    return Boolean(state && !state.gameOver && !state.winDeclared);
  }

  function hasProgress() {
    return isDealActive() && config.deal().history.length > 0;
  }

  /**
   * Saved per tab (sessionStorage) and per browser (localStorage). Android discards a
   * backgrounded home-screen app, or a back swipe closes it, and the relaunch starts a
   * fresh session with empty sessionStorage: without the localStorage copy that dealt a
   * new game out from under the player. The tab's own copy still wins, so two tabs
   * each keep their game across reloads.
   */
  function persistGame() {
    const { state, originalDeal, history } = config.deal();
    // Runs after every render: grey out the quick bar's Undo when there's nothing to undo.
    document
      .querySelector('.quick-bar [data-press="undo"]')
      ?.setAttribute("aria-disabled", String(history.length === 0));
    if (!state || !originalDeal) return;
    const saved = JSON.stringify({
      state,
      originalDeal,
      history: history.slice(-SAVED_HISTORY_LIMIT),
      dealResultId,
      dealResultSubmitted,
      deadEndScore,
    });
    for (const storageName of ["sessionStorage", "localStorage"]) {
      try {
        window[storageName].setItem(storageKey, saved);
      } catch {
        // The game remains playable when browser storage is unavailable.
      }
    }
  }

  function readSavedGame() {
    for (const storageName of ["sessionStorage", "localStorage"]) {
      try {
        const saved = window[storageName].getItem(storageKey);
        if (saved) return JSON.parse(saved);
      } catch {
        // Try the other one.
      }
    }
    return null;
  }

  /**
   * The saved deal, if there is one and `isValid` accepts it, with its result
   * bookkeeping restored; the game takes the deal back with `restore`, then it's checked
   * and drawn.
   * @param {(saved: any) => boolean} isValid
   * @param {(deal: { state: any, originalDeal: any, history: any[] }) => void} restore
   * @returns {boolean} whether a saved game was restored
   */
  function restoreSavedGame(isValid, restore) {
    try {
      const saved = readSavedGame();
      if (!saved || !isValid(saved)) return false;
      dealResultId = saved.dealResultId || newResultId();
      dealResultSubmitted = Boolean(saved.dealResultSubmitted);
      deadEndScore = Number.isInteger(saved.deadEndScore) ? saved.deadEndScore : null;
      restore({
        state: saved.state,
        originalDeal: saved.originalDeal,
        history: Array.isArray(saved.history) ? saved.history : [],
      });
      // A deal saved at a dead end (alert off), mid-search, or under older rules.
      config.evaluateGame();
      config.render();
      return true;
    } catch {
      return false;
    }
  }

  /** Call after dealing a new game, before rendering it. */
  function beginDeal() {
    hintWaiting = false;
    dealResultId = newResultId();
    dealResultSubmitted = false;
    deadEndScore = null;
    deadEndPosition = null;
    closeDialog(elements.result);
    closeMenu();
  }

  /**
   * Call after a restart or an undo, before rendering. Same deal, same
   * client_result_id: its next finish replaces the recorded result if it's better
   * (record_game_result keeps the best).
   */
  function reopenDeal() {
    hintWaiting = false;
    dealResultSubmitted = false;
    closeMenu();
    closeDialog(elements.result);
  }

  function saveHistory() {
    const { state, history } = config.deal();
    hintWaiting = false;
    history.push(clone(state));
    if (history.length > HISTORY_LIMIT) history.shift();
  }

  /** @param {"win" | "loss" | "forfeit"} outcome */
  function dealResultPayload(outcome, clientResultId, resultScore = config.score()) {
    return {
      game_slug: slug,
      outcome,
      score: outcome === "win" && config.winScore !== undefined ? config.winScore : resultScore,
      extra: {},
      client_result_id: clientResultId,
    };
  }

  /**
   * Record this deal's result for a signed-in player. Signed-out results are dropped;
   * a win stays in `state` so signing in right after can still credit it.
   * @param {"win" | "loss" | "forfeit"} outcome
   * @param {number} [resultScore] defaults to the current score
   */
  async function submitDealOutcome(outcome, resultScore) {
    if (dealResultSubmitted || config.deal().state?.devDeal) return;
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
      if ((!error || queued) && clientResultId === dealResultId && !isDealActive()) {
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
    const { state } = config.deal();
    const won = state?.gameOver === "win" || state?.winDeclared;
    if (won && !dealResultSubmitted) void submitDealOutcome("win");
  }

  /** The deal is won: record it and tell the player. */
  function win() {
    config.deal().state.gameOver = "win";
    void submitDealOutcome("win");
    void showResult("win");
  }

  /**
   * No moves are left. With the alert on, the deal is lost; with it off, play goes on
   * (and undo) until the player chooses New game, and the dead end is noted so that
   * choice records the loss.
   * @returns {boolean} whether the deal ended
   */
  function reachDeadEnd() {
    const { state } = config.deal();
    const score = config.score();
    if (!options.alertOnGameOver) {
      deadEndScore = Math.max(deadEndScore ?? 0, score);
      deadEndPosition = JSON.stringify(state);
      persistGame();
      return false;
    }
    state.gameOver = "loss";
    void submitDealOutcome("loss", Math.max(score, deadEndScore ?? 0));
    void showResult("loss");
    return true;
  }

  /** Alert off and the board is still at its dead end: the deal is already lost. */
  function isAtDeadEnd() {
    return deadEndPosition !== null && deadEndPosition === JSON.stringify(config.deal().state);
  }

  function requestNewGame() {
    if (isDealActive()) {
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
      void submitDealOutcome(outcome, Math.max(config.score(), deadEndScore ?? 0));
    }
    config.startNewGame();
  }

  function requestRestart() {
    if (
      !hasProgress() ||
      window.confirm("Restart this deal? Your current progress will be lost.")
    ) {
      config.restartGame();
    }
  }

  /** Leaving a deal that hit a dead end (alert off) records its loss. */
  function sendDeadEndOnExit() {
    const { state } = config.deal();
    if (deadEndScore === null || !state || state.gameOver || state.winDeclared) return;
    if (state.devDeal || !supabaseApi) return;
    supabaseApi.sendGameResultOnExit(
      dealResultPayload("loss", dealResultId, Math.max(config.score(), deadEndScore)),
    );
  }

  // ---- Result dialog, menu, dialogs ----

  async function showResult(result) {
    // With the alert off, the board's New game button and status line mark the end.
    if (!options.alertOnGameOver) {
      if (result === "win") celebrate();
      return;
    }
    const won = result === "win";
    elements.resultSymbol.textContent = won ? "♛" : "♠";
    elements.resultTitle.textContent = won ? "You won!" : (config.lossTitle ?? "Game over");
    elements.resultMessage.textContent = won ? "" : config.lossMessage();
    elements.resultMessage.hidden = won;
    if (elements.resultUndo) {
      elements.resultUndo.hidden = won || config.deal().history.length === 0;
    }
    if (config.keepPlayingLabel) elements.keepPlaying.textContent = config.keepPlayingLabel(won);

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
    void import("./celebrate.js")
      .then(({ celebrateWin }) => celebrateWin(board))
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

  /** The game's search has an answer: show the hint that was waiting for it. */
  function resumeHint() {
    if (hintWaiting) showHint();
  }

  /** Menu "Hint": outline one legal move in gold. Any legal move will do, not the best one. */
  function showHint() {
    closeMenu();
    if (config.deal().state.gameOver) return;
    hintWaiting = false;
    config.beforeHint?.();
    const found = config.findHint();
    if (!found) {
      config.setStatus("No moves left.");
      return;
    }
    if (found === "searching") {
      config.setStatus("Looking for a move…");
      hintWaiting = true;
      return;
    }
    config.setStatus(`Hint: ${found.message}`);
    const from = found.from().filter(Boolean);
    from.forEach((element) => {
      element.classList.add("hint-from");
      element.classList.toggle("hint-choice", Boolean(found.choices));
    });
    (found.to?.() ?? []).forEach((element) => element?.classList.add("hint-to"));
    from[0]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function closeMenu() {
    elements.menu.classList.remove("is-open");
    elements.menu.setAttribute("aria-hidden", "true");
    elements.menuBackdrop.hidden = true;
    elements.menuButton.setAttribute("aria-expanded", "false");
  }

  // ---- Wiring ----

  elements.menuButton.addEventListener("click", openMenu);
  document.querySelector("#close-menu").addEventListener("click", closeMenu);
  elements.menuBackdrop.addEventListener("click", closeMenu);
  document.querySelector("#new-game").addEventListener("click", requestNewGame);
  document.querySelector("#restart-game").addEventListener("click", requestRestart);
  document.querySelector("#hint").addEventListener("click", showHint);
  document.querySelector("#undo").addEventListener("click", () => config.undo());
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
      const { offerToApplyToAllGames } = await import("./game-options.js");
      await offerToApplyToAllGames("alertOnGameOver", enabled);
    } catch {
      // Couldn't ask (module failed to load): it applies to this game.
    }
    setAlertOnGameOver(enabled);
  });
  document.querySelector("#show-leaderboard").addEventListener("click", () => {
    closeMenu();
    openLeaderboard();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && elements.menu.classList.contains("is-open")) {
      closeMenu();
      return;
    }
    if (isTyping(event.target)) return;
    const command = event.metaKey || event.ctrlKey;

    // H (any case, no modifiers) shows a hint, as the menu's Hint button does.
    if (isLetterKey(event, "h") && !command && !event.altKey && !event.repeat) {
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      showHint();
      return;
    }
    if (isLetterKey(event, "z") && command && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      config.undo();
    }
  });
  elements.resultNewGame.addEventListener("click", requestNewGame);
  elements.boardNewGame.addEventListener("click", requestNewGame);
  // Undo reopens the deal, which closes the dialog.
  elements.resultUndo?.addEventListener("click", () => config.undo());
  elements.keepPlaying.addEventListener("click", () => closeDialog(elements.result));
  elements.resultLeaderboard.addEventListener("click", () => {
    closeDialog(elements.result);
    openLeaderboard();
  });
  elements.resultLogin?.addEventListener("click", () => {
    closeDialog(elements.result);
    void loadAuthFeatures().then(({ account: auth }) => auth.openLogin({ title: "Create account" }));
  });

  window.addEventListener("pagehide", sendDeadEndOnExit);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") sendDeadEndOnExit();
  });

  // ../sw-register.js switches to a newly downloaded build only when this says it's safe.
  window.guyGamesCanUpdate = () => !hasProgress();

  let allowUnload = false;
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

  try {
    window.sessionStorage.setItem(LAST_GAME_KEY, slug);
  } catch {
    // The picker falls back to its first game.
  }

  elements.buildInfo.textContent = VERSION;
  applyOptions();

  // After first paint + load: quietly warm auth so menu/login/submit never hitch.
  // Interaction paths still await the same promise if the user gets there first.
  window.addEventListener("load", () => {
    scheduleIdle(() => {
      void loadAuthFeatures();
      void import("./build-info.js").then(({ mountBuildInfo }) =>
        mountBuildInfo(elements.buildInfo, VERSION),
      );
    });
  });

  return {
    /** The player's options for this game; read them fresh, they change on sign-in. */
    get options() {
      return options;
    },
    beginDeal,
    reopenDeal,
    restoreSavedGame,
    persistGame,
    saveHistory,
    win,
    reachDeadEnd,
    submitDealOutcome,
    showResult,
    closeMenu,
    resumeHint,
  };
}
