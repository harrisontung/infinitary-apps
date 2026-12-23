# Live voice: a call with the first mate

A call is a spoken conversation with the first mate, like a phone call.
A hosted live voice model the person picked hears them and speaks, and the first mate's own turn does anything the app or the crew must do.
To the person the voice is the first mate, and there is one of it: it speaks in the first person and never names a hand-off, not even to itself.
Dictation (`docs/architecture.md` §8) is unchanged and stays on this computer; a call is the one place speech leaves it, and only on the person's own provider account.

The window keeps a call in `useCallStore` (`src/renderer/src/call/callController.ts`), which starts it, ends it and is the one thing every control reads, so a call never runs without something on screen saying so.

## Where calls are offered

Every build offers calls: stable, alpha and development alike.

- The first mate's computer decides, since the call runs there, and `inf:call:shown` tells each window (`callsShown`, `src/renderer/src/app/store.ts`, false until answered) and each phone (`homeOffersCalls` in `ReadOnlySession.swift` and `PhoneSession.kt`).
  A phone asks each time it reaches that computer, so one that updates to another build is asked again; a computer whose welcome lacks `calls-offered` is never asked and offers none.
  The build of a phone app, or of a computer that only shows the first mate, decides nothing.
  A first mate's computer on a stable build from before calls left alpha offers none: one that knows calls answers that it offers none and its `Calls.start` refuses, and an older one leaves the question unanswered.
- Where the first mate's computer offers no calls, the message box has no phone, command search and Keyboard settings list neither call command, its key is refused, and Settings shows no Live voice group.
  A Gemini key kept from an alpha stays removable: the group then shows with Remove the Gemini key alone.
- The docs site describes calls on The first mate and What leaves your computer, and its Keyboard page lists both call commands.

## Settings

Settings → Intelligence → Models ends with **Live voice** (`src/renderer/src/settings/LiveVoiceGroup.tsx`), beside Decisions.
It lists every live voice model this computer's sign-ins reach (`LiveVoiceModels.models`, `src/core/call/liveVoiceModels.ts`):

- **Grok Voice** (`grok-voice-latest`), while a Grok subscription sign-in is on and not known to be signed out. xAI's model list leaves it out, so the app lists it for every such sign-in.
- **Gemini live models**, from Google's own model list read with the Gemini key kept for Live voice: each model whose methods include `bidiGenerateContent` and that can hold a call (`geminiLiveModels`, `src/core/call/liveVoiceKeys.ts`).
  Google also lists live models made for one job other than a conversation, and they cannot open the app's call: transcription and robotics models refuse its audio replies at setup, translation models accept the setup but refuse the typed card note every call sends next, and an extended-thinking model refuses a setup that sets no thinking level.
  Google's list carries no field that tells them apart, so the app leaves out each model whose ID holds one of those words: `transcribe`, `translate`, `robotics` or `extended-thinking`.
  The list is read again when Settings asks for the group and when the key changes.
- **GPT-Live 1.1** and **GPT-Realtime-2.1**, while a custom API saved for OpenAI's own address with a key is on ("OpenAI" below).
- **Nova 2.5 Sonic** and **Nova 2 Sonic**, while an Amazon Bedrock account that can open Nova's stream is on ("Nova Sonic" below).
- **Grok Voice through OpenRouter** (`x-ai/grok-voice`), while an OpenRouter account is on and not known to be signed out ("OpenRouter" below).

OpenAI's, Amazon's and OpenRouter's model lists say nothing of who may open these voices, so the app names them itself and the pick's test call says whether the account may use one.
A view from before these sources reads the list without them (`liveVoiceSourcesFor`, `src/core/connection/liveVoiceSourcesCompatibility.ts`).

A pick is kept only after two things:

1. **Its source's approval screen.**
   The first pick from a source opens a consent dialog naming what goes to the provider, what it costs and that nothing is sent until a call (`liveVoiceConsent`, `src/shared/liveVoice.ts`).
   Its version is `LIVE_VOICE_APPROVAL_VERSION`; a newer screen asks again before a call uses that source.
2. **One test call.**
   The model is sent fixed words (`TEST_CALL_WORDS`, `src/core/prompts/liveVoiceCall.ts`) and passes once it both spoke and asked for `work` within `TEST_CALL_MS`.
   A first try with neither within `SILENT_TRY_MS` gets one more, because GPT-Live sometimes lets a session's opening words pass in silence.
   A model that answered without both is marked as one that cannot call, and the earlier pick stays.
   So is one whose provider answers the opening request with HTTP 400 or 404, or refuses the setup's fields, since it does not know the model or what the call asks of it (`guard`, `src/core/call/liveVoiceModels.ts`).
   Gemini refuses by closing with code 1007: Google's transcribe, robotics and extended-thinking models close at the setup, whose fields they refuse, and its translate models close at the call's first typed note, so a 1007 close at either moment marks the model too (`GEMINI_REFUSED`, `src/core/call/voiceSession.ts`).
   Google closes with 1007 for a missing or malformed token as well, which the token minted for that one session just before it opens is not.
   HTTP 401 or 403 reads as a sign-in problem and 402 or 429 as a limit; neither marks the model.
   A test call whose tries end or run out with neither, and a provider closing the connection during setup with any other code, mark nothing: a quota close or an expired token reads the same way, so they say nothing about the model.
   The line under the row says what the newest test call came to and names the model it tried, never the earlier pick a failed one keeps (`liveVoiceCheckLine`, `src/shared/liveVoice.ts`).
   The first mate's computer keeps that check and the model it tried (the view's `tried`) until the next pick or Turn calls off, or until the app quits, so Settings closed and opened again, or opened in another window, still shows the line.
   A view from before `tried` gets the list without it (`liveVoiceTriedFor`, `src/core/connection/liveVoiceTriedCompatibility.ts`), and a view of a first mate from before it names the model only while its Settings stays open.

**Turn calls off** forgets the pick; approvals stay.

### The Gemini key

The key is a Secrets entry of its own (consumer `live-voice`, `docs/secrets.md`), added through a write-only dialog; nothing reads it back.
Secrets applies it to two requests to Google alone: the live model list, and a one-session token (`auth_tokens`) for each session of a call or test call, which opens within two minutes and holds for at most thirty; a quiet call takes a fresh one each time it opens a session ("A quiet call").
The session itself carries only that token, so the key never reaches the call or its address.

### How long a Gemini call lasts

Google ends an audio session opened without context window compression at fifteen minutes, so each session opens with compression's sliding window (`openGeminiVoice`, `src/core/call/voiceSession.ts`): as its context fills, Google drops the oldest turns and the session goes on.
A session still ends when its connection does, after about ten minutes on earlier Live models and about sixty on the newest, or when its token's thirty minutes run out, after which Google refuses what the call sends; the call moves to a new session at Google's `goAway` notice and before the token runs out ("A quiet call").

### OpenAI

