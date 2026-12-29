/**
 * Draws the menu Hint's gold outlines on a layer above the whole board.
 *
 * Each game marks the hinted cards with .hint-from (the card or run to move) and .hint-to
 * (where it goes). An outline on the card itself paints at the card's place in the stack,
 * so the cards fanned over it hide most of it. This watches for those classes and draws
 * the outlines on a fixed layer instead, merging cards that touch (a run) into one box.
 * Cards also marked .hint-choice are separate moves to pick from, so each keeps its own.
 */
(() => {
  "use strict";

  const SELECTOR = ".hint-from, .hint-to";
  const OFFSET = 2; // gap between the card and the outline, like outline-offset
  const WIDTH = 4;

  const style = document.createElement("style");
  style.textContent = `
    .hint-outline-layer { position: fixed; inset: 0; z-index: 40; pointer-events: none; }
    .hint-outline-box {
      position: absolute;
      box-sizing: border-box;
      border: ${WIDTH}px solid var(--gold, #e8c46b);
      animation: hint-outline-pulse 0.85s ease-in-out 3;
    }
    .hint-outline-box.is-to { border-style: dashed; }
    @keyframes hint-outline-pulse { 50% { border-color: transparent; } }
    @media (prefers-reduced-motion: reduce) { .hint-outline-box { animation: none; } }
  `;
  document.head.append(style);

  let layer = null;
  let scheduled = false;

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      draw();
    });
  }

  /** Rects that overlap or touch become one; a pair apart on the board stays two. */
  function mergeTouching(rects) {
    const groups = rects.map((rect) => ({ ...rect }));
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          const a = groups[i];
          const b = groups[j];
          const touching =
            a.left <= b.right + 1 && b.left <= a.right + 1 && a.top <= b.bottom + 1 && b.top <= a.bottom + 1;
          if (!touching) continue;
          a.left = Math.min(a.left, b.left);
          a.top = Math.min(a.top, b.top);
          a.right = Math.max(a.right, b.right);
          a.bottom = Math.max(a.bottom, b.bottom);
          a.radius = Math.max(a.radius, b.radius);
          groups.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
    return groups;
  }

  function boxesFor(className) {
    const rects = [];
    const choices = [];
    document.querySelectorAll(`.${className}`).forEach((element) => {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
      const box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, radius };
      if (!element.classList.contains("hint-choice")) {
        rects.push(box);
        return;
      }
      // Stop at the card fanned over this one, so choices in one column don't cross.
      const next = element.nextElementSibling?.getBoundingClientRect();
      if (next && next.top > rect.top && next.left < rect.right && next.right > rect.left) {
        box.bottom = Math.min(box.bottom, next.top);
      }
      choices.push(box);
    });
    return [...mergeTouching(rects), ...choices];
  }

  function draw() {
    if (!document.querySelector(SELECTOR)) {
      layer?.remove();
      layer = null;
      return;
    }
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "hint-outline-layer";
      layer.setAttribute("aria-hidden", "true");
      document.body.append(layer);
    }
    const boxes = [
      ...boxesFor("hint-from").map((box) => ({ ...box, to: false })),
      ...boxesFor("hint-to").map((box) => ({ ...box, to: true })),
    ];
    // Reuse the drawn boxes so a scroll or re-render doesn't restart the pulse.
    while (layer.children.length > boxes.length) layer.lastElementChild.remove();
    while (layer.children.length < boxes.length) {
      const element = document.createElement("div");
      element.className = "hint-outline-box";
      layer.append(element);
    }
    boxes.forEach((box, index) => {
      const element = layer.children[index];
      const pad = OFFSET + WIDTH;
      element.classList.toggle("is-to", box.to);
      Object.assign(element.style, {
        left: `${box.left - pad}px`,
        top: `${box.top - pad}px`,
        width: `${box.right - box.left + pad * 2}px`,
        height: `${box.bottom - box.top + pad * 2}px`,
        borderRadius: `${box.radius + pad}px`,
      });
    });
  }

  // Redraw when hints come or go, and whenever the board might have moved: games resize
  // cards through inline styles and CSS variables, so watch every attribute, not just class.
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !layer || !(record.target === layer || layer.contains(record.target) || isLayerItself(record)))) {
      schedule();
    }
  });

  function isLayerItself(record) {
    if (record.type !== "childList" || record.target !== document.body) return false;
    const nodes = [...record.addedNodes, ...record.removedNodes];
    return nodes.length > 0 && nodes.every((node) => node === layer || (node instanceof Element && node.classList.contains("hint-outline-layer")));
  }

  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  new ResizeObserver(schedule).observe(document.body);
  addEventListener("resize", schedule);
  addEventListener("scroll", schedule, { capture: true, passive: true });
  addEventListener("transitionend", schedule, { capture: true });
  addEventListener("animationend", schedule, { capture: true });
  document.fonts?.ready.then(schedule);
  schedule();
})();
