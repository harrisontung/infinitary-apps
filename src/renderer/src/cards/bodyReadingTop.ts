import { coveredEdges, restingEdges } from "../design/cards/phoneCard";
import { readingScrollTop } from "./cardKeys";

/** Where a reading key takes a card's body from where it stands, or null for any other key. */
export function bodyReadingTop(body: HTMLElement, key: string, shift: boolean): number | null {
  // A page up brings a phone's bars back over what it shows; a page down never brings them over the words.
  const up = key === "PageUp" || (key === " " && shift);
  const { above, below } = up ? restingEdges(body) : coveredEdges(body);
  return readingScrollTop(key, shift, {
    top: body.scrollTop,
    height: body.clientHeight,
    covered: above + below,
    scrollHeight: body.scrollHeight,
  });
}
