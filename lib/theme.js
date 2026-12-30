/**
 * The player's theme, for every page: which one, its options, and putting it on the page.
 *
 * A plain script in the <head>, after the stylesheets, so the theme is on before the first
 * paint. It only holds the catalog and the switch; the Themes page (theme-picker.js) loads
 * when it's opened. The choice stays on this device: it isn't part of the player's account.
 *
 * A theme is a stylesheet, lib/themes/<id>.css, that overrides the tokens in theme-base.css.
 * The page's <html> gets data-theme="<id>" and one data-x-<option>="<value>" per option.
 * To add one: write the stylesheet and add an entry to THEMES. The service worker picks up
 * new files by itself.
 */
(() => {
  "use strict";

  const BASE = new URL(".", document.currentScript.src).href;
  const STORAGE_KEY = "guygames:theme";
  const root = document.documentElement;

  /** A choice shown as a row of color dots. */
  const swatches = (key, label, values) => ({
    key,
    label,
    kind: "swatch",
    values: values.map(([id, name, color]) => ({ id, name, color })),
  });
  /** A choice shown as a row of words. */
  const choice = (key, label, values) => ({
    key,
    label,
    kind: "choice",
    values: values.map(([id, name]) => ({ id, name })),
  });
  const toggle = (key, label, on = true) => ({
    key,
    label,
    kind: "toggle",
    values: on ? [{ id: "on" }, { id: "off" }] : [{ id: "off" }, { id: "on" }],
  });
  /** New, Hint and Undo in reach (quick-bar in theme-base.css). */
  const quickBar = (on) => toggle("bar", "Quick buttons", on);

  /**
   * Every option's first value is its default. `chrome` is the browser's own bar color,
   * by the option it depends on. `scene` is how many pieces the backdrop is made of. `pips`
   * means the stylesheet draws its own suits (--pip-spades and so on).
   */
  const THEMES = [
    {
      id: "classic",
      name: "Classic",
      options: [
        swatches("felt", "Felt", [
          ["green", "Green", "#18563d"],
          ["red", "Dark red", "#6b1a24"],
          ["navy", "Navy", "#1c3558"],
          ["plum", "Plum", "#4a2450"],
          ["charcoal", "Charcoal", "#34383b"],
          ["camel", "Camel", "#8a6337"],
        ]),
        choice("back", "Card back", [
          ["lattice", "Lattice"],
          ["argyle", "Argyle"],
          ["scales", "Scales"],
          ["pinstripe", "Pinstripe"],
          ["medallion", "Medallion"],
        ]),
        swatches("ink", "Back color", [
          ["blue", "Blue", "#173e78"],
          ["red", "Red", "#8c1f2c"],
          ["green", "Green", "#175239"],
          ["black", "Black", "#24272b"],
          ["gold", "Gold", "#96702a"],
        ]),
        toggle("weave", "Woven felt", false),
        quickBar(false),
      ],
      chrome: {
        key: "felt",
        green: "#123d2c",
        red: "#48121a",
        navy: "#14263f",
        plum: "#341a39",
        charcoal: "#25282a",
        camel: "#624626",
      },
    },
    {
      id: "slate",
      name: "Slate",
      options: [
        swatches("accent", "Accent", [
          ["coral", "Coral", "#ff7676"],
          ["amber", "Amber", "#ffb84d"],
          ["mint", "Mint", "#5fd6a8"],
          ["sky", "Sky", "#6db8ff"],
          ["violet", "Violet", "#b79bff"],
        ]),
        choice("shade", "Background", [
          ["slate", "Slate"],
          ["black", "Black"],
          ["paper", "Paper"],
        ]),
        choice("face", "Card faces", [
          ["center", "Centered"],
          ["corner", "Corner"],
        ]),
        toggle("reach", "Board within thumb’s reach", false),
        quickBar(true),
      ],
      chrome: { key: "shade", slate: "#2d2d2d", black: "#000000", paper: "#ecebe8" },
    },
    {
      id: "phosphor",
      name: "Phosphor",
      pips: true,
      options: [
        swatches("tube", "Tube", [
          ["green", "Green", "#4dff88"],
          ["amber", "Amber", "#ffb000"],
          ["ice", "Ice", "#8fe3ff"],
        ]),
        toggle("scan", "Scanlines"),
        quickBar(true),
      ],
      chrome: { key: "tube", green: "#06140b", amber: "#160e02", ice: "#06131a" },
    },
    {
      id: "desktop",
      name: "Desktop ’95",
      pips: true,
      options: [
        swatches("wall", "Wallpaper", [
          ["green", "Baize", "#007a3d"],
          ["teal", "Teal", "#008080"],
          ["plum", "Plum", "#5c2a5c"],
          ["sky", "Sky", "#3a78c2"],
        ]),
        choice("back", "Card back", [
          ["weave", "Weave"],
          ["bricks", "Bricks"],
          ["flowers", "Flowers"],
          ["robots", "Robots"],
        ]),
        quickBar(true),
      ],
      chrome: "#000080",
    },
    {
      id: "stargazer",
      name: "Stargazer",
      options: [
        swatches("metal", "Metal", [
          ["gold", "Gold", "#e6c477"],
          ["silver", "Silver", "#cfd8e6"],
          ["copper", "Copper", "#e8a184"],
        ]),
        choice("sky", "Sky", [
          ["midnight", "Midnight"],
          ["aurora", "Aurora"],
          ["dusk", "Dusk"],
        ]),
        toggle("motion", "Twinkling stars"),
        quickBar(false),
      ],
      chrome: { key: "sky", midnight: "#0a1030", aurora: "#07202b", dusk: "#261437" },
      scene: 26,
    },
    {
      id: "nightdrive",
      name: "Night Drive",
      options: [
        swatches("glow", "Neon", [
          ["sunset", "Sunset", "linear-gradient(135deg,#ff4fa3 50%,#35e0ff 50%)"],
          ["lagoon", "Lagoon", "linear-gradient(135deg,#3dffc5 50%,#a98bff 50%)"],
          ["ember", "Ember", "linear-gradient(135deg,#ff6a3d 50%,#ffd23f 50%)"],
        ]),
        toggle("motion", "Moving road"),
        quickBar(true),
      ],
      chrome: { key: "glow", sunset: "#150a2e", lagoon: "#061a2b", ember: "#1d0a14" },
      scene: 2,
    },
    {
      id: "edition",
      name: "Daily Edition",
      options: [
        choice("paper", "Paper", [
          ["morning", "Morning"],
          ["salmon", "Markets"],
          ["late", "Late night"],
        ]),
        choice("back", "Card back", [
          ["halftone", "Halftone"],
          ["columns", "Newsprint"],
          ["crossword", "Crossword"],
        ]),
        quickBar(false),
      ],
      chrome: { key: "paper", morning: "#efe9dc", salmon: "#f6d9c4", late: "#1d1c1a" },
    },
    {
      id: "atomic",
      name: "Atomic",
      pips: true,
      options: [
        swatches("palette", "Palette", [
          ["lagoon", "Lagoon", "#1f8a8c"],
          ["tangerine", "Tangerine", "#d9622b"],
          ["avocado", "Avocado", "#7a8b3a"],
          ["flamingo", "Flamingo", "#d9788a"],
        ]),
        choice("back", "Card back", [
          ["starburst", "Starburst"],
          ["harlequin", "Harlequin"],
          ["boomerang", "Boomerang"],
        ]),
        quickBar(true),
      ],
      chrome: { key: "palette", lagoon: "#17696b", tangerine: "#ad4a1d", avocado: "#5d6b2a", flamingo: "#b55a6c" },
    },
    {
      id: "tarot",
      name: "Tarot",
      pips: true,
      options: [
        swatches("cloth", "Cloth", [
          ["wine", "Wine", "#64202f"],
          ["black", "Black", "#2a222f"],
          ["violet", "Violet", "#48306b"],
          ["moss", "Moss", "#33503b"],
        ]),
        choice("deck", "Cards", [
          ["painted", "Painted"],
          ["woodcut", "Woodcut"],
          ["gilt", "Gilt"],
        ]),
        choice("symbols", "Suits", [
          ["tarot", "Tarot"],
          ["cards", "Playing cards"],
        ]),
        choice("back", "Card back", [
          ["palm", "Palm"],
          ["moth", "Moth"],
          ["stars", "Stars"],
        ]),
        toggle("motion", "Candlelight"),
        quickBar(false),
      ],
      chrome: { key: "cloth", wine: "#270a12", black: "#0f0c12", violet: "#1a0f2b", moss: "#101b13" },
      scene: 16,
    },
  ];

  /** Holds in every theme. */
  const SHARED_OPTIONS = [
    choice("suits", "Suit colors", [
      ["two", "Two"],
      ["four", "Four"],
    ]),
  ];

  const byId = new Map(THEMES.map((theme) => [theme.id, theme]));

  // ---- What the player chose ----

  /**
   * @typedef {object} ThemeState
   * @property {string} id
   * @property {Record<string, Record<string, string>>} options Changed options, by theme,
   *   so each theme comes back the way the player left it. Defaults aren't stored.
   * @property {Record<string, string>} shared
   */

  function cleanValues(options, saved) {
    const clean = {};
    for (const option of options) {
      const value = saved?.[option.key];
      if (value === option.values[0].id) continue;
      if (option.values.some((candidate) => candidate.id === value)) clean[option.key] = value;
    }
    return clean;
  }

  /** Whatever was saved, minus anything this build doesn't know. */
  function normalize(saved) {
    const options = {};
    for (const theme of THEMES) {
      const clean = cleanValues(theme.options, saved?.options?.[theme.id]);
      if (Object.keys(clean).length) options[theme.id] = clean;
    }
    return {
      id: byId.has(saved?.id) ? saved.id : THEMES[0].id,
      options,
      shared: cleanValues(SHARED_OPTIONS, saved?.shared),
    };
  }

  function load() {
    try {
      return normalize(JSON.parse(window.localStorage.getItem(STORAGE_KEY)));
    } catch {
      return normalize(null);
    }
  }

  function save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // The theme still holds until the page closes.
    }
  }

  let state = load();

  /** Every option of a theme with its value, saved or default. */
  function valuesFor(id) {
    const values = {};
    for (const option of byId.get(id).options) {
      values[option.key] = state.options[id]?.[option.key] ?? option.values[0].id;
    }
    for (const option of SHARED_OPTIONS) {
      values[option.key] = state.shared[option.key] ?? option.values[0].id;
    }
    return values;
  }

  // ---- Putting it on the page ----

  /** Marks an element (the page, or a preview) as wearing a theme with its saved options. */
  function dress(element, id, overrides = {}) {
    for (const name of element.getAttributeNames()) {
      if (name.startsWith("data-x-")) element.removeAttribute(name);
    }
    element.dataset.theme = id;
    element.toggleAttribute("data-pips", Boolean(byId.get(id).pips));
    const values = { ...valuesFor(id), ...overrides };
    for (const [key, value] of Object.entries(values)) element.setAttribute(`data-x-${key}`, value);
    return values;
  }

  const stylesheetUrl = (id) => `${BASE}themes/${id}.css`;
  const stylesheets = new Map();

  /** Classic as it comes needs nothing beyond theme-base.css. */
  function needsStylesheet(id) {
    return id !== "classic" || Boolean(state.options.classic);
  }

  /** Resolves once the theme's stylesheet is in effect (or couldn't load: offline, first visit). */
  function loadStylesheet(id) {
    if (!stylesheets.has(id)) {
      stylesheets.set(
        id,
        new Promise((resolve) => {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = stylesheetUrl(id);
          link.onload = () => resolve(true);
          link.onerror = () => {
            stylesheets.delete(id);
            link.remove();
            resolve(false);
          };
          document.head.append(link);
        }),
      );
    }
    return stylesheets.get(id);
  }

  let scene = null;

  /**
   * The backdrop some themes draw behind the board: a fixed layer of empty pieces, spread
   * out by --a, --b and --c (three even-looking fractions of 1), that the theme's stylesheet
   * turns into stars or snow.
   */
  function drawScene(theme) {
    if (!document.body) return;
    if (scene?.dataset.scene === theme.id) return;
    scene?.remove();
    scene = null;
    if (!theme.scene) return;
    scene = document.createElement("div");
    scene.className = "theme-scene";
    scene.dataset.scene = theme.id;
    scene.setAttribute("aria-hidden", "true");
    for (let index = 0; index < theme.scene; index += 1) {
      const piece = document.createElement("i");
      const spread = (step) => ((index + 1) * step) % 1;
      piece.style.cssText = `--a:${spread(0.618034).toFixed(3)};--b:${spread(0.754878).toFixed(3)};--c:${spread(0.569841).toFixed(3)}`;
      scene.append(piece);
    }
    document.body.prepend(scene);
  }

  function wear() {
    const theme = byId.get(state.id);
    const values = dress(root, theme.id);
    const chrome = typeof theme.chrome === "string" ? theme.chrome : theme.chrome[values[theme.chrome.key]];
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", chrome);
    drawScene(theme);
    nameSuits();
  }

  let applying = 0;

  async function apply() {
    const turn = ++applying;
    if (needsStylesheet(state.id)) await loadStylesheet(state.id);
    if (turn !== applying) return; // The player has already picked another.
    wear();
    window.dispatchEvent(new CustomEvent("guygames:theme"));
    // Boards that measure themselves lay out again: a theme can change the room they have.
    window.dispatchEvent(new Event("resize"));
  }

  /** The player changed something. */
  function change() {
    save();
    return apply();
  }

  function optionOwner(key) {
    return SHARED_OPTIONS.some((option) => option.key === key) ? "shared" : "theme";
  }

  const api = {
    THEMES,
    SHARED_OPTIONS,
    get state() {
      return state;
    },
    valuesFor,
    dress,
    loadStylesheet,
    setTheme(id) {
      if (!byId.has(id)) return Promise.resolve();
      state.id = id;
      return change();
    },
    /** Set an option of the current theme, or one every theme shares. */
    setOption(key, value) {
      const shared = optionOwner(key) === "shared";
      const options = shared ? SHARED_OPTIONS : byId.get(state.id).options;
      const saved = shared ? state.shared : (state.options[state.id] ?? {});
      const next = cleanValues(options, { ...saved, [key]: value });
      if (shared) state.shared = next;
      else if (Object.keys(next).length) state.options[state.id] = next;
      else delete state.options[state.id];
      return change();
    },
    /** Put the current theme's own options back the way they came. */
    resetOptions() {
      delete state.options[state.id];
      return change();
    },
    quickButtons,
  };
  window.guyGamesThemes = api;

  // Written into the page as it's parsed, the stylesheet holds the first paint until it's in.
  // (One added by script wouldn't, and the page would flash green on its way to the theme.)
  if (needsStylesheet(state.id)) {
    document.write(`<link rel="stylesheet" href="${stylesheetUrl(state.id)}">`);
    stylesheets.set(state.id, Promise.resolve(true));
  }
  wear();

  // ---- Suits by other names ----

  /** Tarot's suits, by the playing-card suit each stands for. */
  const TAROT_SUITS = { spade: "sword", heart: "cup", club: "wand", diamond: "pentacle" };
  const SUIT_OF = { "♠": "spade", "♥": "heart", "♣": "club", "♦": "diamond" };
  /** The game's own words, for when the suits change back. */
  const ownWords = new WeakMap();

  function inTarotSuits(text) {
    return text
      .replace(/(\d+|[AJQK])([♠♥♣♦])(?=( (?:\d+|[AJQK])[♠♥♣♦])?)/g, (_, rank, symbol, next) =>
        `${rank} of ${TAROT_SUITS[SUIT_OF[symbol]]}s${next ? "," : ""}`,
      )
      .replace(/\b(spade|heart|club|diamond)(?=s?\b)/gi, (word) => {
        const name = TAROT_SUITS[word.toLowerCase()];
        return word[0] < "a" ? name[0].toUpperCase() + name.slice(1) : name;
      });
  }

  /** The status line and the rules name suits the way the cards show them. */
  function nameSuits() {
    const tarot = root.dataset.xSymbols === "tarot";
    for (const place of document.querySelectorAll("#status, .rules-copy")) {
      const walker = document.createTreeWalker(place, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!ownWords.has(node)) {
          if (!tarot) continue;
          ownWords.set(node, node.data);
        }
        const text = tarot ? inTarotSuits(ownWords.get(node)) : ownWords.get(node);
        if (node.data !== text) node.data = text;
      }
    }
  }

  // ---- Quick buttons and the ways into the Themes page ----

  const ICONS = {
    "new-game":
      '<path d="M4.6 14.4A7.8 7.8 0 0 1 17 6.2l1.4 1.3M19.4 9.6A7.8 7.8 0 0 1 7 17.8l-1.4-1.3"/><path class="fill" d="M19.9 3.7v5.2h-5.2zM4.1 20.3v-5.2h5.2z"/>',
    hint: '<path d="M9.2 17.5h5.6M10 20.5h4M12 3.5a6 6 0 0 0-3.6 10.8c.6.5.9 1.1.9 1.8h5.4c0-.7.3-1.3.9-1.8A6 6 0 0 0 12 3.5z"/>',
    undo: '<path d="M6.5 10.5h7.7a5 5 0 0 1 5 5V18"/><path class="fill" d="M10.2 5v11L3.5 10.5z"/>',
    themes:
      '<path class="fill" fill-rule="evenodd" d="M12 3a9 9 0 0 0 0 18c1.3 0 2-.9 2-1.9 0-1.3-1.1-1.5-1.1-2.7 0-.9.7-1.6 1.8-1.6h2.1A4.2 4.2 0 0 0 21 10.7C21 6.3 17 3 12 3zM6.9 13.3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm2.5-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5.2 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm2.7 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/>',
  };
  const icon = (name) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;

  /** New, Hint and Undo. The Themes page shows a copy of them too. */
  function quickButtons() {
    return [
      ["new-game", "New"],
      ["hint", "Hint"],
      ["undo", "Undo"],
    ]
      .map(
        ([id, label]) =>
          `<button type="button" data-press="${id}">${icon(id)}<span>${label}</span></button>`,
      )
      .join("");
  }

  /** Games only: buttons that press the menu's own New game, Hint and Undo. */
  function addQuickBar() {
    if (!document.querySelector("#undo")) return;
    const bar = document.createElement("nav");
    bar.className = "quick-bar";
    bar.setAttribute("aria-label", "Quick buttons");
    bar.innerHTML = quickButtons();
    bar.addEventListener("click", (event) => {
      const id = event.target.closest("[data-press]")?.dataset.press;
      if (id) document.getElementById(id).click();
    });
    document.querySelector("header.topbar").after(bar);
    root.classList.add("has-quick-bar");
  }

  /** The picker, account and Scorekeeper have a free corner; in games, Slate shows its own. */
  function addPaletteButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button palette-button";
    button.dataset.openThemes = "";
    button.setAttribute("aria-label", "Themes");
    button.innerHTML = icon("themes");
    const spacer = document.querySelector(".topbar .topbar-spacer");
    if (spacer) spacer.replaceWith(button);
    else document.querySelector(".topbar")?.append(button);
  }

  function openThemes() {
    document.querySelector("#menu-drawer.is-open #close-menu")?.click();
    void import(`${BASE}theme-picker.js`).then(({ openThemePicker }) => openThemePicker());
  }

  document.addEventListener("DOMContentLoaded", () => {
    drawScene(byId.get(state.id));
    nameSuits();
    // Each new message is a new text node, renamed before it's painted.
    const status = document.querySelector("#status");
    if (status) new MutationObserver(nameSuits).observe(status, { childList: true });
    addQuickBar();
    addPaletteButton();
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-open-themes], #show-themes")) openThemes();
  });

  // Changed in another tab, or on another page before coming back to this one.
  function catchUp() {
    const latest = load();
    if (JSON.stringify(latest) === JSON.stringify(state)) return;
    state = latest;
    void apply();
  }
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) catchUp();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) catchUp();
  });
})();