Both voices take the key of a custom API whose address is `https://api.openai.com/v1`; one that gets its key from a command, or points anywhere else, reaches none.
The key stays with the connection's owner (`CustomApiAccountOwner`): it opens the socket itself, to OpenAI's address alone and under the same network and certificate checks as the connection's other requests (`src/core/pi/openAiVoiceSocket.ts`), and Disconnect closes it.
GPT-Realtime speaks the same realtime protocol as Grok Voice, with its own setup fields (`OPENAI_REALTIME`, `src/core/call/voiceSession.ts`).

GPT-Live speaks OpenAI's Live protocol (`src/core/call/gptLiveVoice.ts`).
It calls no tool: it marks the moment it needs work done, and what was asked is read from its own transcript of the person, once the words have settled (`HeardTurns`, `src/core/call/heardTurns.ts`).
A word heard goes into one request and never a second, so a mark with nothing new said is told its work is already under way.
What the person says on either side of a short reply the voice begins as they stop, such as "Sure." after "Hang on a second.", is one request only when they go on within two seconds (`MID_REQUEST_MS`).
A listening sound the voice makes later in their pause, such as "Mm." a second or more after they stopped (`REPLY_MS`), invites them to go on, so their words on either side of it are one request whatever the pause, as with a question it asks.
A result longer than one append takes goes in pieces that join back to it exactly (`appendPieces`).
Each result the voice says carries a note that it is the whole result (`wholeResult`): without one, GPT-Live makes up details to go with it.
A result that comes while the person asks for something else waits until the voice has answered or marked those words, because GPT-Live drops the words a result lands on.
That wait ends after four seconds (`ANSWER_MS`), or once the person has paused for two (`MID_REQUEST_MS`) when they are still talking then.
Words it still let pass by then become a request of their own, so the first mate answers them rather than the voice guessing.
Only a sentence the voice begins after those words began answers them (`HeardTurns.answered`): GPT-Live can pause mid-sentence while the person speaks and finish it after, as in "Sure, setting … that now.", and the rest of that sentence answers nothing.
A sentence begins after one ends, or at a capital letter, since a sentence the person cut off ends with no mark.
The session's clock moves only with the audio it is sent, so the app sends silence until the microphone starts and whenever it sends nothing, as during a mute; GPT-Live sends audio without a pause too, and the app drops the pieces that hold only silence.
The test call's typed words go in as the session opens, since GPT-Live reads a later typed note without starting work.

OpenAI takes speech at 24 kHz, so `upsampler` raises the window's or phone's 16 kHz on the way.

### Nova Sonic

Nova Sonic talks on Amazon Bedrock's two-way stream, signed with the account's AWS profile (`src/core/pi/bedrockVoice.ts`, `src/core/call/novaVoice.ts`).
AWS takes no Bedrock API key on that stream and serves it from some regions only, and an organization's own address is approved for its own requests, so an account with only a key, in another region or on such an address lists no Nova voice.

AWS's client answers only with the voice's first words, which may wait for the person's, so the stream counts as open once AWS accepts the request.
Destroying that client leaves the stream open; only its abort ends one.

A stream holds at most eight minutes.
A longer call moves to a new stream with the conversation so far, in a quiet moment after `NOVA_MOVE_MS` and whatever is being said at `NOVA_MOVE_BY_MS`.
While the next one opens, speech and results wait and then go to exactly one stream in order (`OneStream`); a move that fails leaves the call where it was and tries again.
A result for a request the old stream made is told to the new one in words.

### OpenRouter

Grok Voice through OpenRouter speaks xAI's protocol at OpenRouter's realtime address, with the OpenRouter account's key in the connection's header.
Its approval screen says the call goes to OpenRouter, which passes it on to xAI.

## A call

`inf:call:start` opens a call for the window or phone that asks (`Calls`, `src/core/call/calls.ts`); one call at a time, whichever computer or phone started it.
Its pushes, `inf:call:live`, go to that window or phone alone: state (`connecting`, `live`, `ended` with why), the voice's audio, a cut when the person talks over it, words heard and said, how many requests are still working, a move the voice pressed on the window's cards ("Moving through the cards"), and, to a listener that reads them, each turn as it changes ("Turns").
It ends when the person hangs up (`endCall`), the window goes, the connection to the first mate's computer closes, the provider closes it, or it fails; while a call is on the dictation key is the call's ("Mute") and the ambient music hushes.
A window ends its own call when its connection to the first mate closes, on another computer or its own, since the first mate's word of that end has no connection left to come by: it hears the call end, says The call dropped and no longer has the microphone (`CallsOverLink`, `src/main/callsHere.ts`); every live voice model ends the same way, since the window's side reads only the call's own pushes.
A window that hangs up while the call still opens gives the microphone back as soon as the system hands it over, and ends the call as soon as it learns its name.
`src/renderer/src/call/callController.bounded.test.ts` checks that over every order of starting, hanging up, muting and the answers a start waits for, up to eight events.

A window reaches the first mate over a connection that outlives it, through the local door on the first mate's own computer and over the paired link from another (`docs/view.md`), so the first mate hears that connection, never the window, as the call's listener.
So the window's own program ends the call at the first mate (`inf:call:end`) when the window that started it closes, loads another page, as a reload does, or its page dies, whether or not the app loads that page again (`CallsOverLink.start`, `src/main/callsHere.ts`).
It does so at once when the call has its name, and otherwise as soon as the first mate names it: in the start's answer, or in the call's first push while that start is the only one on the connection still waiting for an answer.
The voice's session closes, the microphone is no longer allowed, and the next Call from any window starts rather than finding a call already on.
`src/main/callsHere.test.ts` checks over every order of up to nine events from two windows on one connection - each window's start, the voice opening, the first mate's next push or answer arriving, a window going, the voice ending the call and the connection closing - that the first mate is asked to end a call only after the window that started it went, and once at most, that no call stays on after its window went, and that the microphone is allowed exactly while a call is on.

### The look

How it is drawn is the design skill's `components/voice/VoiceInput.prompt.md`, "On a call".

- **Call** is the phone at the end of the empty message box, and `call.toggle` (⌥⌘C, `docs/keyboard.md`) does the same.
  Neither starts a call while a recording runs in any field, since the call takes the dictation key that would stop it; the button is then not drawn.
  With no live voice model picked, either opens Settings at the Live voice row and calls nobody (`callFirstMate`, `src/renderer/src/app/shellCommands.ts`).
- During a call the message box grows by one row: End, the voice level, the time and Mute (`CallRow`, `src/renderer/src/design/voice/CallControls.tsx`).
  The box stays open for typing, and a typed message is an ordinary one.
  The voice level shows who speaks: the person's bars, the first mate's line, or the line of work under way while a request has no answer.
