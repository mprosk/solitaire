/**
 * Leaderboard history chart: each player's running win count over time, as an inline SVG.
 *
 * Lines climb with every win, so crossings are changes in the standings. The legend
 * carries each player's count: the latest, or, while hovering (or dragging a finger),
 * the count at that moment, which the plot shows faintly behind the lines. Tapping a legend entry brings that player forward.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

/** Categorical slots, in this fixed order (the order is what keeps neighbours CVD-distinct). */
export const SERIES_COLORS = [
  "#257de0", // blue
  "#f47230", // orange
  "#00b894", // aqua
  "#f2a600", // yellow
  "#ee7fac", // magenta
  "#008a17", // green
  "#6a4ce2", // violet
  "#ec4647", // red
];

const HEIGHT = 240;
const MARGIN = { top: 16, right: 14, bottom: 26, left: 46 };

const DAY = 24 * 60 * 60 * 1000;

const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const numberFormat = new Intl.NumberFormat();

function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Round step for about `count` ticks across [0, max]. */
function niceStep(max, count) {
  const raw = Math.max(max, 1) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const residual = raw / magnitude;
  const nice = residual > 5 ? 10 : residual > 2 ? 5 : residual > 1 ? 2 : 1;
  return nice * magnitude;
}

/** Local-midnight day ticks between t0 and t1, spaced so about `count` fit. */
function dayTicks(t0, t1, count) {
  const spanDays = Math.max((t1 - t0) / DAY, 1);
  const stepDays = [1, 2, 3, 7, 14, 30, 61, 91, 182, 365].find((d) => spanDays / d <= count) ?? 365;
  const start = new Date(t0);
  start.setHours(0, 0, 0, 0);
  const ticks = [];
  for (let d = new Date(start); d.getTime() <= t1; d.setDate(d.getDate() + stepDays)) {
    if (d.getTime() >= t0) ticks.push(d.getTime());
  }
  return ticks;
}

