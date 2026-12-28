/**
 * Scorekeeper: the money for a night of in-person family solitaire. Everything lives in
 * this device's localStorage (no account, no database), including the round being
 * filled in, so a reload or the phone closing the app loses nothing.
 */
import { GAMES } from "../lib/games.js";
import {
  balancesFor,
  formatMoney,
  outstandingIous,
  settleRound,
  splitFor,
  suggestPicker,
  transfersFor,
} from "./ledger.js";

const STORE_KEY = "guygames:scorekeeper";
const OTHER_GAME = "__other";
const GAME_NAMES = [...GAMES.map((game) => game.name), "Hazel’s Game"];
const MAX_NAME = 24;

const $ = (selector) => document.querySelector(selector);

const el = {
  roundCount: $("[data-round-count]"),
  standingsEmpty: $("[data-standings-empty]"),
  standings: $("[data-standings]"),
  addForm: $("[data-add-player]"),
  addInput: $("#sk-new-player"),
  addError: $("[data-add-error]"),
  roundTitle: $("[data-round-title]"),
  roundEmpty: $("[data-round-empty]"),
  roundForm: $("[data-round-form]"),
  participants: $("[data-participants]"),
  game: $("[data-game]"),
  otherGame: $("[data-other-game]"),
  picker: $("[data-picker]"),
  winners: $("[data-winners]"),
  wentOut: $("[data-went-out]"),
  wentOutLabel: $("[data-went-out-label]"),
  summary: $("[data-summary]"),
  record: $("[data-record]"),
  missing: $("[data-missing]"),
  payingField: $("[data-paying-field]"),
  paying: $("[data-paying]"),
  iousCard: $("[data-ious-card]"),
  iousTotal: $("[data-ious-total]"),
  ious: $("[data-ious]"),
  historyCard: $("[data-history-card]"),
  history: $("[data-history]"),
  newNight: $("[data-new-night]"),
  playerDialog: $("[data-player-dialog]"),
  playerForm: $("[data-player-form]"),
  playerName: $("#sk-player-name"),
  playerError: $("[data-player-error]"),
  playerRemove: $("[data-player-remove]"),
  playerRemoveNote: $("[data-player-remove-note]"),
  confirmDialog: $("[data-confirm-dialog]"),
  confirmTitle: $("[data-confirm-title]"),
  confirmBody: $("[data-confirm-body]"),
  confirmOk: $("[data-confirm-ok]"),
  toast: $("[data-toast]"),
};

// ---------------------------------------------------------------------------
// State

function emptyDraft() {
  return {
    participants: [],
    game: "",
    otherGame: "",
    pickerId: null,
    pickerChosen: false, // true once someone taps a picker, so the rotation stops guessing
    winners: [],
    wentOut: false,
  };
}

function freshState() {
  return {
    v: 1,
    players: [],
    rounds: [],
    payments: [], // IOUs paid off after their round: { from, to, amount, at }
    payPrefs: {}, // id → "cash" | "iou": how each player last paid, used for their next rounds
    customGames: [],
    nextId: 1,
    draft: emptyDraft(),
  };
}

function loadState() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORE_KEY));
    if (saved?.v === 1 && Array.isArray(saved.players) && Array.isArray(saved.rounds)) {
      const state = { ...freshState(), ...saved, draft: { ...emptyDraft(), ...saved.draft } };
      if (!saved.payPrefs) state.payPrefs = payPrefsFromSaved(saved);
      delete state.draft.iou;
      return state;
    }
  } catch {
    // Unreadable: start over.
  }
  return freshState();
}

/**
 * Saves from before choices were remembered: each player's latest round says how they pay,
 * and the round being filled in (which kept its own IOU list) has the last word.
 */
function payPrefsFromSaved(saved) {
  const prefs = {};
  for (const round of saved.rounds) {
    for (const transfer of round.transfers ?? []) prefs[transfer.from] = transfer.iou ? "iou" : "cash";
  }
  const draft = saved.draft ?? {};
  const winners = new Set(draft.winners ?? []);
  if (winners.size) {
    for (const id of draft.participants ?? []) {
      if (!winners.has(id)) prefs[id] = (draft.iou ?? []).includes(id) ? "iou" : "cash";
    }
  }
  return prefs;
}