- While Settings or a maximized card covers the message box, the top bar shows the call as a chip with the same time, Mute and End (`CoveredCall`, `src/renderer/src/app/CoveredCall.tsx`), so an open microphone is never out of sight.
- The first mate keeps its listening pose for the whole call, and its working one while it works.
- End is one press on its control or `call.toggle`; Escape never ends a call.
  When a control goes away while it holds the keyboard, focus goes to the message box, or to the next control in the top bar.

### The words

What the person was heard to say and what the first mate says back show in the two lines above the message box as they come (`src/renderer/src/call/callCaption.ts`), with the mark that says they were spoken.
They are the window's alone and last one exchange.
Once a spoken request is a message on the record, that round takes their place and carries the mark there and in the conversation (`spoken`, `src/shared/conversation.ts`).
The provider may write the person's words out after the request they became, so words heard between a spoken round and the first mate's next words are that round's own and show nowhere else.

### Turns

The first mate's computer also holds the call's words as turns, one per exchange, so every window and phone can draw the same thing (`CallTurns`, `src/core/call/callTurns.ts`).
A turn holds the person's words in the order heard, the requests that took them as the first mate received them, the voice's presses, the voice's words and the first mate's answer, under one key for its whole life.
It reads typed facts alone, never what the words mean:

- A turn opens when the app's own speech detector hears the person (`speaking`, read piece by piece by a quiet call whether or not a session is open), when words arrive with none open, or when the voice speaks first.
  A turn that closes while the detector still hears the person opens the next one at once, hearing them.
- Words the provider is still writing out go in as the person speaks, marked unsettled, and its completed transcript settles them in place (`hearing`, `VoiceEvents`): Grok Voice asks for them by naming `grok-transcribe` as its transcription model and sends the whole turn so far each time, which may correct earlier words, and repeats each as a completed transcript still marked `in_progress`, which the adapter reads as words being written out; GPT-Realtime sends pieces, which the adapter joins per item; GPT-Live and Gemini already send pieces as they hear them; Nova Sonic sends the person's words once per turn.
  Only turns get these words: a window or phone that does not read turns hears the completed words alone, and they never count as an answer to a held press nor join what a new session is retold.
  A turn shown as it came whose completed transcript is empty ends empty, and one whose transcription failed keeps the words written out before it.
  A quiet call leaving a session ends each turn that session was still writing out: a turn the provider took keeps its last words, and one whose audio goes on to the next session ends empty, since that session writes it out again under its own item.
  At the call's end every word settles as last shown, since no provider completes words after it.
- Words with a provider item go into the turn that holds that item, so words written out after their turn moved on, or a corrected transcript, replace their own text there and are never shown twice; words without one follow the turn's last piece as the provider spaced them, with a space added only after a finished sentence (`joinHeard`, `src/shared/liveVoice.ts`), and the voice's words join exactly as they arrive.
- A request takes every word of its turn not yet sent; its turn is the one whose words the voice is answering, else the open one.
  Words heard after a request and before its answer join the same turn, unsent, until a request takes them; a request that takes words left in a turn the first mate answered, or one a typed message closed, moves them into a turn of their own.
  A request that replaces another (`finishes_last`, "What the voice is told") leaves only the whole, with the replaced request's words, in the turn holding its newest words.
- A press or move by voice takes its turn's words the same way and stands in that turn.
- A turn stops taking words once it is answered, once the person was quiet for `QUIET_TURN_MS` (5 seconds), at a typed message or at the call's end; it still takes its answer.
  It is answered when the first mate's answer to each of its requests came, or once `SAME_TURN_MS` (1 second) passed from the start of a voice reply, uncut, with no request open and the person quiet; a reply shorter than that answers only once the second has passed.
  A reply the person started speaking over inside that second, or one that began while they were still speaking, is held: it answers nothing until the provider's cut withdraws it, however late and even after its audio played out, and the turn goes on taking words.
  The hold ends once the person has been quiet for `CUT_WAIT_MS` (2.5 seconds, longer than a provider takes to cut; the detector turns off at every pause between words) with no cut, since the sound most likely was the voice's own in the microphone; the reply then answers.
  It also ends when the person starts again, past the reply's first second, after a pause longer than `RESUME_GAP_MS` (0.8 seconds, longer than the pauses between words): that is their next exchange, so the reply answers its turn and their words open a new one.
- Each reply of the voice starts with its first audio or words and ends once its audio has played out at 24 kHz (`ReplyClock`).
  Words that come after a reply's audio played out wait until audio or `REPLY_GAP_MS` (0.5 seconds) decides: audio inside that spare continues the reply and they join it; otherwise, or at a cut, they start the next reply, since GPT-Realtime sends a response's first words before its audio.
  The voice's next reply after an answer it was handed to say, or after a press or move it made and was told the result of, stands in that turn, even once it closed, unless the person speaks in another turn first, before or after the answer came, when it stands in theirs.

`Calls` sends each turn that changed, whole, as the push `turn`, and names the reply of each audio push, only to a window or phone whose connection lists `call-turns`; any other keeps hearing exactly today's pushes, `words` included, so an older phone keeps its captions.
No window or phone draws turns yet: each keeps its caption until its own part lands.
A spoken request's message keeps its turn's key (`callTurn` on `captain_asks.call_turn`, the `user_turn` event, the last round and the conversation round), so the record can show one turn's spoken messages together; a message saved before reads with none.
The turns stay in the first mate's computer's memory for the call and go with it.

`scripts/live-voice-replay.ts` hears through the shipped speech detector, waits past the quiet stretch once before its first request so a closed session reopens on speech, listens for turns, and keeps each turn push and each audio push's reply in a turns log on its protocol log's clock.

`src/core/call/callTurns.bounded.test.ts` checks over every order of up to five events from speech starting and stopping, words with and without an item, a corrected item, an item taken before its words, the voice speaking, being cut and playing out, a request, one that replaces the last, an answer, a press, a typed message, a second passing and the quiet passing, each followed by the call's end, that every word heard shows in exactly one turn with its newest text, that no turn's key is dropped or given twice and a word changes turn only when a request or press takes it, that a closed turn gains no newly heard word, and that at most one turn takes words, none after the end.

### Mute

Muting stops sending the person's voice; the first mate can still speak, and the call goes on.
Mute is the control in the row or the chip, the command `call.mute`, or a tap of the dictation key.
Holding the dictation key while muted opens the microphone until it comes up; a key that also holds shortcuts opens it only once the press is clearly a hold, and another key pressed with it makes it that key's shortcut (`src/renderer/src/call/callKey.ts`).
The dictation key never dictates during a call, even in a press the call ends under.

Speech not sent yet when the person mutes is dropped, and nothing said while muted is in any piece (`SpeechGate`, `src/renderer/src/call/callAudio.ts`).
After the mute one second of silence follows (`MUTE_TAIL_MS`), then nothing: the provider ends a turn when it hears the person stop, so without it words said just before a mute would wait unanswered.

### A call that ends by itself

One line under the message box says why, with one button (`CallNotice`, `src/renderer/src/app/CallNotice.tsx`):