/** Last game at or before t (index into games), or -1. Games are in time order. */
function gameIndexAt(games, t) {
  let lo = 0;
  let hi = games.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (games[mid].at <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Players to draw: at most one per colour slot. A viewer outside the top group takes
 * the last slot so they can always find themselves.
 * @param {{ rank: number, isViewer: boolean }[]} players ranked, top first
 */
export function pickPlotted(players) {
  const cap = SERIES_COLORS.length;
  if (players.length <= cap) return players;
  const viewer = players.find((p) => p.isViewer);
  const top = players.filter((p) => !p.isViewer).slice(0, viewer ? cap - 1 : cap);
  return viewer ? [...top, viewer].sort((a, b) => a.rank - b.rank) : top;
}

/**
 * @param {HTMLElement} root holds the legend and plot
 */
export function createHistoryChart(root) {
  root.innerHTML = `
<div class="lb-chart-legend" data-legend></div>
<div class="lb-chart-plot" data-plot></div>`;
  const legend = root.querySelector("[data-legend]");
  const plot = root.querySelector("[data-plot]");

  /** @type {any[]} */
  let series = [];
  let range = { t0: 0, t1: 0 };
  let focused = null;
  let windowLabel = "";
  let width = 0;
  let svgEl = null;

  function paintFocus() {
    if (!svgEl) return;
    svgEl.classList.toggle("has-focus", focused != null);
    svgEl.querySelectorAll("[data-series]").forEach((g) => {
      g.classList.toggle("is-focused", g.dataset.series === focused);
    });
    legend.querySelectorAll("button").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.series === focused));
    });
  }

  function paintLegend() {
    legend.innerHTML = series
      .map(
        (s) => `
<button type="button" class="lb-chart-key" data-series="${escapeHtml(s.screenName)}" aria-pressed="false">
  <span class="lb-chart-swatch" style="background:${s.color}"></span>
  <span>${escapeHtml(s.screenName)}${s.isViewer ? " (you)" : ""}</span>
  <span class="lb-chart-key-value" data-value></span>
</button>`,
      )
      .join("");
    legend.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        focused = focused === btn.dataset.series ? null : btn.dataset.series;
        paintFocus();
      });
    });
  }

  /** Wins per player at time t (latest when t is null). */
  function paintValues(t) {
    const values = legend.querySelectorAll("[data-value]");
    series.forEach((s, i) => {
      const at = t == null ? s.games.length - 1 : gameIndexAt(s.games, t);
      values[i].textContent = numberFormat.format(at >= 0 ? s.games[at].wins : s.startWins);
    });
  }

  function draw() {
    svgEl?.remove();
    svgEl = null;
    width = plot.clientWidth;
    if (!width || !series.length) return;

    const { t0, t1 } = range;
    const innerW = Math.max(width - MARGIN.left - MARGIN.right, 10);
    const innerH = HEIGHT - MARGIN.top - MARGIN.bottom;
    const maxWins = Math.max(
      1,
      ...series.map((s) => (s.games.length ? s.games[s.games.length - 1].wins : s.startWins)),
    );
    const yStep = Math.max(niceStep(maxWins, 4), 1); // whole wins only
    const yMax = Math.ceil(maxWins / yStep) * yStep;
    const x = (t) => MARGIN.left + ((t - t0) / Math.max(t1 - t0, 1)) * innerW;
    const y = (v) => MARGIN.top + innerH - (v / yMax) * innerH;

    const root = svg("svg", {
      class: "lb-chart-svg",
      width,
      height: HEIGHT,
      viewBox: `0 0 ${width} ${HEIGHT}`,
      role: "img",
      "aria-label": `${windowLabel} for ${series.length} players over time`,
    });

    // Readout behind everything: what the plot counts, or the moment under the pointer
    const readout = svg("text", { class: "lb-chart-readout", x: MARGIN.left + 10, y: MARGIN.top + 20 });
    readout.textContent = windowLabel;
    root.append(readout);

    // Grid + y labels
    const grid = svg("g", { class: "lb-chart-grid" });
    for (let v = 0; v <= yMax; v += yStep) {
      grid.append(svg("line", { x1: MARGIN.left, x2: MARGIN.left + innerW, y1: y(v), y2: y(v) }));
      const label = svg("text", { x: MARGIN.left - 8, y: y(v), "text-anchor": "end", dy: "0.32em" });
      label.textContent = numberFormat.format(v);
      grid.append(label);
    }
    // x labels: skip ones that would crowd their neighbour
    let lastLabelX = -Infinity;
    for (const t of dayTicks(t0, t1, Math.max(Math.floor(innerW / 70), 2))) {
      const tx = x(t);
      if (tx - lastLabelX < 56) continue;
      lastLabelX = tx;
      grid.append(svg("line", { class: "tick", x1: tx, x2: tx, y1: MARGIN.top + innerH, y2: MARGIN.top + innerH + 4 }));
      const label = svg("text", { x: tx, y: HEIGHT - 6, "text-anchor": "middle" });
      label.textContent = dayFormat.format(t);
      grid.append(label);
    }
    root.append(grid);

    // Lines: draw the viewer last so they sit on top
    const order = [...series].sort((a, b) => Number(a.isViewer) - Number(b.isViewer));
    for (const s of order) {
      const g = svg("g", { class: "lb-chart-series", "data-series": s.screenName });
      let d = `M${x(t0)},${y(s.startWins)}`;
      for (const game of s.games) d += `L${x(game.at)},${y(game.wins)}`;
      d += `H${x(t1)}`;
      g.append(svg("path", { class: "lb-chart-line", d, stroke: s.color }));
      root.append(g);
    }

    // Hover: a crosshair and a marker on each line; the values go to the legend
    const cross = svg("line", { class: "lb-chart-cross", y1: MARGIN.top, y2: MARGIN.top + innerH, visibility: "hidden" });
    root.append(cross);
    const markers = series.map((s) => {
      const marker = svg("circle", {
        class: "lb-chart-series lb-chart-marker",
        "data-series": s.screenName,
        r: 4,
        fill: s.color,
        visibility: "hidden",
      });
      root.append(marker);
      return marker;
    });
    const hit = svg("rect", {
      class: "lb-chart-hit",
      x: MARGIN.left,
      y: MARGIN.top,
      width: innerW,
      height: innerH,
    });
    root.append(hit);

    const showAt = (clientX) => {
      const box = root.getBoundingClientRect();
      const px = Math.min(Math.max(clientX - box.left, MARGIN.left), MARGIN.left + innerW);
      const t = t0 + ((px - MARGIN.left) / innerW) * (t1 - t0);
      cross.setAttribute("x1", px);
      cross.setAttribute("x2", px);
      cross.setAttribute("visibility", "visible");
      series.forEach((s, i) => {
        const at = gameIndexAt(s.games, t);
        markers[i].setAttribute("cx", px);
        markers[i].setAttribute("cy", y(at >= 0 ? s.games[at].wins : s.startWins));
        markers[i].setAttribute("visibility", "visible");
      });
      readout.textContent = timeFormat.format(t);
      paintValues(t);
    };
    const hide = () => {
      cross.setAttribute("visibility", "hidden");
      markers.forEach((m) => m.setAttribute("visibility", "hidden"));
      readout.textContent = windowLabel;
      paintValues(null);
    };
    hit.addEventListener("pointermove", (event) => showAt(event.clientX));
    hit.addEventListener("pointerdown", (event) => showAt(event.clientX));
    hit.addEventListener("pointerleave", hide);

    plot.prepend(root);
    svgEl = root;
    paintFocus();
  }

  const resize = new ResizeObserver(() => {
    if (plot.clientWidth !== width) draw();
  });
  resize.observe(plot);

  return {
    /**
     * @param {{ rank: number, screenName: string, isViewer: boolean, startWins: number, games: any[] }[]} players
     * @param {number | null} days window length, or null for all time
     * @returns {Map<string, string>} colour per plotted screen name
     */
    render(players, days) {
      const plotted = pickPlotted(players);
      // Every range plots total wins, so the lines are the standings themselves.
      series = plotted.map((p, i) => ({ ...p, color: SERIES_COLORS[i] }));
      windowLabel = days == null ? "Total wins" : `Total wins, last ${days} days`;
      const t1 = Date.now();
      const firsts = series.flatMap((s) => (s.games.length ? [s.games[0].at] : []));
      // Start at the first game on view: before it every line is flat, so a window that
      // reaches back past the game's launch (or a quiet week) would only add empty space.
      // A little lead-in keeps the first climb off the axis.
      const first = firsts.length ? Math.min(...firsts) : t1 - (days ?? 1) * DAY;
      range = { t0: first - Math.max((t1 - first) * 0.02, 60 * 60 * 1000), t1 };
      if (focused && !series.some((s) => s.screenName === focused)) focused = null;
      paintLegend();
      paintValues(null);
      draw();
      return new Map(series.map((s) => [s.screenName, s.color]));
    },
  };
}
