/**
 * The Themes page: every theme as a small picture of itself, the current one on a stage of
 * real cards, and its options. Choices apply to the whole app as they're made. Loaded by
 * theme.js when the player opens it.
 */
import { createDeck, cardMarkup } from "./cards.js";
import { celebrateWin } from "./celebrate.js";

const themes = window.guyGamesThemes;
const { THEMES, SHARED_OPTIONS } = themes;

let page = null;

function ensureStyles() {
  if (document.getElementById("gg-themes-css")) return null;
  return new Promise((resolve) => {
    const link = document.createElement("link");
    link.id = "gg-themes-css";
    link.rel = "stylesheet";
    link.href = new URL("theme-picker.css", import.meta.url).href;
    link.onload = link.onerror = resolve;
    document.head.append(link);
  });
}

const currentTheme = () => THEMES.find((theme) => theme.id === themes.state.id);

/** Rank and suit as deck ids: the Queen of spades is "0-11". */
function stageCard(id, classes = "") {
  return cardMarkup(createDeck().find((card) => card.id === id), classes);
}

function stageMarkup() {
  return `
    <div class="theme-stage-cards" aria-hidden="true">
      <div class="card-slot card-back"><span class="stock-count">24</span></div>
      <div>${stageCard("2-6")}</div>
      <div class="theme-stage-run">
        ${stageCard("0-11", "is-covered")}
        ${stageCard("3-10", "is-covered")}
        ${stageCard("2-9")}
      </div>
      <div>${stageCard("1-12")}</div>
    </div>
    <div class="theme-stage-words">
      <h3 data-stage-name></h3>
      <button type="button" class="theme-win" data-win>Play win animation</button>
    </div>`;
}

function tileMarkup(theme) {
  return `
    <label class="theme-tile">
      <input type="radio" name="theme" value="${theme.id}" />
      <span class="theme-tile-view" data-tile="${theme.id}" aria-hidden="true">
        <span class="tp-back"></span>
        <span class="tp-card suit-spades">A</span>
        <span class="tp-card suit-hearts">K</span>
      </span>
      <span class="theme-tile-name">${theme.name}</span>
    </label>`;
}

function optionMarkup(option, value) {
  if (option.kind === "toggle") {
    return `
      <label class="theme-toggle">
        <span>${option.label}</span>
        <input type="checkbox" role="switch" data-toggle="${option.key}" ${value === "on" ? "checked" : ""} />
      </label>`;
  }
  const visual = option.kind === "swatch" ? "is-swatches" : option.key === "back" ? "is-backs" : "is-words";
  return `
    <fieldset class="theme-option ${visual}">
      <legend>${option.label}</legend>
      <div>
        ${option.values
          .map(
            ({ id, name, color }) => `
          <label title="${name}">
            <input type="radio" name="theme-${option.key}" value="${id}" data-option="${option.key}" ${id === value ? "checked" : ""} />
            ${
              visual === "is-swatches"
                ? `<i style="--dot:${color}"></i><span class="theme-sr">${name}</span>`
                : visual === "is-backs"
                  ? `<i class="tp-back" data-back="${id}"></i><span>${name}</span>`
                  : `<span>${name}</span>`
            }
          </label>`,
          )
          .join("")}
      </div>
    </fieldset>`;
}

function renderOptions() {
  const theme = currentTheme();
  const values = themes.valuesFor(theme.id);
  const list = page.querySelector("[data-options]");
  // Redrawing would drop keyboard focus from the choice just made.
  const focused = document.activeElement?.matches?.("[data-options] input")
    ? [document.activeElement.name || document.activeElement.dataset.toggle, document.activeElement.value]
    : null;
  list.innerHTML = [...theme.options, ...SHARED_OPTIONS]
    .map((option) => optionMarkup(option, values[option.key]))
    .join("");
  if (focused) {
    [...list.querySelectorAll("input")]
      .find((input) => (input.name || input.dataset.toggle) === focused[0] && input.value === focused[1])
      ?.focus({ preventScroll: true });
  }
  page.querySelector("[data-reset]").hidden = !themes.state.options[theme.id];
}

/** Tiles and card-back samples wear their own theme inside whichever one the page has on. */
function dressSamples() {
  page.querySelectorAll("[data-tile]").forEach((tile) => themes.dress(tile, tile.dataset.tile));
  page
    .querySelectorAll("[data-back]")
    .forEach((back) => themes.dress(back, themes.state.id, { back: back.dataset.back }));
}

function render() {
  const theme = currentTheme();
  page.querySelector("[data-stage-name]").textContent = theme.name;
  page.querySelector(`input[name="theme"][value="${theme.id}"]`).checked = true;
  renderOptions();
  dressSamples();
}

function build() {
  page = document.createElement("dialog");
  page.className = "theme-page";
  page.setAttribute("aria-labelledby", "theme-page-title");
  page.innerHTML = `
    <div class="theme-page-top">
      <header class="theme-page-bar">
        <button type="button" class="icon-button" data-close aria-label="Close themes">
          <span class="theme-back" aria-hidden="true"></span>
        </button>
        <h2 id="theme-page-title">Themes</h2>
      </header>
      <!-- What the "Quick buttons" option adds to the games, where they put it. Only to look at. -->
      <div class="quick-bar" inert aria-hidden="true">${themes.quickButtons()}</div>
    </div>
    <div class="theme-page-body">
      <section class="theme-stage" aria-live="polite">${stageMarkup()}</section>
      <div class="theme-choices">
        <div class="theme-tiles" role="radiogroup" aria-label="Theme">${THEMES.map(tileMarkup).join("")}</div>
        <section class="theme-panel" aria-label="Options for this theme">
          <div data-options></div>
          <button type="button" class="theme-reset" data-reset hidden>Reset this theme</button>
        </section>
      </div>
    </div>`;

  page.addEventListener("change", (event) => {
    const { target } = event;
    if (target.name === "theme") void themes.setTheme(target.value).then(render);
    else if (target.dataset.option) void themes.setOption(target.dataset.option, target.value).then(render);
    else if (target.dataset.toggle) {
      const { toggle } = target.dataset;
      void themes.setOption(toggle, target.checked ? "on" : "off").then(() => {
        render();
        // The quick buttons may have come up over the switch that turned them on.
        page.querySelector(`[data-toggle="${toggle}"]`).scrollIntoView({ block: "nearest" });
      });
    }
  });
  page.addEventListener("click", (event) => {
    if (event.target.closest("[data-close]")) page.close();
    else if (event.target.closest("[data-win]")) celebrateWin(page.querySelector(".theme-stage"));
    else if (event.target.closest("[data-reset]")) void themes.resetOptions().then(render);
  });
  // A change from another tab while this is open.
  window.addEventListener("guygames:theme", () => {
    if (page.open) render();
  });
  document.body.append(page);
}

export async function openThemePicker() {
  await ensureStyles();
  if (!page) build();
  if (page.open) return;
  render();
  page.showModal();
  // The stage and the current tile are ready now; the other tiles fill in as they load.
  await Promise.all(THEMES.map((theme) => themes.loadStylesheet(theme.id)));
}
