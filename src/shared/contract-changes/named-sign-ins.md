`inf:accounts:add` and `inf:accounts:sign-in` take an optional `signInId` the asking view makes up: the sign-in then answers once it has started, and asking again with the same id is the same sign-in.
A new push, `inf:auth:flow`, carries that sign-in whole after each of its steps, and a new read of the same name answers it as it stands, or null once this run of the home has none by that id.
`inf:auth:prompt-reply` and `inf:auth:cancel` with that `signInId` reach only that sign-in, on the home as on a computer that runs work, and its prompts never show in another window's sign-in step; no other sign-in replaces it there, nor it another.
A home without the change refuses the option, so a phone asks it to update before it offers to connect a subscription.
A provider's `unavailable` gains an optional `command`, the line that installs its missing program on that computer.