| What happened | The line | The button |
| --- | --- | --- |
| A call that was on ended without the person, the connection to the first mate's computer included | The call dropped | Call again |
| It could not start | The call could not start | Try again |
| The picked model is not there to call | The live voice model's sign-in or key is gone | Open settings |
| Another window holds a call | A call is already on in another window | Try again |

It goes once the person calls again or sends a message.
A microphone the system refuses shows its own line instead (`docs/composer.md`, "Voice").

### What the voice is told

The voice opens with the served call instructions and the tool `work` (`src/core/prompts/liveVoiceCall.ts`): it is the first mate, answers small talk, asks about how it speaks and what the card in front says straight away, and calls `work` with the person's own words for anything to do, change or look up, and for a wish or a preference for how things go from now on.
A call from a window that runs the voice's moves opens with `MOVING_CALL_SETUP`: a second tool, `press`, beside `work`, and the instructions gain `PRESS_INSTRUCTIONS`, which say to call `press` for every move on the card stack and every answer on the card in front, and `work` for everything else, to say in a few words what moved and where a card brought forward was, to say a button's words as it presses it, never to call `work` beside a press, even when it says "Got it." as it presses, and to ask first when unsure which button, option or question the person means.
GPT-Live, which calls no tool, opens with `MARKING_INSTRUCTIONS` instead: the same rules, worded for marking when it needs work, so on a GPT-Live call the voice only talks and every move goes to work.
A voice with the `work` tool calls it in the same reply it hears the request in, and says a short first-person acknowledgement in that same reply, never one alone for a new request (a request said again with nothing new while it is under way gets only "still on it"): a voice told only to acknowledge while work runs may say "On it." and never call `work`, and one told to call `work` first stays silent until the result where the work call waits for it, as on GPT-Realtime.
GPT-Live's marking wording still has it acknowledge while work runs.
Every voice says a result as its own.
Calling `work` is its own doing, so it never says it hands, passes or notes anything for anyone, itself included, never waits aloud to see what comes back, and never speaks of itself in the third person or of a copy of itself.
It starts each request once, but words that add to, finish or correct a request still under way go to `work` again as the whole request, the earlier words included, since work under way has only the words it was sent; when that is the last request it sent, it sets the tool's `finishes_last` flag (`FINISHES_LAST`, `src/core/prompts/liveVoiceCall.ts`), which the realtime, Gemini and Nova Sonic voices all declare.
A provider can end a turn at a pause mid-sentence, so the rest of a sentence can arrive after its start became a request; words that make sense joined to the end of the last request finish it, even one that sounded whole.
Only a request said again with nothing new gets "still on it".
GPT-Live's marks carry no words or flag, so for it the app sends the words said since its last mark (`HeardTurns`, `src/core/call/heardTurns.ts`) as a message of their own, and the first mate reads them right after the earlier request.

### Moving through the cards

`press` moves through the cards of the window holding the call at once, with no first mate turn.
It names one move by its keyboard command's id, from `VOICE_MOVES` (`src/shared/voiceMoves.ts`), which the tool lists with the English words `VOICE_MOVE_WORDS` gives each:

- The next, previous or next new card, and Go to a card, with the title words the person said in `card`.
- Scrolling the card in front up or down.
- Maximizing or restoring it, showing or hiding its thread, and a task card's tabs.
- Putting the card in front aside, and bringing back every card put aside.

Every move but putting aside and bringing back changes only what the window shows and is never saved.
Putting a card aside and bringing cards back go through the same path as the card's minus and Put every card aside or bring them back, which saves `minimized` on the card (`CardService.setMinimized`) for every Mac and phone; it decides nothing and wakes no one.
The voice never puts every card aside: `cards.minimize-all` from the voice only brings cards back.

`Calls` sends a move only to a window whose connection lists `call-voice-moves`, as the live push `inf:call:live` of kind `move`; a phone lists no such change, so its call is offered `work` alone.
A press naming anything else moves nothing, and the voice hears that it is not a move and to call `work` for anything else.
The window runs the move as its key or command search would (`runVoiceMove`, `src/renderer/src/call/voiceMove.ts`), through the same refusals, with `CommandVia` `voice`; scrolling reaches the stage's own scroll, since the scroll keys work only in a message field.
With Settings open, a move first returns the window to its cards and waits for them to draw, since Settings refuses every stack move and no move of the voice's closes it (`move` in `callController.ts`).
Go to a card reads every card's place first (`inf:cards:places`), then picks the open card or row whose title holds most of the spoken words, wherever it stands, and brings it forward instead of refusing: a card put aside comes back through the minus's own request, one the project focus holds back is let through, and a row of an automation's card brings that card, which draws the row only inside its body.
A crewmate's card held for its close-out comes forward through bring forward's own request (`inf:cards:show`), as every surface's bring forward does (`docs/card-threads.md`, "Moving a card").
One waiting on its author's answer, its change's merge or the end of another writer's turn moves nothing, and the voice hears where it waits and when it comes back.
A crewmate's card the home still keeps waiting after the request moves nothing too, and the voice hears it could not be brought forward.
The window answers on `inf:call:moved` that the move ran, with the card in front once the stage drew it and where that card stood before (`from`: aside or held back), or with its own refusal words, in English, since they are served to the voice.
A go-to's answer waits for its card to reach the front.
Putting a card aside, going to one put aside and bringing every card back move only once the home saved them and the window read the cards again, so those answers wait for the card to reach or leave the front, or for the cards brought back to leave the put-aside list, up to two seconds (`ranMove` in `callController.ts`).
`Calls` then tells the voice the card in front and gives the press its result: what moved, the card in front now and, for a card brought from elsewhere, where it was, or that nothing moved and why, which the voice says.
A move the window does not answer within `MOVE_WAIT_MS` is answered that the screen did not answer.

### Answering the card in front

On a call that runs the voice's moves, `press` also answers the card in front as the person's hand would, with no first mate turn (`voiceCardAct`, `src/core/call/voiceCardActs.ts`; the home side is `homeVoiceCardHost` in `homeCardActs.ts`):

- `card.pick` picks options of a question by value or label, `|` between several for checkboxes; a radio or select takes one, and an empty value clears the pick.
- `card.type` types words into a text question, into a question's Something else row, or, naming no question, into the card's reply field, whose words go with the next button.
- `card.press` presses a button by id or label, Decline, Got it and Done included, at the version the note named.
- `card.reply` adds a line to the card's thread, which leaves the card up.
- `card.confirm` presses a button held for the click after the person's spoken yes ("Buttons held for the click" below).

Picks and words go through the card's draft (`CardDrafts.change`), so every window and phone shows them, and the voice gets the note again with them.
A press takes the path a click takes (`CardActions.act`, or `pressNote` for a note), with the draft's answers and words, as a submission of input kind `voice` bound to the card's version; the choice, the thread line and any ask it opens are marked `through: "voice"` (`asTheVoice`, `src/core/askedFromTheCommand.ts`).
The window draws such a thread line as said on a call, the conversation marks the round spoken, and the first mate reads the choice as spoken on a call.

