// Governing: ADR-0010 (archetype-driven randomizer), SPEC-0008 REQ "Archetypes Are Authored as
// Catalog Ids", SPEC-0008 REQ "A Required Trait Is Satisfied by the Build That Carries It",
// SPEC-0008 REQ "Every Build Originates From an Archetype" (wildcard).
import { describe, it, expect } from "vitest";
import { WEAPONS, TOOLS, CONS, TRAITS } from "../data/catalog.js";
import {
  ARCHETYPES,
  TRAIT_AFFINITY,
  WILDCARD_ID,
  validateArchetypes,
  uncoveredCatalogIds,
} from "./archetypes.js";

const ids = (rows) => rows.map((r) => r[0]);

// A minimal valid archetype to mutate in the synthetic cases below.
const base = {
  id: "synthetic",
  name: "Synthetic",
  weight: 1,
  primary: ["winfield-m1873"],
  secondary: ["caldwell-pax"],
  requiredTraits: [],
  flavorTraits: ["greyhound"],
  tools: ["first-aid-kit"],
  consumables: ["vitality-shot"],
};

describe("archetype table", () => {
  it("validates cleanly against the live catalog", () => {
    expect(validateArchetypes()).toEqual([]);
  });

  it("every pool id in every archetype resolves to exactly one live catalog entry", () => {
    const sources = {
      primary: WEAPONS, secondary: WEAPONS, requiredTraits: TRAITS, flavorTraits: TRAITS,
      tools: TOOLS, consumables: CONS,
    };
    let checked = 0;
    for (const a of ARCHETYPES) {
      for (const [pool, rows] of Object.entries(sources)) {
        for (const id of a[pool]) {
          expect(typeof id, `${a.id}.${pool}`).toBe("string");
          expect(rows.filter((r) => r[0] === id).length, `${a.id}.${pool}: ${id}`).toBe(1);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("every archetype has a positive numeric weight and a unique id", () => {
    for (const a of ARCHETYPES) {
      expect(typeof a.weight).toBe("number");
      expect(a.weight).toBeGreaterThan(0);
    }
    expect(new Set(ARCHETYPES.map((a) => a.id)).size).toBe(ARCHETYPES.length);
  });

  it("fails naming the archetype and id when a pool holds the retired choke-bomb", () => {
    const bad = { ...base, id: "retired-consumable", consumables: ["vitality-shot", "choke-bomb"] };
    const errors = validateArchetypes([bad]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ archetype: "retired-consumable", id: "choke-bomb" });
    expect(errors[0].message).toContain("retired-consumable");
    expect(errors[0].message).toContain("choke-bomb");
  });

  it("rejects an id that exists only in a different category's array", () => {
    // `first-aid-kit` is a tool; it must not resolve from a weapon pool.
    const errors = validateArchetypes([{ ...base, id: "wrong-pool", primary: ["first-aid-kit"] }]);
    expect(errors).toEqual([expect.objectContaining({ archetype: "wrong-pool", id: "first-aid-kit" })]);
  });
});

describe("required-trait satisfiability", () => {
  it("every archetype's required traits are satisfiable by its own pools", () => {
    for (const a of ARCHETYPES) {
      const reachable = new Set([...a.primary, ...a.secondary, ...a.tools, ...a.consumables]);
      for (const trait of a.requiredTraits) {
        const members = TRAIT_AFFINITY[trait];
        if (!members) continue;
        expect(members.some((id) => reachable.has(id)), `${a.id} requires ${trait}`).toBe(true);
      }
    }
  });

  it("fails naming the archetype and trait when a required trait cannot be satisfied", () => {
    // Fanning needs a single-action pistol; this archetype offers only a lever action.
    const bad = { ...base, id: "no-pistols", secondary: ["winfield-m1873"], requiredTraits: ["fanning"] };
    const errors = validateArchetypes([bad]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ archetype: "no-pistols", trait: "fanning" });
    expect(errors[0].message).toContain("no-pistols");
    expect(errors[0].message).toContain("fanning");
  });

  it("treats traits with no affinity entry as unconditional (Greyhound, Vigilant)", () => {
    expect(TRAIT_AFFINITY.greyhound).toBeUndefined();
    expect(TRAIT_AFFINITY.vigilant).toBeUndefined();
    const ok = { ...base, requiredTraits: ["greyhound", "vigilant"] };
    expect(validateArchetypes([ok])).toEqual([]);
  });

  it("every affinity key is a live trait and every member a live weapon, tool, or consumable", () => {
    const traitIds = new Set(ids(TRAITS));
    const equipIds = [...ids(WEAPONS), ...ids(TOOLS), ...ids(CONS)];
    for (const [trait, members] of Object.entries(TRAIT_AFFINITY)) {
      expect(traitIds.has(trait), trait).toBe(true);
      expect(members.length, trait).toBeGreaterThan(0);
      for (const id of members) {
        expect(equipIds.filter((x) => x === id).length, `${trait}: ${id}`).toBe(1);
      }
    }
  });

  it("names a stale affinity member when one is passed in", () => {
    const errors = validateArchetypes([], { pitcher: ["choke-bomb"] });
    expect(errors).toEqual([expect.objectContaining({ trait: "pitcher", id: "choke-bomb" })]);
  });
});

describe("wildcard archetype", () => {
  const wildcard = ARCHETYPES.find((a) => a.id === WILDCARD_ID);

  it("exists, carries a weight, and has no required traits", () => {
    expect(wildcard).toBeDefined();
    expect(wildcard.weight).toBeGreaterThan(0);
    expect(wildcard.requiredTraits).toEqual([]);
  });

  it("draws from the full catalog", () => {
    expect(wildcard.primary).toEqual(ids(WEAPONS));
    expect(wildcard.secondary).toEqual(ids(WEAPONS));
    expect(wildcard.flavorTraits).toEqual(ids(TRAITS));
    expect(wildcard.tools).toEqual(ids(TOOLS));
    expect(wildcard.consumables).toEqual(ids(CONS));
  });
});

describe("coverage report (informational)", () => {
  it("lists catalog ids in no non-wildcard pool without failing", () => {
    const report = uncoveredCatalogIds();
    // Informational only: these stay reachable through `wildcard`.
    console.info(
      "[archetypes] catalog ids in no non-wildcard pool:\n" +
        Object.entries(report)
          .map(([k, v]) => `  ${k} (${v.length}): ${v.join(", ") || "—"}`)
          .join("\n"),
    );
    expect(Object.keys(report).sort()).toEqual(["consumables", "tools", "traits", "weapons"]);
  });
});
