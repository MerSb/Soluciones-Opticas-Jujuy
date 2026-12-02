// RF-22: the one place that decides which free-text spellings of a variant
// color/material are "the same" in the promotion wizard. It groups ONLY
// capitalization and spacing ("Negro", " negro ", "NEGRO" ⇒ "negro"); it
// never merges synonyms or accents and never writes to the database.

export const FACET_NONE = "__none__";
export const FACET_KEY_MAX = 120;

/** lowercase + trim + collapsed whitespace; null/""/blank ⇒ "__none__". */
export function facetKey(raw: string | null | undefined): string {
  const key = (raw ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  return key === "" ? FACET_NONE : key;
}