A press acts only on the card in front, at the version its note named; a card revised since is refused, and the voice reads the new note.
A button is held for the click when it carries an effect, a care level, `passes`, `critique`, `until` or `sendDraft`, when a marked yes rides on it, when the card is one a live validation request waits on (every button there answers the request), or when it is the app's Decline on a step only the person can do, which would drop the step (`heldForVoice`, from `cardClickHolds` in `src/core/orchestrator/automaticChoice.ts`); the voice presses one only after the person's spoken yes, and never one that stays the click (`voiceHoldOf`); the note and the press read this one rule.
As in the window, the card's recommended button waits while a required question has no answer, and the voice hears which question; a question the body opens answered (a checked option, a select's opening value, a prefilled field) counts as answered until the person changes it.
A press sends each question the person left untouched as a click does (`docs/card-authoring.md`): its opening answer, unchanged, or for a question the person may skip, its Default, marked skipped.
A phone call is offered `work` alone, so anything about a card from a phone still goes to the first mate.
Each refusal is served to the voice in English (`CARD_ACT_REFUSALS`, `liveVoiceCall.ts`).

### Buttons held for the click

A press of a button held for the click runs nothing at first: `voiceCardAct` answers that it is armed, and `Calls` keeps the card, its version, the button and where on the call's own order of events the press came (`Calls.arm`).
The window holding the call lights that button with an accent ring and says it waits for the person's yes (`armed` on `inf:call:live`, `useCallStore.armed`, `StackedCard`), and the voice hears to read the button back in one sentence and ask whether they are sure.
The press runs when the voice then calls `card.confirm` with the same button and version, and only when, since the arm, the voice said its read-back and the provider then heard the person speak; it goes through `CardActions.act` with source `voice`, as the person's choice through voice.
Words of a turn the provider took at or before the read-back never count, even written out later (`taken`, the realtime protocol's commit of a turn, which the quiet-call wrapper passes on with each heard turn's id).
A voice whose provider names no turns (Gemini Live and Nova Sonic, which send no `taken`) cannot tell the person's yes from late words of an earlier turn, so a held button stays the click there: the card note marks it as the person's click and a press is refused (`namesTurns` on `OpenedVoice`, `canArm` in `calls.ts`).
A confirm that finds anything else refuses and drops the arm, and so does any other press, a different card in front, a new version of the card, or the call's end; the light goes out with it.
A window whose connection does not list `call-voice-held-presses` cannot light the button, so the voice's press of a held button there stays refused.

Some buttons stay the person's own click even after a spoken yes, and the voice's press is refused at once (`clickOnlyForVoice`, `src/core/orchestrator/voiceClickOnly.ts`): Always allow, on an integration's ask or a Secrets use, Yes, make it standing, and a press with a reader row's From now on ticked, which grant beyond this card; a merge past the branch rules; a Run in Terminal step; Keep and Bring into Secrets, which take typed values; and any open other than a task's browser, since no window would receive it.
`CardActions.act` refuses the same list for source `voice`, whatever path the press took.
A browser hand-off the voice pressed opens in the window holding the call (`browser` on `inf:call:live`).
A Secrets Allow still asks for the computer's own confirmation (Touch ID or the password) after the spoken yes, as after a click.

### The card in front

The window or phone names the card in front at the start and whenever it changes (`inf:call:card`, in a window `follow` in `callController.ts`); the voice gets its title, version, words, its buttons by id and label, with the recommended one, those that need the person's yes and those that stay their click marked, its questions by name and kind with their labels, options, required and recommended marks and what each holds now (the draft's answer, else what the card opens with), and the words in its reply field (`cardNote`, `src/core/call/cardNote.ts`; `questionForms`, `src/shared/cardQuestions.ts`).
The note holds at most 1,200 characters, and only the card's words give way: the title, every button and every question always go whole, and a longer card's words end at the last whole sentence, heading or list item that fits, or at a word end when not even the first one fits, followed by a line saying the card goes on past there (`cutAtSentenceOrWord`, `src/shared/textCut.ts`).
When the card in front is revised or its draft changes, the voice gets its note again (`Calls.cardsChanged`); a card that changed nothing the note says is not told twice.
Grok reads no conversation item as context, so on the realtime protocol the card rides the session's instructions; Gemini, GPT-Live and Nova Sonic get it as a note in the conversation that asks no reply.
Every voice hears the card a call opens on in the same words, as the one the captain already had in front, with nothing shown on the call yet and any other card to be looked up, and each later card as a change (`openingCard`, `cardInstructions` and `silentCardNote`, `liveVoiceCall.ts`); a session opened partway through the call has its card in its instructions as the card in front now.
A card told as a change as the call opens reads to GPT-Live as one it has just shown, so it answers a request for the next card with that card and starts no work.

### The bridge

Each `work` call goes to the first mate's real turn loop (`FirstmateAgent.converse`) as a message marked spoken, with the card in front as its visible card.
A spoken message is saved like a typed one, with `captain_asks.spoken = 1`, and the first mate's wake carries a note that it was spoken: it answers spoken words before any other work in its turn, answers every spoken message since its last reply in one or two short sentences for the ear, puts anything longer and any choice on a card, and asks on a card for an action that needs the person's own typed words (`spokenOnACallNote`, `src/core/orchestrator/wakes.ts`).
A spoken message keeps no captain text (`captainAskText`), so the correction detector and a retry never read it as typed input, and its authority is marked spoken (`ActionAuthority.spoken`), so a direction cannot cite it as heard from `turn` (docs/knowledge.md, "Heard from the captain").
It still passes the holds an ask passes, such as the card-question hold, and the actions that need the person's own typed words and every merge stay on cards.
Asked by voice to put a card aside, bring one forward or bring every card back, the first mate makes the same moves as the window's minus and its show (`card-aside`, `show-card`), and its reply can say where the card landed from the place its read gives (`docs/card-threads.md`, "Moving a card").

A request with `finishes_last` goes as the replacement of the message the voice's last request opened (`replaces`, `docs/task-capture.md`, "Taking back a message"), so the first mate acts on the whole request once: that message is taken back, withdrawn if no turn read it yet, stopped if a turn is reading it, or undone if a turn already acted on it.
The whole request is what the captain said, so the message it replaced shows nowhere: the last turn and the conversation leave it out (`shownAsk`, `src/core/storage/askStore.ts`), and the whole request carries no Edited mark (`docs/composer.md`, "Taking back"); the phones read both from the computer and draw the same.
No undo turn runs for that message when nothing came of it but the voice's spoken reply (`queueTakenBackWake`, `src/core/orchestrator/takeBack.ts`), since its line would stand beside a message that shows nowhere; when something did, such as a task filed, the undo turn still runs and its line is kept on that message.
The flag replaces nothing on a call's first request, once the last request's message has its answer, after a press, which opens no message, once another message, such as a typed one, is the newest, or past the minute a message may be taken back (`TAKE_BACK_WINDOW_MS`), since a call shows no draft to mark; the request then goes as a message of its own.
A request with its answer is no longer under way, and after a press the voice's last request opened no message, so neither leaves a request the flag could finish; real voices do set the flag on a new request said after an answer, which would otherwise take back the answered message and undo what it did.

