import { VERSION } from "./lib/version.js";

const menu = document.querySelector("#menu-drawer");
const menuBackdrop = document.querySelector("#menu-backdrop");
const menuButton = document.querySelector("#menu-button");

let account = null;
let leaderboard = null;
let authFeaturesPromise = null;

function loadAuthFeatures() {
  if (authFeaturesPromise) return authFeaturesPromise;
  if (!document.getElementById("gg-ui-css")) {
    const link = document.createElement("link");
    link.id = "gg-ui-css";
    link.rel = "stylesheet";
    link.href = "lib/guygames-ui.css";
    document.head.append(link);
  }
  authFeaturesPromise = Promise.all([
    import("./lib/account-ui.js"),
    import("./lib/leaderboard-ui.js"),
  ]).then(([accountUi, leaderboardUi]) => {
    leaderboard = leaderboardUi.createLeaderboardUi({ defaultSort: "wins" });
    account = accountUi.mountAccountUi({
      loginButton: document.querySelector("#menu-login"),
      logoutButton: document.querySelector("#menu-logout"),
      screenNameEl: document.querySelector("[data-gg-screen-name]"),
    });
    return { account, leaderboard };
  });
  return authFeaturesPromise;
}

/*
 * Game order: most played lately first. The HTML lists the games in a fixed default
 * order, which stands whenever there's nothing better (first visit offline, server
 * down). The last order fetched is kept on the device and applied at startup, so the
 * list never waits on the network; a fresh one is fetched after load for next time.
 */
const GAME_ORDER_KEY = "guygames:game-order";
const POPULARITY_DAYS = 14;
const gameList = document.querySelector(".game-list");

/** The game links above the divider (the Scorekeeper and Hazel’s Game stay put), slug by link. */
function gameLinks() {
  const links = new Map();
  for (const link of gameList.querySelectorAll("a.game-link:not(.game-divider ~ a)")) {
    const match = /^\.\/([a-z0-9-]+)\/$/.exec(link.getAttribute("href") ?? "");
    if (match) links.set(match[1], link);
  }
  return links;
}

const DEFAULT_GAME_ORDER = [...gameLinks().keys()];

function savedGameOrder() {
  try {
    const order = JSON.parse(window.localStorage.getItem(GAME_ORDER_KEY));
    return Array.isArray(order) ? order : null;
  } catch {
    return null;
  }
}

/** Put the game links in `order`; games it doesn't name keep their default order after it. */
function applyGameOrder(order) {
  const links = gameLinks();
  const rank = (slug) => {
    const index = order.indexOf(slug);
    return index === -1 ? order.length + DEFAULT_GAME_ORDER.indexOf(slug) : index;
  };
  const sorted = [...links.keys()].sort((a, b) => rank(a) - rank(b));
  // Re-insert in front of whatever follows the last game (the divider), so it stays put.
  const anchor = [...links.values()].at(-1)?.nextSibling ?? null;
  for (const slug of sorted) gameList.insertBefore(links.get(slug), anchor);
}

async function refreshGameOrder() {
  const { fetchGamePopularity } = await import("./lib/supabase.js");
  const { plays, error } = await fetchGamePopularity(POPULARITY_DAYS);
  if (error || !plays) return;
  const order = [...DEFAULT_GAME_ORDER].sort(
    (a, b) =>
      (plays.get(b) ?? 0) - (plays.get(a) ?? 0) ||
      DEFAULT_GAME_ORDER.indexOf(a) - DEFAULT_GAME_ORDER.indexOf(b),
  );
  const hadSaved = savedGameOrder() !== null;
  try {
    window.localStorage.setItem(GAME_ORDER_KEY, JSON.stringify(order));
  } catch {
    // Storage full or blocked: the order just won't carry over.
  }
  // Only reshuffle what's on screen the first time; after that it waits for the next
  // visit, so the list doesn't move under the player's finger.
  if (!hadSaved) applyGameOrder(order);
}

const initialGameOrder = savedGameOrder();
if (initialGameOrder) applyGameOrder(initialGameOrder);

function openMenu() {
  menu.classList.add("is-open");
  menu.setAttribute("aria-hidden", "false");
  menuBackdrop.hidden = false;
  menuButton.setAttribute("aria-expanded", "true");
}

function closeMenu() {
  menu.classList.remove("is-open");
  menu.setAttribute("aria-hidden", "true");
  menuBackdrop.hidden = true;
  menuButton.setAttribute("aria-expanded", "false");
}

function scheduleIdle(callback) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(callback, { timeout: 4000 });
  } else {
    window.setTimeout(callback, 1);
  }
}

menuButton.addEventListener("click", openMenu);
document.querySelector("#close-menu").addEventListener("click", closeMenu);
menuBackdrop.addEventListener("click", closeMenu);
document.querySelector("#menu-login").addEventListener("click", closeMenu);
document.querySelector("#menu-logout").addEventListener("click", closeMenu);
document.querySelector("#show-leaderboard").addEventListener("click", () => {
  closeMenu();
  // Open on the game the player came back from, if any.
  void Promise.all([loadAuthFeatures(), import("./lib/games.js")]).then(
    ([{ leaderboard: board }, { lastGameSlug }]) => board.open({ gameSlug: lastGameSlug() }),
  );
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.classList.contains("is-open")) {
    closeMenu();
  }
});

document.querySelector("#build-info").textContent = VERSION;

// Magic links land here with the session in the URL hash. Load auth right away so
// supabase-js stores it before the player can tap into a game and drop the hash.
if (/[#&](access_token|error_description)=/.test(window.location.hash)) {
  void loadAuthFeatures();
}

// After first paint: quietly warm auth + version hash so menu/login never hitch.
window.addEventListener("load", () => {
  scheduleIdle(() => {
    void loadAuthFeatures();
    void refreshGameOrder().catch(() => {});
    void import("./lib/build-info.js").then(({ mountBuildInfo }) =>
      mountBuildInfo(document.querySelector("#build-info"), VERSION),
    );
  });
});
