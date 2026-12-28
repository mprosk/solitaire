/**
 * Shared full-page leaderboard used by the picker (game dropdown) and game apps (fixed slug).
 */
import { GAMES } from "./games.js";
import { createHistoryChart } from "./leaderboard-chart.js";
import { fetchLeaderboardBoard, fetchLeaderboardHistory, LEADERBOARD_SORT_KEYS } from "./supabase.js";

/** Chart windows offered above the board, in days (null = all time). */
const HISTORY_RANGES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: null, label: "All" },
];

function ensurePage() {
  let page = document.getElementById("gg-leaderboard-page");
  if (page) return page;

  const wrap = document.createElement("div");
  wrap.innerHTML = `
<section id="gg-leaderboard-page" class="leaderboard-page" hidden aria-hidden="true">
  <header class="leaderboard-page-topbar">
    <button type="button" class="icon-button" data-gg-close-leaderboard aria-label="Back">
      <span class="back-glyph" aria-hidden="true"></span>
    </button>
    <h2>Leaderboard</h2>
    <span class="leaderboard-topbar-spacer" aria-hidden="true"></span>
  </header>
  <div class="leaderboard-page-body">
    <div class="leaderboard-toolbar">
      <div class="gg-field" data-gg-game-field>
        <label for="gg-leaderboard-game">Game</label>
        <select id="gg-leaderboard-game"></select>
      </div>
    </div>
    <div class="leaderboard-table-wrap">
      <table class="leaderboard-table" aria-label="Leaderboard">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Player</th>
            <th scope="col" class="sortable" data-sort="wins">Wins</th>
            <th scope="col" class="sortable" data-sort="losses">Losses</th>
            <th scope="col" class="sortable" data-sort="win_rate">Win %</th>
            <th scope="col" class="sortable" data-sort="score_total">Score</th>
            <th scope="col" class="sortable" data-sort="score_avg">Avg</th>
            <th scope="col" class="sortable" data-sort="games_played">Games</th>
          </tr>
        </thead>
        <tbody data-gg-leaderboard-body></tbody>
      </table>
    </div>
    <div class="leaderboard-you-block" data-gg-leaderboard-you hidden>
      <h3>Your ranking</h3>
      <div class="leaderboard-table-wrap">
        <table class="leaderboard-table">
          <tbody data-gg-leaderboard-you-body></tbody>
        </table>
      </div>
    </div>
    <section class="leaderboard-history" data-gg-history hidden>
      <div class="leaderboard-history-head">
        <h3>Wins over time</h3>
        <div class="leaderboard-history-range" role="group" aria-label="Time range">
          ${HISTORY_RANGES.map(
            (r, i) => `<button type="button" data-gg-history-range="${i}" aria-pressed="false">${r.label}</button>`,
          ).join("")}
        </div>
      </div>
      <div data-gg-history-chart></div>
      <p class="leaderboard-history-status" data-gg-history-status hidden></p>
    </section>
    <p class="leaderboard-status" data-gg-leaderboard-status hidden></p>
    <p class="leaderboard-empty" data-gg-leaderboard-empty hidden>No ranked players yet for this game.</p>
  </div>
</section>`.trim();

  page = wrap.firstElementChild;
  document.body.appendChild(page);
  return page;
}

function formatWinRate(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return `${Math.round(Number(value) * 1000) / 10}%`;
}