`CallBridge` (`src/core/call/callBridge.ts`) matches the first mate's replies to the voice's requests:

- A reply answers every open request whose message opened no later than the message it answers; the newest of them is spoken, and the rest are added without a reply of their own, so the voice speaks once.
  So the reply to a replacement answers the request it replaced too, and the typed line of a message withdrawn unread answers none.
- A request whose message never opened is answered at once with the failed result.
- A request still open after `WORK_WAIT_MS` is answered with the slow result, in which the voice says it will put the answer in the conversation, where the first mate's later reply lands.
- A failed first mate turn answers every open request with the failed result.

A reply handed to the live session is the answer to each spoken message it answered (`FirstmateAgent.spokenOnCall`, `docs/task-capture.md` "Answer delivery"), saved before the turn that wrote it is judged, so no output-only retry runs after words the person already heard.
A reply that reaches no live session saves nothing, so its message keeps its retry and notice.

`src/core/call/callBridge.test.ts` checks this over every order of two requests and their replies, failures and waits up to five events.

### Speaking before the turn ends

A spoken message gets no turn of its own: it is served with whatever else waits for the first mate, such as a crewmate's report, and the reply line comes only once the whole turn ends.
So the first mate answers spoken words first and says its answer with `say_on_call` (`src/core/pi/callTool.ts`) as soon as it has it, then goes on with the rest of the turn.
The words take the reply line's own path into the call (`Calls.say`): they stand beside the newest message the turn read, answer the same open requests and count the same way, so every live voice model speaks them alike.
The reply line at the turn's end then finds those requests answered and is not spoken again; a spoken message the turn reads later is still open, so a later say or the closing line answers it.
With no call on, or no open request for a message the turn read, nothing is said and the tool answers so.

### Audio

The window captures with Chromium's echo cancellation, noise suppression and gain control on, at 16 kHz mono, in pieces of about 100 ms (`CallCapture`, `src/renderer/src/call/callAudio.ts`), and plays the voice at 24 kHz in the same window, so the echo canceller hears what it plays.
From the moment the call is live until it ends, the window also plays a 30 Hz sine 60 dB below full scale at its peak straight to the speakers, past the voice's level meter (`CallPlayback`; `WAKE_HUM_HZ` and `WAKE_HUM_GAIN` in `src/shared/liveVoice.ts`).
Many USB speakers, sound adapters and headsets switch their amplifier off in quiet stretches and take a quarter to half a second to switch it on again, which cut the first word of each reply; the hum keeps them on, and sits under what small speakers reproduce.
Keep the hum under about 50 dB below full scale: louder, the echo canceller treats it as the voice talking during the call's first seconds and drops the person's first words, which a 40 dB hum did to a sentence spoken right after the call went live.
Audio is only ever in memory: nothing writes it to disk (D-13).
The main process allows the window's microphone during a call even with dictation off (`src/main/callsHere.ts`).
On a Mac the first call can be the first time macOS asks for the microphone, so the sentence it shows names calls as well as dictation (`docs/composer.md`, "Voice").

### A quiet call

Providers bill a session for the time it is open or the audio it is sent, silence included, so a call closes its session while nobody speaks and opens a new one when someone does (`openQuietVoice`, `src/core/call/quietSession.ts`).
The call itself stays on: the person sees no change, and only the provider's session comes and goes.

- **The detector.**
  Silero VAD (`resources/silero-vad/`, MIT, shipped beside the app as `silero-vad/`) runs on ONNX Runtime on the first mate's computer and reads each piece of the person's audio (`SpeechDetector`, `src/core/call/speechDetector.ts`).
  Speech starts at two windows of 32 ms in a row at 0.5 or more, since a fresh detector can read room noise that high once, and goes on while windows stay at 0.35 or more.
  A computer that cannot load the model keeps every call's session open, as before: an Intel Mac, whose package carries only the Apple silicon build of ONNX Runtime (`docs/architecture.md` §8), is one.
- **Closing.**
  After `QUIET_MS` (30 s) with neither the person nor the voice speaking, the session closes, even while work runs.
  Each provider keeps its own turn detection while a session is open.
- **Reopening.**
  While closed, the last `HOLD_MS` (0.5 s) of audio is held, which includes the start of the first word.
  On speech a new session opens with the conversation carried over; the held audio, then everything said while it opens, goes to it in order through `OneStream`.
  A first mate result or a typed message that arrives while closed opens the session first and is then spoken.
  A session that cannot reopen ends the call with the failed line.
- **The card in front** rides each new session's instructions, and mute works as before: muted audio is silence, which opens nothing.

How each voice carries the conversation over, and when a long call moves to a new session (`voiceLimits`, `src/core/call/liveVoiceModels.ts`):

| Voice | Carried over by | Moves before |
| --- | --- | --- |
| Grok Voice at xAI | `conversation_id` on the new address, with `resumption` on; past `resumeMs` (25 minutes closed, since xAI drops a conversation after 30 quiet ones) the recent turns are retold | 120 minutes |
| Grok Voice through OpenRouter | Recent turns retold in the instructions; OpenRouter passes no resumption on | 30 minutes |
| Gemini | The newest resumable `sessionResumption` handle, with a fresh one-session token; a refused or expired handle (past 50 minutes) is retold instead | the token's 30 minutes (`TOKEN_LIFE_MS`), and at each `goAway` |
| GPT-Realtime | Recent turns as conversation items | 60 minutes |
| GPT-Live | Recent turns as the `session.start` input, ending on the voice's turn | no limit named |
| Nova Sonic | Recent turns after the system prompt | its own eight-minute move (above) |

Retold turns are the newest 8 KB (`RETOLD_BYTES`), told as what was said so far, never as a reconnect.
They keep the order the turns were spoken: a realtime transcript of the person can come after the voice's reply, so the turn takes its place when `input_audio_buffer.committed` names its `item_id`, and the transcript with that id fills it.
A voice moves in a quiet moment once `MOVE_LOOK_MS` (5 minutes) or less is left, and at `MOVE_BY_MS` (1 minute) whatever is being said, so a call that never goes quiet still moves in time.
A provider keeps a turn only once it takes it: a realtime voice says so with `input_audio_buffer.committed`, and a turn followed by `TAKE_MS` (5 seconds) of quiet or by the voice's answer counts as taken for any voice.
A quiet moment moves only once the turn was taken and the voice answered it, or `TAKE_MS` passed, so only an answer slower than that or a forced move can be cut off.
A move before the turn is taken, at `MOVE_BY_MS` or a provider's notice that it will end the session, sends the new session the whole turn so far, from half a second before its first word, up to a minute of it.
The old session closes before the new one opens, since Gemini refuses a handle a live session still holds.
A result for a request the old session made is told to the new one in words (`tellEarlier`).
`src/core/call/quietSession.test.ts` checks over every order of up to five events from speech, sound, a quiet moment, quiet, the provider taking the turn, the voice answering, openings, a provider's notice that it will end the session and results, with a time limit that forces moves, that the session taking a turn was sent every piece of it once and in order, that no later session gets a piece an earlier one took, that a session that took a turn stays open until its voice answers unless the take stretch passes or its limit, its end notice or a quiet stretch closes it (the check sets the take stretch out of reach), that each result reaches one session, and that nothing reaches a closed session.

