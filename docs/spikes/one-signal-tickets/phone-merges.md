# Both machines' "needs you" on one phone screen

_Drafted by spike #251, not filed. File it if switching between the laptop's and the desktop's
Signal chafes once Chris has used the phone for a while._

Labels: `impact:medium`, `complexity:low`. Part of the phone epic (#252) if it's still open.

### Why
#251 weighed one Signal for every machine and chose to stay separate: 79% of what Signal logs
is the machine's own, MSI was dark 78% of a week, and a hub would need one machine to hold
another's launch rights. But the phone already pairs with both machines and asks each one
directly (#248). It can do the merging itself, with no Signal trusting another.

### Scope
- `/peer` (paired devices only) adds the few items that need Chris on that machine: sessions
  waiting on input, failed runs and PRs ready for review, each with a link into that machine's
  Signal. Capped at about ten, so a look stays cheap.
- On the phone layout (#249), a "Both machines" view lists them together, each marked with its
  machine. One tap opens the item on its own machine's Signal.
- A machine that doesn't answer shows `asleep` with when it was last seen, as the switcher does.

### Done when
- [ ] On the Pixel, with both machines awake, one view lists the waiting sessions of both, and
      a tap opens the right one on the right machine with no pairing page.
- [ ] With Legion asleep, the view shows MSI's items and "legion · asleep" within 5 s.
- [ ] No Signal holds another's token or cookie; the merge happens only in the phone's page.

### Out of scope
A server-side merge, a hub, or cross-machine actions. See `docs/spikes/one-signal.md`.
