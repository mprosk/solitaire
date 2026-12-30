/**
 * The old desktop's win: cards leave the foundations one by one and bounce off the bottom
 * of the screen, each leaving its trail behind. A tap or a key ends it early.
 *
 * The trail is the canvas never being cleared, so this costs one small drawImage a frame
 * per card in flight. It sits under the result dialog, which stays readable and usable;
 * from the Themes page, itself a dialog, it's a popover on top.
 */

const RANKS = ["K", "Q", "J", "10", "9", "8", "7", "6", "5", "4", "3", "2", "A"];
/** 9 by 9 pixels each, one hex number per row. */
const PIPS = [
  { color: "#000000", rows: [0x010, 0x038, 0x07c, 0x0fe, 0x1ff, 0x1ff, 0x0d6, 0x010, 0x038] },
  { color: "#e00000", rows: [0x0c6, 0x1ef, 0x1ff, 0x1ff, 0x0fe, 0x07c, 0x038, 0x010, 0x000] },
  { color: "#000000", rows: [0x038, 0x07c, 0x07c, 0x1bb, 0x1ff, 0x1ff, 0x193, 0x010, 0x038] },
  { color: "#e00000", rows: [0x010, 0x038, 0x07c, 0x0fe, 0x1ff, 0x0fe, 0x07c, 0x038, 0x010] },
];
const RELEASE_MS = 230;
const HOLD_MS = 900;
const FADE_MS = 500;

let active = null;

/** @param {Element} [board] The card area: cards start from its foundations when it has some. */
export function launchCascade(board) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  active?.();
  active = run(board);
}

function drawPip(ctx, pip, x, y, pixel) {
  ctx.fillStyle = pip.color;
  pip.rows.forEach((row, line) => {
    for (let column = 0; column < 9; column += 1) {
      if (row & (0x100 >> column)) ctx.fillRect(x + column * pixel, y + line * pixel, pixel, pixel);
    }
  });
}

/** Each card is drawn once, then stamped. */
function cardImage(rank, pip, width, height, dpr) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.fillStyle = "#000000";
  ctx.fillRect(1, 0, width - 2, height);
  ctx.fillRect(0, 1, width, height - 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(1, 1, width - 2, height - 2);
  ctx.fillStyle = pip.color;
  ctx.font = `${Math.round(width * 0.36)}px "Jersey 20", Tahoma, sans-serif`;
  ctx.textBaseline = "top";
  ctx.fillText(rank, 4, 3);
  const small = Math.max(1, Math.round(width / 50));
  drawPip(ctx, pip, 5 + ctx.measureText(rank).width, 5, small);
  const large = Math.max(2, Math.floor(width / 17));
  drawPip(ctx, pip, width - large * 9 - 4, height - large * 9 - 4, large);
  return canvas;
}

/** Four starting spots: the foundations, or a row along the top. */
function startingSpots(board, width, cardWidth) {
  const slots = [...(board?.querySelectorAll("#foundations > *") ?? [])]
    .map((slot) => slot.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.bottom > 0);
  if (slots.length >= 4) return slots.slice(0, 4).map((rect) => ({ x: rect.left, y: rect.top }));
  return [0, 1, 2, 3].map((spot) => ({ x: width - (4 - spot) * (cardWidth + 8), y: 80 }));
}

function run(board) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.cssText = `position:fixed;inset:0;z-index:500;width:${width}px;height:${height}px;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;pointer-events:none;transition:opacity ${FADE_MS}ms`;
  const onTop = document.querySelector("dialog.theme-page[open]");
  if (onTop && typeof canvas.showPopover === "function") canvas.popover = "manual";
  document.body.append(canvas);
  if (canvas.popover) canvas.showPopover();
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.remove();
    return () => {};
  }
  ctx.scale(dpr, dpr);

  const cardWidth = Math.round(Math.min(Math.max(width * 0.13, 48), 84));
  const cardHeight = Math.round(cardWidth * 1.4);
  const spots = startingSpots(board, width, cardWidth);
  // Every King goes, then every Queen, the way the piles come apart.
  const waiting = RANKS.flatMap((rank) => PIPS.map((pip, spot) => ({ rank, pip, spot })));
  const flying = [];
  const floor = height - cardHeight;
  const gravity = height * 1.5;

  let rafId = 0;
  let last = performance.now();
  let untilNext = 0;
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("resize", stop);
    canvas.style.opacity = "0";
    window.setTimeout(() => canvas.remove(), FADE_MS);
    if (active === stop) active = null;
  }

  function release() {
    const { rank, pip, spot } = waiting.shift();
    const direction = Math.random() < 0.72 ? -1 : 1;
    flying.push({
      image: cardImage(rank, pip, cardWidth, cardHeight, dpr),
      x: spots[spot].x,
      y: spots[spot].y,
      vx: direction * width * (0.16 + Math.random() * 0.42),
      vy: -height * Math.random() * 0.3,
      bounce: 0.72 + Math.random() * 0.16,
    });
  }

  function frame(now) {
    let dt = Math.min((now - last) / 1000, 1 / 20);
    last = now;
    untilNext -= dt * 1000;
    if (untilNext <= 0 && waiting.length) {
      release();
      untilNext = RELEASE_MS;
    }
    // Two steps a frame, so fast cards leave a dense enough trail.
    dt /= 2;
    for (let step = 0; step < 2; step += 1) {
      for (const card of flying) {
        card.vy += gravity * dt;
        card.x += card.vx * dt;
        card.y += card.vy * dt;
        if (card.y > floor) {
          card.y = floor;
          card.vy *= -card.bounce;
        }
        ctx.drawImage(card.image, Math.round(card.x), Math.round(card.y), cardWidth, cardHeight);
      }
    }
    for (let index = flying.length - 1; index >= 0; index -= 1) {
      if (flying[index].x < -cardWidth || flying[index].x > width) flying.splice(index, 1);
    }
    if (!waiting.length && !flying.length) {
      window.setTimeout(stop, HOLD_MS);
      return;
    }
    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);
  // Not for the click that started it.
  window.setTimeout(() => {
    if (stopped) return;
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
  }, 300);
  window.addEventListener("resize", stop);
  return stop;
}