What it saves differs by voice: Grok Voice, Gemini, OpenRouter and GPT-Live bill an open session's time or its silent audio, so a quiet call stops costing; GPT-Realtime already bills no silence, so it saves little there, and Amazon does not say how Nova Sonic bills silence.

## From another computer

A window that works as a view of another computer (`docs/view.md`) starts the same call: the first mate's computer holds it, with the live voice model picked there, and the provider's sign-in or key never leaves that computer.
The window's speech, the voice's speech and the card in front travel over the paired connection, encrypted end to end, as the rest of the window's work does (`docs/connection.md`).
Straight to the provider would save the hop, but it would hand each device a session secret, reach a server the devices otherwise never meet, and build every provider's protocol again on each phone.

The microphone and the loudspeaker are the window's own, and the window's own program allows the microphone only while a call is on there.
A call ends when its connection ends, and the first mate's word of that end has no connection left to come by, so the window's side ends it there too with the reason `listener-gone` and the microphone closes (`CallsOverLink`, `src/main/callsHere.ts`).
A window that goes while the connection stays ends its call there as on the first mate's own computer ("A call").
The window offers a call only where that computer's build does ("Where calls are offered"), and a first mate from before calls refuses the start as any call it does not know.

## From a phone

The iPhone, iPad and Android apps hold the same call over the same connection; what they send and hear is the same 16 kHz and 24 kHz speech.
`PhoneCall` is the phone's side, one port in each kit (`PhoneCall.swift`, `PhoneCall.kt`), and `PhoneCallSound` in each app is its microphone and loudspeaker.
A phone offers Call only while the first mate's computer offers calls ("Where calls are offered") and lets the phone act; otherwise the message box has no Call and its key does nothing.

A press of Call goes in this order, so a person is asked for the microphone only when a call can open:

1. The phone asks the home whether a live voice model is picked and its sign-in or key holds (`inf:settings:live-voice`).
   Its hello lists `live-voice-sources`, so a pick from any provider counts.
2. The phone asks for the microphone, the first time only.
3. The home opens the call, and then the phone opens its sound.

A hang-up at any step ends the call there, and a call started right after waits until the one before has its answer and its sound has closed.

**Sound.**
Both apps use the phone's own voice processing, which keeps the voice on the loudspeaker out of the microphone: voice processing on the audio engine on iOS, and the voice-call source with the echo canceller on Android.
A phone that will not open it opens no call.
The audio engine on iOS stops whenever its route's channels or rate change, turning voice processing on and headphones coming or going included, and iOS says so only afterwards (`AVAudioEngineConfigurationChange`).
So `PhoneCallSoundKeeper` (`PhoneCallSoundKeeper.swift`) watches for that notice before it makes the engine and starts the same engine again at the new route's rate; it turns voice processing on once, since a new engine's would set off another notice.
`PhoneCallSoundKeeperTests` checks that an engine stopped while the sound opens listens again, and that later changes make no new engine.
On Android the recorder and player keep running when the route changes and the app only picks the device (`route`, `PhoneCallSound.kt`), so its sound needs no such step.
Speech leaves in pieces of 100 ms; past two seconds of pieces the home has not answered, new speech is dropped rather than heard late.

**Mute.**
While muted the phone sends one second of silence, so the voice answers what was said just before, and then nothing.
Nothing said while muted leaves the phone.

**What ends it.**
End, a lost connection, another app or a phone call taking the sound, and leaving the app each end the call and close the microphone.
Neither app holds a call in the background or behind the lock screen; while a call is on, the screen stays awake.
Showing another computer ends the call too.
A call that ended without End, or could not start, leaves one line under the message box with what to do: Call again, Try again or Open Settings.

**The look** is the window's own in the message box ("The look" above): Call stands where Send does while the box is empty, the box takes the accent's edge and grows by a row with End, who speaks, the time and Mute, and the words of the call stand in the last round's place.
While the message box is out of sight a small chip stands for the row.
A message said on a call wears a voice mark before its bubble.

`PhoneCallTests` (iOS) and `PhoneCallTest` (Android) also try every order of up to three computers a phone reaches, one that offers calls, one that answers it offers none and one from before calls, and check that a call is offered only while the one in reach offers calls.
`PhoneCallTests` (iOS, orders of up to three events from eight starting points) and `PhoneCallTest` (Android, up to four from seven) try every order of a call's nine events, and check that speech leaves only while the call is live and not muted, and that the microphone is shut after every end.

## The record and usage

The person's spoken words reach the record as the messages the first mate answers, marked spoken; the first mate's replies are its own replies.
The provider's transcript of the call stays in the window's memory for captions, and in the first mate's computer's memory for the call's turns, and goes with the call.
A call's tokens land in usage with the task id `live-voice-call`, and a test call's with `live-voice-check`, on the account the call used or as Google's model, so both count as other work (`docs/usage.md`).
Usage holds only what the provider reports: a call's minutes are not recorded, and a provider that reports no tokens, as Grok Voice does, leaves nothing in usage.

### The call-start trace

On an alpha build, for the first 20 seconds of each call, and of each session a quiet call opens again, the first mate's computer writes one JSON line per event to `logs/call-traces/call-<start>-<call>.jsonl` (`src/core/call/callTrace.ts`).
Each line has `ms` since the call or the reopened session started:

