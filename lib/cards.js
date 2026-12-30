/** The deck every game deals from, and how a card is drawn and named. */

export const SUITS = [
  { symbol: "♠", name: "spades", color: "black" },
  { symbol: "♥", name: "hearts", color: "red" },
  { symbol: "♣", name: "clubs", color: "black" },
  { symbol: "♦", name: "diamonds", color: "red" },
];
/** What a card's corner shows, by rank index (Ace is 0, King is 12). */
export const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const RANK_NAMES = [
  "Ace",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "Jack",
  "Queen",
  "King",
];

/** A rank spelled out the way it's read aloud: "Ace", "7", "Queen". */
export function rankName(rank) {
  return RANK_NAMES[rank];
}

/** A fresh, ordered 52-card deck. Ids are "suit-rank" and are what saved games store. */
export function createDeck() {
  return SUITS.flatMap((suit, suitIndex) =>
    RANKS.map((_, rankIndex) => ({
      id: `${suitIndex}-${rankIndex}`,
      suit: suitIndex,
      rank: rankIndex,
      label: `${RANK_NAMES[rankIndex]} of ${suit.name}`,
    })),
  );
}

export function shuffle(cards) {
  for (let index = cards.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
  }
  return cards;
}

/** A card face; the button around it carries the label, so the face itself is hidden. */
export function cardMarkup(card, extraClass = "") {
  const suit = SUITS[card.suit];
  return `
      <div class="playing-card ${suit.color} suit-${suit.name} ${extraClass}" data-rank="${RANKS[card.rank]}" aria-hidden="true">
        <span class="corner"><span>${RANKS[card.rank]}</span><span class="pip">${suit.symbol}</span></span>
        <span class="suit-large">${suit.symbol}</span>
      </div>
    `;
}
