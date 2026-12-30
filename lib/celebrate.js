/**
 * What happens on a win: confetti cut to suit the theme, or, on the old desktop, the cards
 * bouncing off the bottom of the screen. Tarot tells the winner's fortune as well.
 */
import { launchConfetti } from "./confetti.js";

/** The theme's own colors, as they stand with the player's options. */
function tokens(...names) {
  const style = getComputedStyle(document.documentElement);
  return names.map((name) => style.getPropertyValue(name).trim()).filter(Boolean);
}

const STYLES = {
  slate: () => ({ colors: tokens("--slate-accent", "--slate-text", "--slate-card"), shapes: ["dot"], size: 1.3 }),
  phosphor: () => ({
    colors: tokens("--lit"),
    shapes: ["suit"],
    motion: "fall",
    size: 1.2,
    font: '"VT323", monospace',
  }),
  stargazer: () => ({ colors: [...tokens("--metal", "--metal", "--red"), "#ffffff"], shapes: ["star", "star", "dot"], size: 1.1 }),
  nightdrive: () => ({ colors: [...tokens("--hot", "--cool", "--gold"), "#ffffff"], shapes: ["spark"], size: 1.3 }),
  edition: () => ({ colors: tokens("--press", "--sheet", "--red"), shapes: ["strip"], size: 1.2 }),
  atomic: () => ({ colors: tokens("--pop", "--back", "--paper", "--main-light", "--red"), shapes: ["burst", "burst", "dot", "petal"], size: 1.4 }),
  tarot: () => ({ colors: [...tokens("--gilt", "--gold", "--parchment"), "#c8455a"], shapes: ["star", "star", "dot"], size: 1.1 }),
};

/** @param {Element} [board] The card area. */
export function celebrateWin(board) {
  const root = document.documentElement;
  if (root.dataset.theme === "desktop") {
    void import("./cascade.js")
      .then(({ launchCascade }) => launchCascade(board))
      .catch(() => launchConfetti(board));
    return;
  }
  if (root.dataset.theme === "tarot") {
    void import("./fortune.js")
      .then(({ tellFortune }) => tellFortune())
      .catch(() => {});
  }
  launchConfetti(board, STYLES[root.dataset.theme]?.());
}