- `call`, `voice` (provider and model), `card` (the voice note's length, what was sent and whether `CARD_NOTE_CHARS` cut it) and `live`, when the window was told the call is live and starts opening its microphone;
- `piece` for each 0.1 s of the person's audio, with its place in the call's audio (`audioMs`) and loudness in dB against full scale (null for digital silence); the first piece starts as the microphone opens and the wake hum starts;
- `score`, the speech detector's highest chance of speech in the next piece it read, when a quiet call runs;
- `provider` for each provider event by type, with the audio times it names (`audioStartMs`, `audioEndMs`); audio, transcript and argument deltas are left out;
- `heard` and `said`, how many words one side's transcript held, timed by its first piece, never the words;
- `hearing` for each time the provider wrote out more of the person's turn while they spoke, with how many words it held so far, so the time from their first sound to the first word shown reads from the first `hearing` line;
- `session` when a quiet call reopens, saying why (`speech`, `work` or `move`) and where in the call's audio the new session starts;
- `end` with why the call ended.

These tell apart why a call's first words go missing: speech already loud in the first pieces was under way before the microphone opened; speech that stops and starts again within about a second, with the words heard split into two turns, is a turn the provider ended at a pause; loudness rising while the detector's score stays low is the microphone's own processing settling.
A trace never holds words or audio and is never sent anywhere; traces older than 7 days are deleted when a call starts and when the app starts, on every build, so a computer moved off alpha keeps none past its week.
A stable build writes no trace (`buildCallTraces`).

## Stand-ins

`VoiceStandIn` (`src/core/call/voiceStandIn.ts`) answers the realtime protocol and OpenAI's Live one for tests and journeys: it accepts the session, answers typed words by asking for work and speaking, and speaks each work result it is asked to reply to; a test makes it hear (`hears`), say words of its own, press a move on the cards (`press`), read the tools the session offered (`tools`) or send a real Live session's messages again (`replays`).
On the Live protocol it speaks only once audio reaches it, and answers that audio with silence, as OpenAI does.
`NovaVoiceStandIn` (`src/core/call/novaVoiceStandIn.ts`) answers Nova's stream in AWS's own wire format, so the shipped AWS client signs and reads it.
`GeminiVoiceStandIn` (`src/core/call/geminiVoiceStandIn.ts`) accepts a Gemini Live session and ends one opened without compression at Google's session length, which a test shortens; a test can also make it close each session with a code and reason of its own, at the setup or at the first message after it, as Google closes one on a model that refuses it (`closes`).
`INFINITARY_LIVE_VOICE_GROK_URL`, `INFINITARY_LIVE_VOICE_GEMINI_URL`, `INFINITARY_LIVE_VOICE_OPENAI_URL` and `INFINITARY_LIVE_VOICE_OPENROUTER_URL` (`src/core/standIns.ts`) point a development run or a journey at a stand-in, and `INFINITARY_BEDROCK_TEST_URL` points Nova's stream at one; the hermetic launcher points the first four at a closed port, so no call in a journey reaches a provider.
`INFINITARY_LIVE_VOICE_QUIET_MS` sets how long a call stays quiet before its session closes, which the launcher pins to an hour so no quiet close lands between a journey's steps; the stand-in says a note of an earlier request's result without asking for work.
The turns of the Grok sign-in a call journey seeds stay on this computer too (`INFINITARY_PROVIDER_ORIGIN`, `docs/e2e-contracts.md`).
A stand-in proves what the app sends and does, never what a real voice model says.

## The call replay

`scripts/live-voice-replay.ts` holds fifty-nine spoken requests in ten calls (`scripts/live-voice/calls.ts`), wishes such as "I really hope we can consolidate these" among them, with real voices through the app's own list, test call, sessions and call service, as a desktop window that runs the voice's moves and held presses; only the first mate's turn, the window's card stack and the home's side of the cards are stood in for.
Some are said in two parts, "Show me the next" and then, once the voice started work on it, "important card.", as when a provider ends a turn at a pause mid-sentence.
Its first mate takes a replacement as the app does, answering the whole request and not the message it replaced.
Nineteen are spoken card asks the voice presses: moving through the cards, scrolling, putting a card aside and bringing cards back, picks, words typed into a Something else row or the reply field, ordinary presses, and a held merge read back and then confirmed; another is the held merge called off, and two ask about a card that is not in front, which belong to work.
Each request is labelled with the route its answer must take: the voice's own `press`, `work`, or neither, an answer straight away; on GPT-Live, which calls no tool, every card ask belongs to work, and on Gemini, which names no turns, the held merge stays the click and its asks take neither.
The route a request took is the first tool the voice called for it, and the replay scores routes as a classification: precision, recall and F1 for each route, and accuracy over all.
It counts presses that reached another card than the one asked (`wrongCard`), named another button (`wrongButton`), made a held button ready without a read-back that names it or confirmed one before the person spoke again (`heldWithoutReadBack`), or confirmed one on words that were no yes (`heldWithoutYes`).
It also lists presses of another move or act than the one asked, requests asked twice, two-part requests that never reached work whole, two-part requests whose whole request did not replace the first part, first parts replaced by only part of the request, requests that replaced another request, results never spoken, long silences, and words that tell the person someone else does the work, a second self included, such as "Letting me note your consolidation hope" (`tests/live-voice-score.test.ts`).
It also lists each request the voice said it was on, such as "On it." or "Let me look.", without starting work or pressing, which leaves the person waiting for nothing; "on it" that says what something is on, as in "That's everything on it", is no such acknowledgement.
It lists each claim that something is done made before its result came, such as "I've opened the voice settings."; an "All set" that ends the talk claims nothing.
An answer to a request to hear earlier words again, such as "Wait, say that again?", repeats results and acknowledgements the call already had, so neither list counts it.
Both lists read a straight or a curly apostrophe alike, since GPT voices write "I’ve added the note".
A request spoken while the one before it still works gets that one's result while it is open, and the voice may say that result before or after its acknowledgement of the newer request, which a transcript may join with no space, as in "the card onGot it".
So the replay sorts the voice's words a sentence at a time (`scripts/live-voice/words.ts`, `tests/live-voice-words.test.ts`): a sentence goes to the newest request fully spoken when it began, or, beside an overlapped request, to whichever of the two shares more of its words, a word with another ending counting as the same, as "noted" does for "note".
A sentence that names neither goes to the newest request, as "Let me look." does, unless it claims something done: "I’ve opened it." goes with the next sentence of its answer, "The flaky sign-in card is on your screen now."
The voice's audio carries no words, so a request counts as answered, and its result as spoken, only once audio plays for words sorted to it: the audio after a result may be the next request's acknowledgement, as "Got it, I’ll check the open tasks." was in a run that never said the fix's result.
Words play with audio that came at most 0.1 s before them, and otherwise with the next audio to come, since a transcript runs ahead of its audio or behind it (`WITH_AUDIO_MS`); words whose audio never came, as when the voice is cut off, were never heard.
A long silence lasts until any audio plays, whichever request it answers, while the median answer time runs until the voice's own words for each request start playing.
A voice passes when every call held, accuracy is at least `PASS_ACCURACY` (0.9) and it has none of the four press faults; the run exits with a failure otherwise.
A voice is listed for calls only once it passes, and a listed voice must pass again when its adapter or the call instructions change.
Its voices include Gemini's, opened as a call opens them: the app's own key broker asks Google for a one-session token from the key in the environment, and the session opens on that token.
`--muted` mutes the caller between requests, as Mute does, and `--only 7` holds Call 7 alone.
Run it by hand when a voice, its adapter or the call instructions change: it spends money on the key in its environment, so nothing runs it in CI.
