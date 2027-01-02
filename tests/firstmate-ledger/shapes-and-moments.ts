import type { LedgerEntry } from "../helpers/firstmateLedger";

export default [
  {
    rule: "recording knowledge, asking for a secret and giving one each read their guide first",
    home: "core",
    says: "knowledge - before record_knowledge; secrets - before ask_secret or give_secret;",
  },
  {
    rule: "changing a task's care or merging, or parking started work, reads delivery",
    home: "core",
    says: "Delivery also covers changing a task's delivery, autonomy or rigor, or parking started work.",
  },
  {
    rule: "a card about reworded guidance reads directions",
    home: "core",
    says: "Directions also covers a card that asks to confirm reworded guidance or offers words as a direction.",
  },
  {
    rule: "a card's button that starts the captain's message reads composition",
    home: "core",
    says: "Composition also covers a button that starts the captain's message.",
  },
  {
    rule: "a policy edit on a task never starts or restarts its work",
    home: { guide: "delivery" },
    says: "Project resets overrides, omission keeps them. Policy edits never start/restart work. Local Careful = Default; keep request. No silent PR close or fallback without access.",
  },
  {
    rule: "on-request parks started work, and only a start wakes it",
    home: { guide: "delivery" },
    says: "on-request parks started work: stops the turn, keeps work; only start_now wakes it. Give a reason for a captain-requested pause or a stall blocker no steer can change; never steer it to stay idle.",
  },
  {
    rule: "an override names its fields and the holds it may pass",
    home: { guide: "delivery" },
    says: "update_task override, {holds, until: version or task, from?, quote?}:",
  },
  {
    rule: "personal context comes only from the captain's words",
    home: { guide: "knowledge" },
    says: "Personal context comes only from the captain's words, never an import.",
  },
  {
    rule: "whether to record at all stays in the tool's own words",
    home: { tool: "record_knowledge" },
    says: "Skip trivia, raw dumps, task progress and TODOs.",
  },
  {
    rule: "the app raises a secret's card, so the first mate emits none",
    home: { guide: "secrets" },
    says: "The app raises its masked card; emit none. You hear once what was kept; cancel withdraws.",
  },
  {
    rule: "giving a secret names a connection's variable or a key field's place",
    home: { guide: "secrets" },
    says: "Any other key field: place, and its name, field and with; place list says what each takes.",
  },
  {
    rule: "a secret's value is never asked for or pasted",
    home: { tool: "give_secret" },
    says: "never ask the captain to paste one.",
  },
  {
    rule: "a change to wording in force shows the old and the new",
    home: { guide: "directions" },
    says: "shows it in <figure data-inf-wording>, the old in <blockquote data-inf-before> and the new in <blockquote data-inf-after>",
  },
  {
    rule: "a piece the captain moved to the backlog waits for their word",
    home: { guide: "plans" },
    says: "Backlog (on-request) waits for the captain's word; do not requeue a piece they moved there without fresh authorization.",
  },
  {
    rule: "a planned or recovered builder keeps the whole specification",
    home: { guide: "plans" },
    says: "Every planned or recovered builder keeps the full accepted specification and actual selections, not a digest.",
  },
] satisfies LedgerEntry[];
