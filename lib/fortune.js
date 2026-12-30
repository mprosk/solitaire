/**
 * The Tarot theme's win: three cards dealt along the bottom of the screen and turned over,
 * good news only. Drawn and animated by lib/themes/tarot.css. A tap or a key clears them.
 *
 * On top of an open dialog when that leaves the dialog clear (the result on a phone held
 * upright, or the Themes page, where it was asked for), and under it otherwise.
 */

const FORTUNES = [
  ["sun", "The Sun"],
  ["moon", "The Moon"],
  ["star", "The Star"],
  ["wheel", "The Wheel"],
  ["world", "The World"],
];
const SHOW_MS = 5200;
const FADE_MS = 450;

let clear = null;

export function tellFortune() {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  clear?.();
  const fortune = document.createElement("div");
  fortune.className = "fortune";
  fortune.setAttribute("aria-hidden", "true");
  const deck = [...FORTUNES];
  for (let turn = 0; turn < 3; turn += 1) {
    const [[id, name]] = deck.splice(Math.floor(Math.random() * deck.length), 1);
    const card = document.createElement("div");
    card.className = "fortune-card";
    card.style.setProperty("--turn", turn);
    card.style.setProperty("--picture", `var(--arcana-${id})`);
    card.innerHTML = `<div class="card-back"></div><div class="fortune-front"><i></i><span>${name}</span></div>`;
    fortune.append(card);
  }
  document.body.append(fortune);
  const dialog = document.querySelector("dialog[open]");
  const clearOf = (box) => fortune.lastElementChild.offsetTop > box.getBoundingClientRect().bottom;
  if (dialog && fortune.showPopover && (dialog.matches(".theme-page") || clearOf(dialog))) {
    fortune.popover = "manual";
    fortune.showPopover();
  }

  const stop = () => {
    if (clear !== stop) return;
    clear = null;
    window.clearTimeout(timer);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("keydown", stop, true);
    fortune.style.opacity = "0";
    window.setTimeout(() => fortune.remove(), FADE_MS);
  };
  const timer = window.setTimeout(stop, SHOW_MS);
  clear = stop;
  // Not for the click that started it.
  window.setTimeout(() => {
    if (clear !== stop) return;
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
  }, 300);
}
