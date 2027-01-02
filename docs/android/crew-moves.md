# A task that moves between computers

By computer,
the crew stage draws a started task's move between two groups waiting,
crossing and landed or stayed,
as the desktop does (`docs/crew-orbits.md`,
"A task that moves between computers").

- `PhoneCrewMoves` ports the desktop's rule and its wires; an end this build cannot name draws no move.
- A crossing crewmate holds a second seat in `PhoneSceneRoster` only while its row says its work crosses.
  `PhoneSceneMotion` then keeps that half's last picture until the wires have come home.
- With animations removed, each state is one still picture.
- The crew summary and the crewmate's TalkBack name say where it is moving (`CrewMove.words`).

`PhoneCrewMovesTest` replays the desktop's own histories, wire places and boards (`PhoneCrewMoves.generated.json`).
