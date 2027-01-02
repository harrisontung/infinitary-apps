# Serve spelled shapes open and read more rules at their moment

A batch of 59 changes brought the first mate's fixed-context reading to 29,380 tokens, 76 past its 29,304 budget. No crewmate reading exceeded its budget. This revision brings the reading to 27,728, 95% of the budget. The trim stops there, short of the 90% a trim aims for: what is left is text most turns need, or a sentence or field name a test holds.

Since the last trim merged, four days earlier, the reading grew by 693 tokens; in the ten days before it, by 752. The 1,576 tokens of restored room hold about two weeks at that pace.

Of the 1,652 tokens cut, 1,111 are schema shapes. A nested shape that a field's own words or a guide already spell is served open, and the whole shape stays with the tool for the argument check and for the command's template and help. A call is taken and refused as before, and a session on commands is shown the same shapes as before. The other 541 are words that leave the prompt and the tools' text for guides read at their moment. A session on commands is served a command list in place of the schemas, so its own saving is 559 tokens a request, from 14,534 to 13,975.

The first mate gains two guides, `knowledge` and `secrets`. Four existing guides take more of its rules, and three new sentences in the guide list name their moments.

One tool answer gains words. When `start_plan` files a plan and older work on it stays open, its answer now says to drop what the plan replaces with “a reason and replaced_by naming a part that does its work”; before, it named only the drop. In live runs of that moment the first mate recorded the replacement in 17 of 20 before the trim, 9 of 20 after it, and 20 of 20 with these words. A tool answer is not fixed text, so the budget reading stays at 27,728.

## Marked served text

- **Moved** to the delivery guide, word for word, from `update_task`'s description: “Project resets overrides, omission keeps them. Policy edits never start/restart work. Local Careful = Default; keep request. No silent PR close or fallback without access.”
- **Moved** to the delivery guide, word for word, from `update_task`'s `start_policy`: “on-request parks started work: stops the turn, keeps work; only start_now wakes it. Give a reason for a captain-requested pause or a stall blocker no steer can change; never steer it to stay idle.” The field keeps “on-request parks started work (delivery guide).”
- **Moved** to the directions guide, word for word, from the card rules: “A card asking to confirm a change to wording in force …” through “… the captain's click there confirms those exact words.”
- **Moved** to the composition guide, word for word, from the card rules: “A <button data-inf-draft="words"> starts the captain's message with its words on their press.”
- **Moved** to the plans guide, word for word, from HANDOFF: “Backlog (on-request) waits for the captain's word; do not requeue a piece they moved there without fresh authorization.” and “Every planned or recovered builder keeps the full accepted specification and actual selections, not a digest.”
- **Moved** to the knowledge guide, word for word, from `record_knowledge`'s description: where project facts and standing directions go, where personal context comes from, what crewmates write, and what publish, revise, assess and relate take. The description keeps what may be recorded and what never is, and says “Read the knowledge guide first.” A crewmate's description is unchanged.
- **Moved** to the secrets guide, word for word, from `ask_secret`'s and `give_secret`'s descriptions: what each takes, that the app raises the one card, and how each ends. The descriptions keep what each is for, that no value is asked for or pasted, and the rule on secrets kept in another tool, and say “Read the secrets guide first.”
- **Kept**, served open with the whole shape in the command's template and help: `emit_card`'s `asks_again`, `puts_off` and `validation_request` and each action's `effect` and `until`; `steer_crewmate`'s `response_context`; `create_task`'s `constraints`; `update_task`'s `override` and `start_plan`; `let_wait`'s `rows`; `record_knowledge`'s `relationship` and `sources`; and `ask_secret`'s `secrets`. Where the words beside a shape did not name its fields, they now do. The delivery guide names an override's fields and every hold it may name.
- **Dropped:** no instruction, field name or allowed value.