const state = loadState();

function save() {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: it still works for this visit.
  }
}

function newId(prefix) {
  const id = `${prefix}${state.nextId}`;
  state.nextId += 1;
  return id;
}

const playerById = (id) => state.players.find((player) => player.id === id);
const nameOf = (id) => playerById(id)?.name ?? "?";
const playedAnyRound = (id) => state.rounds.some((round) => round.participants.includes(id));

/** Keep the draft consistent with who's playing, and guess the picker if nobody chose. */
function tidyDraft() {
  const draft = state.draft;
  const known = new Set(state.players.map((player) => player.id));
  draft.participants = state.players
    .map((player) => player.id)
    .filter((id) => draft.participants.includes(id) && known.has(id));
  const playing = new Set(draft.participants);
  draft.winners = draft.winners.filter((id) => playing.has(id));
  if (!playing.has(draft.pickerId)) draft.pickerChosen = false;
  if (!draft.pickerChosen) {
    draft.pickerId = suggestPicker(state.players, draft.participants, state.rounds.at(-1)?.pickerId);
  }
}

function draftGameName() {
  const draft = state.draft;
  return draft.game === OTHER_GAME ? draft.otherGame.trim() : draft.game;
}

/** What the round still needs before it can be recorded, in form order: [{ text, field }]. */
function draftProblems() {
  const draft = state.draft;
  const fieldOf = (node) => node.closest(".sk-field");
  const problems = [];
  if (draft.participants.length < 2) {
    problems.push({ text: "at least two players", field: fieldOf(el.participants) });
  }
  if (!draftGameName()) {
    const naming = draft.game === OTHER_GAME;
    problems.push({ text: naming ? "the game’s name" : "the game", field: fieldOf(el.game) });
  }
  if (!draft.pickerId) problems.push({ text: "who picked it", field: fieldOf(el.picker) });
  if (!draft.winners.length) {
    problems.push({ text: "who had the best score", field: fieldOf(el.winners) });
  } else if (draft.participants.length >= 2 && draft.winners.length === draft.participants.length) {
    problems.push({ text: "someone who lost (not everyone can win)", field: fieldOf(el.winners) });
  }
  return problems;
}

const draftProblem = () => draftProblems()[0] ?? null;

/** Scroll to the first thing the round is missing and flash it. */
function showFirstProblem() {
  const field = draftProblem()?.field;
  if (!field) return;
  field.scrollIntoView({ behavior: "smooth", block: "center" });
  field.classList.remove("is-missing");
  void field.offsetWidth; // restart the flash on repeat taps
  field.classList.add("is-missing");
  field.addEventListener("animationend", () => field.classList.remove("is-missing"), { once: true });
  if (field.contains(el.game)) {
    (state.draft.game === OTHER_GAME ? el.otherGame : el.game).focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------------------
// Rendering

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "className") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return node;
}

const moneyClass = (amount) => (amount > 0 ? "is-up" : amount < 0 ? "is-down" : "is-even");

