/** What a request card's button for the person's own Chrome does: uses the site there, starts a closed Chrome, or both. */
export const OWN_CHROME_ACTS = ["use", "open", "open-and-use"] as const;
export type OwnChromeAct = (typeof OWN_CHROME_ACTS)[number];