function formatAvgScore(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function rowHtml(row) {
  const losses = row.losses_display ?? row.losses + row.forfeits;
  return `
<tr class="${row.is_viewer ? "is-you" : ""}">
  <td>${row.rank}</td>
  <td data-gg-player="${escapeHtml(row.screen_name || "")}"><span class="leaderboard-swatch" aria-hidden="true"></span>${escapeHtml(row.screen_name || "—")}</td>
  <td>${row.wins}</td>
  <td>${losses}</td>
  <td>${formatWinRate(row.win_rate)}</td>
  <td>${row.score_total}</td>
  <td>${formatAvgScore(row.score_avg)}</td>
  <td>${row.games_played}</td>
</tr>`;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * @param {{
 *   gameSlug?: string,
 *   games?: { slug: string, name: string }[],
 *   defaultSort?: string,
 * }} [config]
 */
export function createLeaderboardUi(config = {}) {
  const page = ensurePage();
  const gameField = page.querySelector("[data-gg-game-field]");
  const gameSelect = page.querySelector("#gg-leaderboard-game");
  const body = page.querySelector("[data-gg-leaderboard-body]");
  const youBlock = page.querySelector("[data-gg-leaderboard-you]");
  const youBody = page.querySelector("[data-gg-leaderboard-you-body]");
  const status = page.querySelector("[data-gg-leaderboard-status]");
  const empty = page.querySelector("[data-gg-leaderboard-empty]");
  const sortHeaders = [...page.querySelectorAll("th.sortable")];
  const history = page.querySelector("[data-gg-history]");
  const historyStatus = page.querySelector("[data-gg-history-status]");
  const rangeButtons = [...page.querySelectorAll("[data-gg-history-range]")];
  const chart = createHistoryChart(page.querySelector("[data-gg-history-chart]"));

  const games = config.games ?? GAMES;
  const fixedSlug = config.gameSlug || null;
  let sortKey = config.defaultSort || "wins";
  let currentSlug = fixedSlug || games[0]?.slug || "hated-game";
  let open = false;
  let rangeIndex = 1;
  // Bumped on every load, so a slow response for an old game/sort/range is dropped.
  let loadToken = 0;

  gameSelect.innerHTML = games
    .map((game) => `<option value="${game.slug}">${escapeHtml(game.name)}</option>`)
    .join("");

  // Games open on their own slug but keep the dropdown so players can browse others.
  gameField.hidden = false;
  gameSelect.value = currentSlug;

  function paintSortHeaders() {
    rangeButtons.forEach((btn, i) => {
    btn.addEventListener("click", () => {
      if (i === rangeIndex) return;
      rangeIndex = i;
      reloadHistory(++loadToken);
    });
  });

  sortHeaders.forEach((th) => {
      th.classList.toggle("is-active", th.dataset.sort === sortKey);
    });
  }

  function closePage() {
    if (!open) return;
    open = false;
    page.hidden = true;
    page.setAttribute("aria-hidden", "true");
    page.classList.remove("is-open");
    document.body.classList.remove("leaderboard-open");
  }

  function openPage() {
    open = true;
    page.hidden = false;
    page.setAttribute("aria-hidden", "false");
    page.classList.add("is-open");
    document.body.classList.add("leaderboard-open");
    page.querySelector("[data-gg-close-leaderboard]")?.focus();
    reload();
  }

  function paintRange() {
    rangeButtons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(i === rangeIndex)));
  }

  /** Colour swatch beside each table name that has a line on the chart. */
  function paintSwatches(colors) {
    page.querySelectorAll("[data-gg-player]").forEach((cell) => {
      const swatch = cell.querySelector(".leaderboard-swatch");
      const color = colors.get(cell.dataset.ggPlayer);
      swatch.style.background = color || "";
      swatch.hidden = !color;
    });
  }

  async function reloadHistory(token) {
    const { days } = HISTORY_RANGES[rangeIndex];
    paintRange();
    historyStatus.hidden = false;
    historyStatus.textContent = "Loading…";
    const { players, error } = await fetchLeaderboardHistory(currentSlug, sortKey, days);
    if (token !== loadToken) return;
    if (error) {
      historyStatus.textContent = error.message;
      return;
    }
    const anyGames = players.some((p) => p.games.length);
    historyStatus.hidden = anyGames;
    if (!anyGames) historyStatus.textContent = "No wins in this time range.";
    paintSwatches(chart.render(players, days));
  }

  async function reload() {
    const token = ++loadToken;
    history.hidden = true;
    status.hidden = false;
    status.textContent = "Loading…";
    empty.hidden = true;
    body.innerHTML = "";
    youBody.innerHTML = "";
    youBlock.hidden = true;
    paintSortHeaders();

    const { top, me, error } = await fetchLeaderboardBoard(currentSlug, sortKey);
    if (token !== loadToken) return;
    status.hidden = true;

    if (error) {
      status.hidden = false;
      status.textContent = error.message || "Could not load leaderboard.";
      return;
    }

    if (!top.length) {
      empty.hidden = false;
      return;
    }

    body.innerHTML = top.map(rowHtml).join("");

    if (me) {
      youBlock.hidden = false;
      youBody.innerHTML = rowHtml(me);
    }
    paintSwatches(new Map());

    // Shown once the board is, so the chart can't sit over an empty or failed board.
    history.hidden = false;
    reloadHistory(token);
  }

  gameSelect.addEventListener("change", () => {
    currentSlug = gameSelect.value;
    reload();
  });

  rangeButtons.forEach((btn, i) => {
    btn.addEventListener("click", () => {
      if (i === rangeIndex) return;
      rangeIndex = i;
      reloadHistory(++loadToken);
    });
  });

  sortHeaders.forEach((th) => {
    th.addEventListener("click", () => {
      const next = th.dataset.sort;
      if (!LEADERBOARD_SORT_KEYS.includes(next)) return;
      sortKey = next;
      reload();
    });
  });

  page.querySelectorAll("[data-gg-close-leaderboard]").forEach((btn) => {
    btn.addEventListener("click", closePage);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      closePage();
    }
  });

  return {
    open(overrides = {}) {
      if (overrides.gameSlug) {
        currentSlug = overrides.gameSlug;
      } else if (fixedSlug) {
        currentSlug = fixedSlug;
      }
      gameSelect.value = currentSlug;
      if (LEADERBOARD_SORT_KEYS.includes(overrides.sortKey)) {
        sortKey = overrides.sortKey;
      }
      openPage();
    },
    close: closePage,
  };
}
