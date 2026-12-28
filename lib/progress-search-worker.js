/** Runs the big searches off the main thread, so they never stall play (lib/progress-finder.js). */
import { searchProgress } from "./progress-search.js";

/**
 * Sized from simulated deals: every way forward turned up within these limits, by one
 * search or the other. Boards that outlast both are as good as stuck.
 */
const LIMIT = 150000;
const DEEP_LIMIT = 75000;

self.addEventListener("message", (event) => {
  const { key, position, rules, goal } = event.data;
  const { plan, capped } = searchProgress(position, rules, goal, { limit: LIMIT });
  // No short way forward. Is there one at all? If so the deal isn't over, but its run is
  // too long to be worth hinting.
  const farOff =
    capped && searchProgress(position, rules, goal, { limit: DEEP_LIMIT, deep: true }).plan !== null;
  self.postMessage({ key, plan, farOff });
});
