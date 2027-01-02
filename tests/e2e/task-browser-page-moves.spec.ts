import { expect, test } from "@playwright/test";
import type { PageMoveStep } from "../fixtures/page-moves/entry";
import { answersTo } from "../helpers/browserEntry";

/**
 * Where a page of the built-in engine moves (docs/task-browser.md, "Where a
 * page may go"). Intent, INF-25436: "the address policy judges every
 * top-level page before it shows", "for a click, a script's move and a
 * redirect, in the same window and a new one".
 */

const WAYS: PageMoveStep[] = [
  { name: "a link", script: `link(OTHER + "/account#part")` },
  { name: "a script's move", script: `location.href = OTHER + "/account"` },
  { name: "a sent form", script: `send(OTHER + "/account")` },
  { name: "its server's redirect", script: `link("/redirects")` },
  { name: "its worker's redirect", script: `link("/sent-on")` },
  { name: "a new window its server sends on", script: `link("/redirects", "_blank")` },
  { name: "a new window its worker sends on", script: `link("/sent-on", "_blank")` },
];
const HOPS: Record<string, string> = {
  "its server's redirect": "site/redirects",
  "its worker's redirect": "site/sent-on",
  "a new window its server sends on": "site/redirects",
  "a new window its worker sends on": "site/sent-on",
};
const before = (name: string) => (HOPS[name] ? [`${HOPS[name]} opened`] : []);
const last = (name: string) => `other site/account${name === "a link" ? "#part" : ""}`;
// A new window's first load goes past service workers to its end once its site has the
// request (docs/task-browser.md, "The new window's first document").
const answers = (name: string) =>
  name === "a new window its server sends on" ? "its server" : "its worker";

test("a page that moves to a site its task may not use in the kept profile opens there signed out", async () => {
  expect(await answersTo("page-moves", WAYS)).toEqual(
    Object.fromEntries(
      WAYS.map(({ name }) => [
        name,
        {
          ran: ["other site/account from its server, signed out"],
          pages: [...before(name), `${last(name)} refused`, `${last(name)} opened`],
        },
      ]),
    ),
  );
});

test("a page that moves to a site its task may use there opens signed in, from its service worker where one answers", async () => {
  const ways = WAYS.map((way) => ({ ...way, both: true }));
  expect(await answersTo("page-moves", ways)).toEqual(
    Object.fromEntries(
      WAYS.map(({ name }) => [
        name,
        {
          ran: [`other site/account from ${answers(name)}, signed in`],
          pages: [...before(name), `${last(name)} opened`],
        },
      ]),
    ),
  );
});
