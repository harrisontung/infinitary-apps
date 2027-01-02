# Typing through a revision on Android

A revised card's body is built again,
which closes the keyboard and loses the letters that follow,
so a revision that lands while a text box in the shown card's body,
or the note written over it,
has the keyboard waits until the typing stops (`PhoneTypedCard` in the kit).
The rule is the iPhone's (`docs/ios.md`, "A revision while you type"):
only a revision of the same opening waits,
the card's bar says `updated` in place of the task's key,
and a press made meanwhile sends nothing,
shows the new version with the typed words kept,
and says it was not sent because the card changed (`PhoneSession.takesPress`).

The card's reply field holds nothing back here:
a revision keeps it,
its words and its keyboard,
so the new version shows at once above it.

A body's box keeps the page's focus once Back closes the keyboard,
so the keyboard's closing ends the typing too.
With a hardware keyboard, which draws none, the box letting go ends it.
The new version comes up 300 ms after that,
so the caret moving from one box to the next is not a stop.
