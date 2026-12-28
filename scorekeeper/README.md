# Scorekeeper

Keeps the money for a night of in-person family solitaire. No account and no database: the
players, rounds and the round being filled in are saved in the device's localStorage
(`guygames:scorekeeper`).

## Rules

Each round, pick who's playing, the game, who picked it, and who had the best score. That
player collects $1 from everyone else in the round, or $2 each if they went out. When more than
one player went out (or several tie for best), they split the pot. It's paid in dollar bills,
so nobody gets cents: each winner gets the whole-dollar share and any leftover dollars go one
each to winners picked at random, decided when the round is recorded. Balances can go negative.

Before recording, each player who owes is marked **Cash** (paid on the spot) or **IOU**; the
choice is remembered per player and used for their later rounds until changed. An IOU
is owed to a specific winner: in a split pot, the payer's dollars are dealt out to the winners to
match their shares. IOUs between the same two people net out, and the IOUs card lists what's
still owed, each with a **Paid** button.

Players can join mid-night (they're in the next round unless unticked). The next picker is
suggested by rotating through the player list. **New game night** clears the players, rounds and
IOUs for a fresh table (it warns first if any IOUs are unpaid).

`ledger.js` holds the money rules with no DOM, so they can be checked on their own.