function listNames(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function renderStandings() {
  const balances = balancesFor(state.players, state.rounds);
  const owes = new Map();
  const owed = new Map();
  for (const { from, to, amount } of currentIous()) {
    owes.set(from, (owes.get(from) ?? 0) + amount);
    owed.set(to, (owed.get(to) ?? 0) + amount);
  }
  const order = new Map(state.players.map((player, index) => [player.id, index]));
  const sorted = [...state.players].sort(
    (a, b) => balances.get(b.id) - balances.get(a.id) || order.get(a.id) - order.get(b.id),
  );
  el.standingsEmpty.hidden = state.players.length > 0;
  el.roundCount.textContent = state.rounds.length ? plural(state.rounds.length, "round", "rounds") : "";
  el.standings.replaceChildren(
    ...sorted.map((player) => {
      const played = state.rounds.filter((round) => round.participants.includes(player.id));
      const won = played.filter((round) => round.winners.includes(player.id)).length;
      const balance = balances.get(player.id);
      const stats = [
        played.length
          ? `${plural(played.length, "round", "rounds")} · ${plural(won, "win", "wins")}`
          : "No rounds yet",
        owes.has(player.id) ? `owes $${owes.get(player.id)}` : null,
        owed.has(player.id) ? `owed $${owed.get(player.id)}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      return h(
        "li",
        {},
        h(
          "button",
          { type: "button", className: "sk-player", dataset: { playerId: player.id } },
          h("span", { className: "sk-player-name" }, player.name),
          h("span", { className: "sk-player-stats" }, stats),
          h(
            "span",
            { className: `sk-balance ${moneyClass(balance)}`, "aria-label": `balance ${formatMoney(balance)}` },
            formatMoney(balance),
          ),
        ),
      );
    }),
  );
}

function chip(id, pressed, extraClass = "") {
  return h(
    "button",
    {
      type: "button",
      className: `sk-chip ${extraClass}`.trim(),
      "aria-pressed": pressed ? "true" : "false",
      dataset: { id },
    },
    nameOf(id),
  );
}

function renderGameSelect() {
  const draft = state.draft;
  const names = [...GAME_NAMES, ...state.customGames.filter((name) => !GAME_NAMES.includes(name))];
  el.game.replaceChildren(
    h("option", { value: "", disabled: true }, "Choose a game"),
    ...names.map((name) => h("option", { value: name }, name)),
    h("option", { value: OTHER_GAME }, "Other…"),
  );
  el.game.value = draft.game && (names.includes(draft.game) || draft.game === OTHER_GAME) ? draft.game : "";
  el.otherGame.hidden = el.game.value !== OTHER_GAME;
  if (el.otherGame.value !== draft.otherGame) el.otherGame.value = draft.otherGame;
}

function summaryText() {
  const draft = state.draft;
  if (!draft.winners.length || draft.winners.length === draft.participants.length) return "";
  const { losers, stake, pot, share, leftover } = splitFor(draft);
  const winners = draft.winners.map(nameOf);
  const each =
    losers.length === 1
      ? `${nameOf(losers[0])} pays $${stake}`
      : `${listNames(losers.map(nameOf))} pay $${stake} each`;
  if (winners.length === 1) {
    return `${winners[0]} collects $${pot}: ${each}.`;
  }
  const split = `${listNames(winners)} split $${pot}`;
  if (!leftover) return `${split}, $${share} each. ${each}.`;
  const extra = `${leftover === 1 ? "one of them" : `${leftover} of them`}, picked at random, ${leftover === 1 ? "gets" : "get"} $1`;
  if (!share) return `${split}: ${extra}. ${each}.`;
  return `${split}: $${share} each, and ${extra} more. ${each}.`;
}

const currentIous = () => outstandingIous(state.rounds, state.payments);

function renderPaying() {
  const draft = state.draft;
  const show = draft.winners.length > 0 && draft.winners.length < draft.participants.length;
  el.payingField.hidden = !show;
  if (!show) return;
  const { losers, stake } = splitFor(draft);
  el.paying.replaceChildren(
    ...losers.map((id) => {
      const iou = state.payPrefs[id] === "iou";
      const option = (mode, label, pressed) =>
        h("button", { type: "button", "aria-pressed": pressed ? "true" : "false", dataset: { id, mode } }, label);
      return h(
        "li",
        {},
        h("span", { className: "sk-paying-name" }, `${nameOf(id)} `, h("span", {}, `$${stake}`)),
        h(
          "span",
          { className: "sk-segmented", role: "group", "aria-label": `How ${nameOf(id)} pays` },
          option("cash", "Cash", !iou),
          option("iou", "IOU", iou),
        ),
      );
    }),
  );
}

function renderIous() {
  const ious = currentIous();
  el.iousCard.hidden = ious.length === 0;
  const total = ious.reduce((sum, { amount }) => sum + amount, 0);
  el.iousTotal.textContent = ious.length ? `$${total} unpaid` : "";
  el.ious.replaceChildren(
    ...ious
      .sort((a, b) => b.amount - a.amount || nameOf(a.from).localeCompare(nameOf(b.from)))
      .map(({ from, to, amount }) =>
        h(
          "li",
          {},
          h(
            "span",
            { className: "sk-iou-text" },
            `${nameOf(from)} `,
            h("span", {}, "owes"),
            ` ${nameOf(to)} `,
            h("strong", {}, `$${amount}`),
          ),
          h(
            "button",
            { type: "button", className: "sk-button sk-paid", dataset: { from, to, amount } },
            "Paid",
          ),
        ),
      ),
  );
}

function renderRound() {
  const draft = state.draft;
  const ready = state.players.length >= 2;
  el.roundTitle.textContent = `Round ${state.rounds.length + 1}`;
  el.roundEmpty.hidden = ready;
  el.roundForm.hidden = !ready;
  if (!ready) return;

  el.participants.replaceChildren(
    ...state.players.map((player) => chip(player.id, draft.participants.includes(player.id))),
  );
  el.picker.replaceChildren(...draft.participants.map((id) => chip(id, id === draft.pickerId)));
  el.winners.replaceChildren(
    ...draft.participants.map((id) => chip(id, draft.winners.includes(id), "is-winner")),
  );
  renderGameSelect();
  el.wentOut.checked = draft.wentOut;
  el.wentOutLabel.textContent = draft.winners.length > 1 ? "They went out" : "Went out";
  renderPaying();
  el.summary.textContent = summaryText();
  // Not `disabled`: a tap on the greyed button still has to say what's missing.
  const problems = draftProblems();
  el.record.setAttribute("aria-disabled", problems.length ? "true" : "false");
  el.missing.hidden = problems.length === 0;
  el.missing.textContent = problems.length
    ? `Still needed: ${listNames(problems.map((problem) => problem.text))}.`
    : "";
}

function renderHistory() {
  el.historyCard.hidden = state.rounds.length === 0;
  el.history.replaceChildren(
    ...state.rounds
      .map((round, index) => {
        const winners = listNames(round.winners.map(nameOf));
        const outcome = round.wentOut
          ? `${winners} went out`
          : `${winners} ${round.winners.length > 1 ? "tied for" : "had"} the best score`;
        const iouFrom = new Set((round.transfers ?? []).filter((t) => t.iou).map((t) => t.from));
        const payouts = round.participants
          .map((id) => [id, round.payouts[id] ?? 0])
          .sort((a, b) => b[1] - a[1]);
        return h(
          "li",
          {},
          h(
            "span",
            { className: "sk-history-title" },
            `Round ${index + 1} `,
            h("span", {}, `· ${round.game}`),
          ),
          h("span", { className: "sk-history-meta" }, `Picked by ${nameOf(round.pickerId)} · ${outcome}`),
          h(
            "span",
            { className: "sk-history-payouts" },
            payouts.map(([id, amount]) =>
              h(
                "span",
                { className: `${moneyClass(amount)}${iouFrom.has(id) ? " is-iou" : ""}` },
                `${nameOf(id)} ${formatMoney(amount)}`,
              ),
            ),
          ),
          h(
            "button",
            {
              type: "button",
              className: "sk-delete",
              "aria-label": `Delete round ${index + 1}`,
              title: "Delete round",
              dataset: { roundId: round.id },
            },
            "×",
          ),
        );
      })
      .reverse(),
  );
}

function render() {
  tidyDraft();
  renderStandings();
  renderIous();
  renderRound();
  renderHistory();
  el.newNight.hidden = state.players.length === 0 && state.rounds.length === 0;
  save();
}

// ---------------------------------------------------------------------------
// Feedback

let toastTimer = null;
function toast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  // Restart the entrance animation for back-to-back toasts.
  el.toast.style.animation = "none";
  void el.toast.offsetWidth;
  el.toast.style.animation = "";
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.toast.hidden = true;
  }, 3200);
}

/** Resolve true if the player confirms. */
function confirmAction({ title, body, ok, tone = "danger" }) {
  el.confirmOk.className = `sk-button ${tone === "danger" ? "sk-danger" : "sk-primary"}`;
  el.confirmTitle.textContent = title;
  el.confirmBody.textContent = body;
  el.confirmOk.textContent = ok;
  el.confirmDialog.returnValue = "";
  el.confirmDialog.showModal();
  return new Promise((resolve) => {
    el.confirmDialog.addEventListener("close", () => resolve(el.confirmDialog.returnValue === "ok"), {
      once: true,
    });
  });
}

// ---------------------------------------------------------------------------
// Players

function cleanName(raw) {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
}

function nameProblem(name, exceptId = null) {
  if (!name) return "Type a name.";
  const taken = state.players.find(
    (player) => player.id !== exceptId && player.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
  );
  return taken ? `${taken.name} is already on the list.` : null;
}

el.addForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = cleanName(el.addInput.value);
  const problem = nameProblem(name);
  el.addError.hidden = !problem;
  el.addError.textContent = problem ?? "";
  if (problem) return;
  const player = { id: newId("p"), name };
  state.players.push(player);
  // Someone sitting down mid-night is in the next round unless they're unticked.
  state.draft.participants.push(player.id);
  el.addInput.value = "";
  render();
  toast(`${name} joined`);
});

el.addInput.addEventListener("input", () => {
  el.addError.hidden = true;
});

let editingId = null;

el.standings.addEventListener("click", (event) => {
  const button = event.target.closest("[data-player-id]");
  if (!button) return;
  const player = playerById(button.dataset.playerId);
  if (!player) return;
  editingId = player.id;
  el.playerName.value = player.name;
  el.playerError.hidden = true;
  const canRemove = !playedAnyRound(player.id);
  el.playerRemove.hidden = !canRemove;
  el.playerRemoveNote.textContent = canRemove
    ? ""
    : "Players who have played tonight stay on the list. Untick them under Playing when they sit out.";
  el.playerRemoveNote.hidden = canRemove;
  el.playerDialog.showModal();
});

el.playerForm.addEventListener("submit", (event) => {
  const action = event.submitter?.value ?? "save";
  const player = playerById(editingId);
  if (!player || action === "cancel") return;
  if (action === "remove") {
    if (playedAnyRound(player.id)) return;
    state.players = state.players.filter((other) => other.id !== player.id);
    render();
    toast(`${player.name} removed`);
    return;
  }
  const name = cleanName(el.playerName.value);
  const problem = nameProblem(name, player.id);
  if (problem) {
    event.preventDefault();
    el.playerError.textContent = problem;
    el.playerError.hidden = false;
    return;
  }
  player.name = name;
  render();
});

// Enter in the name field saves, rather than the browser picking a button.
el.playerName.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  el.playerForm.requestSubmit(el.playerForm.querySelector('button[value="save"]'));
});

// ---------------------------------------------------------------------------
// The round

function toggle(list, id) {
  return list.includes(id) ? list.filter((other) => other !== id) : [...list, id];
}

el.participants.addEventListener("click", (event) => {
  const id = event.target.closest("[data-id]")?.dataset.id;
  if (!id) return;
  state.draft.participants = toggle(state.draft.participants, id);
  render();
});

el.picker.addEventListener("click", (event) => {
  const id = event.target.closest("[data-id]")?.dataset.id;
  if (!id) return;
  state.draft.pickerId = id;
  state.draft.pickerChosen = true;
  render();
});

el.winners.addEventListener("click", (event) => {
  const id = event.target.closest("[data-id]")?.dataset.id;
  if (!id) return;
  state.draft.winners = toggle(state.draft.winners, id);
  render();
});

el.paying.addEventListener("click", (event) => {
  const button = event.target.closest("[data-mode]");
  if (!button) return;
  const { id, mode } = button.dataset;
  state.payPrefs[id] = mode;
  render();
});

el.ious.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-from]");
  if (!button) return;
  const { from, to } = button.dataset;
  const amount = Number(button.dataset.amount);
  const confirmed = await confirmAction({
    title: `${nameOf(from)} paid ${nameOf(to)}?`,
    body: `Marks the $${amount} IOU as paid.`,
    ok: "Mark paid",
    tone: "primary",
  });
  if (!confirmed) return;
  state.payments.push({ from, to, amount, at: Date.now() });
  render();
  toast(`${nameOf(from)} paid ${nameOf(to)} $${amount}`);
});

el.game.addEventListener("change", () => {
  state.draft.game = el.game.value;
  render();
  if (state.draft.game === OTHER_GAME && !state.draft.otherGame) el.otherGame.focus();
});

el.otherGame.addEventListener("input", () => {
  state.draft.otherGame = el.otherGame.value;
  render();
});

el.wentOut.addEventListener("change", () => {
  state.draft.wentOut = el.wentOut.checked;
  render();
});

el.roundForm.addEventListener("submit", (event) => {
  event.preventDefault();
  tidyDraft();
  if (draftProblem()) {
    showFirstProblem();
    return;
  }
  const draft = state.draft;
  const game = draftGameName();
  const participants = [...draft.participants];
  const winners = [...draft.winners];
  const payouts = settleRound({ participants, winners, wentOut: draft.wentOut });
  const transfers = transfersFor(
    payouts,
    participants.filter((id) => state.payPrefs[id] === "iou"),
  );
  state.rounds.push({
    id: newId("r"),
    at: Date.now(),
    participants,
    game,
    pickerId: draft.pickerId,
    winners,
    wentOut: draft.wentOut,
    payouts,
    transfers,
  });
  if (draft.game === OTHER_GAME && !GAME_NAMES.includes(game) && !state.customGames.includes(game)) {
    state.customGames.push(game);
  }
  // Same table next round; the game, result and picker start fresh.
  state.draft = { ...emptyDraft(), participants };
  render();
  toast(winners.map((id) => `${nameOf(id)} ${formatMoney(payouts[id])}`).join(" · "));
});

// ---------------------------------------------------------------------------
// History and new night

el.history.addEventListener("click", async (event) => {
  const roundId = event.target.closest("[data-round-id]")?.dataset.roundId;
  const index = state.rounds.findIndex((round) => round.id === roundId);
  if (index === -1) return;
  const round = state.rounds[index];
  const confirmed = await confirmAction({
    title: `Delete round ${index + 1}?`,
    body: `${round.game}: its payouts${
      round.transfers?.some((t) => t.iou) ? " and IOUs" : ""
    } come off everyone’s balance.`,
    ok: "Delete round",
  });
  if (!confirmed) return;
  state.rounds = state.rounds.filter((other) => other.id !== roundId);
  render();
  toast(`Round ${index + 1} deleted`);
});

function newNightWarning() {
  const base = "Tonight’s players and rounds are cleared, so you start with an empty table.";
  const ious = currentIous();
  if (!ious.length) return base;
  const total = ious.reduce((sum, { amount }) => sum + amount, 0);
  return `${base} ${plural(ious.length, "unpaid IOU", "unpaid IOUs")} ($${total} in all) will be cleared too.`;
}

el.newNight.addEventListener("click", async () => {
  const confirmed = await confirmAction({
    title: "Start a new game night?",
    body: newNightWarning(),
    ok: "Start new night",
  });
  if (!confirmed) return;
  state.players = [];
  state.rounds = [];
  state.payments = [];
  state.payPrefs = {};
  state.draft = emptyDraft();
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
  toast("New game night");
});

// First visit: everyone added is playing.
if (!state.rounds.length && !state.draft.participants.length) {
  state.draft.participants = state.players.map((player) => player.id);
}
render();
