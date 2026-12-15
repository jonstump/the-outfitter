import { describe, expect, it } from "vitest";
import { HUNTERS, HUNTERS_BY_NAME, hunterFor, hunterNameFor } from "./hunters.js";

// Governing: SPEC-0004 (hunter roster dataset), SPEC-0003 REQ "Hunter Dataset Consumption
// Contract" (description rendering)
//
// Ports itemStats.test.js's "never leaves a space before punctuation from an inline link" to the
// hunter roster (issue #354). The hunter scraper's caption extraction (scripts/scrape-hunters.mjs
// extractCaption -> stripTags) had no tidyProse-equivalent cleanup pass, unlike the item scrape's
// parseDescription — so 26 of 242 hunter descriptions carried a stray space before punctuation or
// a possessive apostrophe, on screen in DescriptionBlock (LoadoutListsPanel.jsx) whenever a saved
// list's illustrating hunter has no stored description of its own.

describe("the generated hunter dataset", () => {
  it("never leaves a space before punctuation or a possessive apostrophe from an inline link", () => {
    const spaceBeforePunctuation = HUNTERS.filter((h) => /\s+[,.;:!?](\s|$)/.test(h.description ?? ""));
    const spaceBeforePossessive = HUNTERS.filter((h) => /\s['’]s\b/.test(h.description ?? ""));
    expect(spaceBeforePunctuation.map((h) => h.id)).toEqual([]);
    expect(spaceBeforePossessive.map((h) => h.id)).toEqual([]);
  });
});

// Governing: SPEC-0004 (hunter roster dataset), SPEC-0003 (hunter picker), issue #387
//
// `HUNTERS` is scrape-id order (scripts/scrape-hunters.mjs sorts `allEntries` by `id`), and
// that equals name order for every hunter EXCEPT `the-statesman`: its id does not start
// with "the-" the way its name starts with "The ", so it sits 171 tiles from its variant
// `desolations-delegate` ("The Statesman: Desolation's Delegate") when the picker consumed
// `HUNTERS` directly. `the-statesman`'s id is deliberately left untouched — re-keying it
// would break stored `hunterId` references and contradicts the id/name divergence
// SPEC-0004 sanctions (docs/openspec/specs/hunter-roster-dataset/spec.md, "A renamed
// hunter keeps its id") — so this pins `HUNTERS_BY_NAME`, the consumption-seam fix, instead.
describe("HUNTERS_BY_NAME", () => {
  it("orders every one of the 254 entries alphabetically by name", () => {
    expect(HUNTERS_BY_NAME).toHaveLength(HUNTERS.length);
    const names = HUNTERS_BY_NAME.map((h) => h.name);
    const expected = [...names].sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(expected);
  });

  // This pinned the two ADJACENT until 2026-12-15, when the wiki's roster gallery relabelled the
  // variant from "The Statesman: Desolation's Delegate" to plain "Desolation's Delegate" (page
  // revision unchanged at 16275; the gallery label is the scrape's authoritative display name).
  // Adjacency was only ever a consequence of the shared name prefix, so it no longer holds and is
  // not wanted: the picker now files the variant under D, exactly as the wiki does. What #387 fixed
  // — the picker ordering by NAME rather than by id — is still pinned by the test above; what is
  // pinned here is that each sits at its own name's position.
  it("files the-statesman and desolations-delegate by their own names", () => {
    const names = HUNTERS_BY_NAME.map((h) => h.name);
    const ids = HUNTERS_BY_NAME.map((h) => h.id);
    expect(ids.indexOf("the-statesman")).toBe(names.indexOf("The Statesman"));
    expect(ids.indexOf("desolations-delegate")).toBe(names.indexOf("Desolation's Delegate"));
  });

  it("carries the same set of entries as HUNTERS — reordered, not filtered or re-keyed", () => {
    expect(new Set(HUNTERS_BY_NAME.map((h) => h.id))).toEqual(new Set(HUNTERS.map((h) => h.id)));
  });

  // Sanity check per issue #387: ids are untouched by this fix, so every stored hunterId
  // still resolves the same entry whether looked up via HUNTERS or the name-ordered view.
  it("leaves hunterId lookups (hunterFor / hunterNameFor) unaffected — ids are untouched", () => {
    expect(hunterFor("the-statesman")?.name).toBe("The Statesman");
    // The id survived the wiki's 2026-12-15 relabel untouched — SPEC-0004 "A renamed hunter keeps
    // its id" — so a stored hunterId still resolves; only the displayed name moved.
    expect(hunterFor("desolations-delegate")?.name).toBe("Desolation's Delegate");
    expect(hunterNameFor("the-statesman")).toBe("The Statesman");
    expect(hunterNameFor("desolations-delegate")).toBe("Desolation's Delegate");
  });
});

// Governing: SPEC-0004 (hunter roster dataset), SPEC-0003 REQ "The Hunter Picker Is
// Filterable and Bounded", issue #388, issue #127
//
// `deriveObtainable` (scripts/scrape-hunters.mjs) can currently only emit `true` or `null`
// — `false` requires `acquisition === "mythic"`, and no stored `source` in the live scrape
// matches `/\bmythic\b/i`. Two audit passes (docs/audits/adversarial-data-qa-2026-08-14.md,
// finding S4-F4) re-derived the domain over all 242 entries and found it exactly
// {true: 240, null: 2, false: 0}; the 2026-12-15 refresh made it {true: 251, null: 3, false: 0}
// (Midnight's Shadow's page has no Source row). Whether it SHOULD be able to produce `false` is #127's
// open question, not settled here — this test only pins what the generated dataset
// actually contains today, so it fails loudly the moment a re-scrape (or a #127 fix)
// changes that, which is precisely the event #127 is deciding about.
describe("HUNTERS obtainable domain", () => {
  it("is exactly {true, null} — deriveObtainable cannot currently produce false", () => {
    const distinct = new Set(HUNTERS.map((h) => h.obtainable));
    expect(distinct).toEqual(new Set([true, null]));
  });
});
