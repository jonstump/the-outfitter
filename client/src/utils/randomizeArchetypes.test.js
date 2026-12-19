import { describe, expect, it } from "vitest";
import { CONS, FIRST_AID_KIT, QM, TOOLS, TRAITS, WEAPONS } from "../data/catalog.js";
import reducer, { loadoutActions } from "../store/loadoutSlice.js";
import { seededRng } from "../test/seededRng.js";
import { ARCHETYPES, TRAIT_AFFINITY, WILDCARD_ID } from "./archetypes.js";
import { TRAIT_MAX, capMax, capUsed, totalCost, upTotal } from "./calc.js";
import { generateLoadout, randomizeLoadout } from "./randomize.js";
import randomizeSource from "./randomize.js?raw";

// Governing: ADR-0010 (archetype-driven randomizer), SPEC-0008 — issue #211.
//
// Every test asserts a PROPERTY across a fixed seed set, never an exact build: an exact build
// would break on any re-tuning of the table, while these hold for any correct generator.

const SEEDS = Array.from({ length: 40 }, (_, k) => k + 1);
const byId = (id) => ARCHETYPES.find((a) => a.id === id);
const WILDCARD = byId(WILDCARD_ID);
const NAMED = ARCHETYPES.filter((a) => a.id !== WILDCARD_ID);
const TRAIT_UP = new Map(TRAITS.map((t) => [t[0], t[2]]));
const upOf = (ids) => ids.reduce((a, id) => a + TRAIT_UP.get(id), 0);
const held = (r) => r.equip.filter(Boolean);
const weaponIds = (r) => r.weapons.filter(Boolean).map((w) => WEAPONS[w.i][0]);
const toolIds = (r) => held(r).filter((e) => e.t === "T").map((e) => TOOLS[e.i][0]);
const consIds = (r) => held(r).filter((e) => e.t === "C").map((e) => CONS[e.i][0]);
const carried = (r) => new Set([...weaponIds(r), ...toolIds(r), ...consIds(r)]);
const live = (trait, r) => !TRAIT_AFFINITY[trait] || TRAIT_AFFINITY[trait].some((id) => carried(r).has(id));
// Blocked-cell sets giving every slotMax from 8 down to 1.
const blockedFor = (slots) => Array.from({ length: 8 - slots }, (_, k) => k);

// Traits with no affinity entry are unconditional — always satisfied — so a synthetic archetype
// built from them isolates the trait-count rules from the affinity rules.
const UNCONDITIONAL = TRAITS.map((t) => t[0]).filter((id) => !TRAIT_AFFINITY[id] && id !== QM);

function synthetic(overrides) {
  return {
    id: "synthetic",
    name: "Synthetic",
    weight: 50,
    primary: ["winfield-m1873"],
    secondary: ["nagant-m1895"],
    requiredTraits: [],
    flavorTraits: [],
    tools: [FIRST_AID_KIT, "knife"],
    consumables: ["vitality-shot"],
    ...overrides,
  };
}

function expectFromPools(arch, r) {
  for (const id of weaponIds(r)) expect([...arch.primary, ...arch.secondary]).toContain(id);
  for (const id of toolIds(r)) expect(arch.tools).toContain(id);
  for (const id of consIds(r)) expect(arch.consumables).toContain(id);
  for (const id of r.traits) expect([...arch.requiredTraits, ...arch.flavorTraits]).toContain(id);
}

describe("archetype-driven generator (#211)", () => {
  // SPEC-0008 REQ "Every Build Originates From an Archetype"
  it("draws every weapon, trait, tool and consumable from the selected archetype's pools", () => {
    const seen = new Set();
    for (const seed of SEEDS.concat(SEEDS.map((s) => s + 1000))) {
      const { archetypeId, loadout } = generateLoadout({ blocked: [], rng: seededRng(seed) });
      seen.add(archetypeId);
      expectFromPools(byId(archetypeId), loadout);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  // SPEC-0008 REQ "A Required Trait Is Satisfied by the Build That Carries It" — the acceptance
  // criterion: every archetype across a fixed seed set, and every slotMax that can hold it.
  it("satisfies every archetype's required-trait contract through the affinity map", () => {
    for (const arch of NAMED) {
      for (const slots of [8, 4, 2]) {
        for (const seed of SEEDS) {
          const { archetypeId, loadout } = generateLoadout({
            blocked: blockedFor(slots),
            archetypes: [arch],
            rng: seededRng(seed),
          });
          expect(archetypeId).toBe(arch.id);
          expectFromPools(arch, loadout);
          for (const trait of arch.requiredTraits) {
            expect(loadout.traits).toContain(trait);
            expect(live(trait, loadout), `${arch.id} seed ${seed}: ${trait} is dead`).toBe(true);
          }
        }
      }
    }
  });

  it("places a Pitcher consumable for the demolitionist even with only two free cells", () => {
    for (const seed of SEEDS) {
      const { archetypeId, loadout } = generateLoadout({
        blocked: blockedFor(2),
        archetypes: [byId("demolitionist")],
        rng: seededRng(seed),
      });
      expect(archetypeId).toBe("demolitionist");
      expect(consIds(loadout).some((id) => TRAIT_AFFINITY.pitcher.includes(id))).toBe(true);
    }
  });

  it("exchanges an archetype the grid cannot satisfy (Pitcher with one cell) for wildcard", () => {
    for (const seed of SEEDS) {
      const { archetypeId } = generateLoadout({
        blocked: blockedFor(1),
        archetypes: [byId("demolitionist")],
        rng: seededRng(seed),
      });
      expect(archetypeId).toBe(WILDCARD_ID);
    }
  });

  // SPEC-0008 REQ "Generated Builds Hold At Most Fifteen Traits"
  describe("trait cap", () => {
    const combos = [
      { budgetOn: false, upBudgetOn: false },
      { budgetOn: true, budget: 300, upBudgetOn: false },
      { budgetOn: false, upBudgetOn: true, upBudget: 40 },
      { budgetOn: true, budget: 300, upBudgetOn: true, upBudget: 40 },
    ];

    it("never returns more than TRAIT_MAX traits, for every budgetOn/upBudgetOn combination", () => {
      // Fourteen required traits leave one slot of headroom: the flavor draw must stop there.
      const crowded = synthetic({
        requiredTraits: UNCONDITIONAL.slice(0, TRAIT_MAX - 1),
        flavorTraits: UNCONDITIONAL.slice(TRAIT_MAX - 1, TRAIT_MAX + 9),
      });
      for (const combo of combos) {
        for (const seed of SEEDS) {
          const real = randomizeLoadout({ blocked: [], ...combo, rng: seededRng(seed) });
          expect(real.traits.length).toBeLessThanOrEqual(TRAIT_MAX);
          const tight = randomizeLoadout({
            blocked: [],
            ...combo,
            upBudgetOn: false,
            archetypes: [crowded],
            rng: seededRng(seed),
          });
          expect(tight.traits.length).toBeLessThanOrEqual(TRAIT_MAX);
        }
      }
    });

    it("exchanges an archetype with more than TRAIT_MAX required traits, never truncating it", () => {
      const overfull = synthetic({ requiredTraits: UNCONDITIONAL.slice(0, TRAIT_MAX + 1) });
      expect(overfull.requiredTraits.length).toBeGreaterThan(TRAIT_MAX);
      for (const table of [[overfull, WILDCARD], [overfull]]) {
        for (const seed of SEEDS) {
          const { archetypeId, loadout } = generateLoadout({ blocked: [], archetypes: table, rng: seededRng(seed) });
          expect(archetypeId).toBe(WILDCARD_ID);
          expect(loadout.traits.length).toBeLessThanOrEqual(TRAIT_MAX);
        }
      }
    });
  });

  // SPEC-0008 REQ "The Upgrade-Point Budget Sheds Flavor Before Required Traits"
  describe("upgrade-point budget", () => {
    it("keeps every required trait and sheds flavor when the budget fits only the required list", () => {
      for (const arch of NAMED.filter((a) => a.requiredTraits.length)) {
        const upBudget = upOf(arch.requiredTraits);
        for (const seed of SEEDS) {
          const { archetypeId, loadout } = generateLoadout({
            blocked: [],
            upBudgetOn: true,
            upBudget,
            archetypes: [arch],
            rng: seededRng(seed),
          });
          expect(archetypeId).toBe(arch.id);
          for (const t of arch.requiredTraits) expect(loadout.traits).toContain(t);
          // Only a zero-UP flavor trait can still fit beside the required list.
          for (const t of loadout.traits) {
            if (!arch.requiredTraits.includes(t)) expect(TRAIT_UP.get(t)).toBe(0);
          }
          expect(upTotal(loadout)).toBeLessThanOrEqual(upBudget);
        }
      }
    });

    it("exchanges an archetype whose required traits exceed upBudget for one that fits", () => {
      for (const seed of SEEDS) {
        const { archetypeId, loadout } = generateLoadout({
          blocked: [],
          upBudgetOn: true,
          upBudget: 3,
          rng: seededRng(seed),
        });
        const arch = byId(archetypeId);
        expect(upOf(arch.requiredTraits)).toBeLessThanOrEqual(3);
        for (const t of arch.requiredTraits) expect(loadout.traits).toContain(t);
        expect(upTotal(loadout)).toBeLessThanOrEqual(3);
      }
    });

    it("falls back to wildcard when no named archetype's required traits fit", () => {
      for (const seed of SEEDS) {
        const { archetypeId } = generateLoadout({
          blocked: [],
          upBudgetOn: true,
          upBudget: 1,
          archetypes: [byId("lever-action"), byId("fanning-pistolero"), WILDCARD],
          rng: seededRng(seed),
        });
        expect(archetypeId).toBe(WILDCARD_ID);
      }
    });

    it("is unconstrained by UP when upBudgetOn is false", () => {
      const { loadout } = generateLoadout({
        blocked: [],
        upBudgetOn: false,
        upBudget: 1,
        archetypes: [byId("lever-action")],
        rng: seededRng(5),
      });
      expect(loadout.traits).toContain("levering");
      expect(upTotal(loadout)).toBeGreaterThan(1);
    });
  });

  // SPEC-0008 REQ "Weapon Size Caps Are Honored"
  describe("weapon size cap", () => {
    it("never exceeds the carry cap and always returns two weapon slots", () => {
      for (const seed of SEEDS.concat(SEEDS.map((s) => s + 500))) {
        const r = randomizeLoadout({ blocked: [], rng: seededRng(seed) });
        expect(r.weapons).toHaveLength(2);
        expect(capUsed(r)).toBeLessThanOrEqual(capMax(r));
      }
    });

    it("returns a null secondary when the primary consumes the whole cap", () => {
      const sniper = synthetic({ primary: ["maynard-sniper-silencer"] });
      for (const seed of SEEDS) {
        const r = randomizeLoadout({ blocked: [], archetypes: [sniper], rng: seededRng(seed) });
        expect(WEAPONS[r.weapons[0].i][0]).toBe("maynard-sniper-silencer");
        expect(r.weapons[1]).toBeNull();
      }
    });

    it("uses a size budget of 6 when Quartermaster is required and drawn", () => {
      const qm = synthetic({ primary: ["maynard-sniper-silencer"], requiredTraits: [QM] });
      for (const seed of SEEDS) {
        const r = randomizeLoadout({ blocked: [], archetypes: [qm], rng: seededRng(seed) });
        expect(r.traits).toContain(QM);
        expect(r.weapons[1]).not.toBeNull();
        expect(capUsed(r)).toBe(6);
      }
    });
  });

  // SPEC-0008 REQ "The Dollar Budget Is Searched Within the Chosen Archetype"
  describe("dollar budget", () => {
    it("lands at or under a budget the selected archetype can reach", () => {
      for (const arch of NAMED) {
        const costs = SEEDS.map((s) => totalCost(randomizeLoadout({ blocked: [], archetypes: [arch], rng: seededRng(s) })));
        costs.sort((a, b) => a - b);
        const budget = costs[Math.floor(costs.length / 2)];
        for (const seed of SEEDS) {
          const r = randomizeLoadout({ blocked: [], budgetOn: true, budget, archetypes: [arch], rng: seededRng(seed + 99) });
          expect(totalCost(r), `${arch.id} seed ${seed}`).toBeLessThanOrEqual(budget);
        }
      }
    });

    it("returns the cheapest attempt from the same archetype, still coherent, when nothing fits", () => {
      // Disjoint primary pools: a build re-selected mid-search would show the other pool.
      const table = [byId("fanning-pistolero"), byId("lever-action")];
      for (const seed of SEEDS) {
        const free = generateLoadout({ blocked: [], archetypes: table, rng: seededRng(seed) });
        const { archetypeId, loadout } = generateLoadout({
          blocked: [],
          budgetOn: true,
          budget: 0,
          archetypes: table,
          rng: seededRng(seed),
        });
        // Same seed, same first draw: selection happens once, before the search.
        expect(archetypeId).toBe(free.archetypeId);
        const arch = byId(archetypeId);
        expectFromPools(arch, loadout);
        expect(totalCost(loadout)).toBeLessThanOrEqual(totalCost(free.loadout));
        for (const t of arch.requiredTraits) expect(live(t, loadout)).toBe(true);
      }
    });
  });

  // SPEC-0008 REQ "Equipment Fill Respects Grid Capacity and Existing Item Rules"
  describe("equipment fill", () => {
    it("respects slotMax 1..8, holds the First Aid Kit once, and caps each consumable at four", () => {
      const kit = TOOLS.findIndex((t) => t[0] === FIRST_AID_KIT);
      for (let slots = 1; slots <= 8; slots++) {
        for (const seed of SEEDS) {
          const r = randomizeLoadout({ blocked: blockedFor(slots), rng: seededRng(seed) });
          expect(r.equip).toHaveLength(8);
          expect(held(r).length).toBeLessThanOrEqual(slots);
          expect(held(r).filter((e) => e.t === "T" && e.i === kit)).toHaveLength(1);
          const tools = toolIds(r);
          expect(new Set(tools).size).toBe(tools.length);
          const counts = new Map();
          for (const id of consIds(r)) counts.set(id, (counts.get(id) || 0) + 1);
          for (const n of counts.values()) expect(n).toBeLessThanOrEqual(4);
        }
      }
    });

    it("returns a shorter build when the pools are smaller than the free cells", () => {
      const tiny = synthetic({ tools: [FIRST_AID_KIT], consumables: [] });
      const throwOnly = synthetic({ tools: [FIRST_AID_KIT], consumables: ["frag-bomb", "fire-bomb", "flash-bomb"] });
      for (const seed of SEEDS) {
        expect(held(randomizeLoadout({ blocked: [], archetypes: [tiny], rng: seededRng(seed) }))).toHaveLength(1);
        // One kit plus at most four Throwables (one cap category), never eight cells.
        expect(held(randomizeLoadout({ blocked: [], archetypes: [throwOnly], rng: seededRng(seed) })).length).toBeLessThanOrEqual(5);
      }
    });
  });

  // SPEC-0008 REQ "The Returned Payload Is Store-Acceptable"
  it("returns exactly { weapons, equip, traits }, which setLoadout accepts", () => {
    for (const seed of SEEDS) {
      const r = randomizeLoadout({ blocked: [1], budgetOn: true, budget: 400, rng: seededRng(seed) });
      expect(Object.keys(r).sort()).toEqual(["equip", "traits", "weapons"]);
      for (const t of r.traits) expect(typeof t).toBe("string");
      for (const w of r.weapons) {
        if (!w) continue;
        expect(w).not.toHaveProperty("a");
        expect(w.ammo).toHaveLength(2);
        expect(typeof w.d).toBe("boolean");
      }
      expect(() => reducer(undefined, loadoutActions.setLoadout(r))).not.toThrow();
    }
  });

  // SPEC-0008 REQ "Generated Builds Remain Varied"
  it("spreads 100 seeds over at least three archetypes, with no build returned by half of them", () => {
    const archetypes = new Set();
    const builds = new Map();
    for (let seed = 1; seed <= 100; seed++) {
      const { archetypeId, loadout } = generateLoadout({ blocked: [], rng: seededRng(seed * 7919) });
      archetypes.add(archetypeId);
      const key = JSON.stringify(loadout);
      builds.set(key, (builds.get(key) || 0) + 1);
    }
    expect(archetypes.size).toBeGreaterThanOrEqual(3);
    expect(Math.max(...builds.values())).toBeLessThanOrEqual(50);
  });

  // SPEC-0008 REQ "Randomness Is Injectable and Reproducible": the only Math.random left is the
  // `rng` option's default.
  it("calls Math.random nowhere except as the rng default", () => {
    const src = randomizeSource;
    const code = src.replace(/\/\/.*$/gm, "");
    expect(code.match(/Math\.random/g)).toHaveLength(1);
    expect(code).toMatch(/rng = Math\.random,/);
  });

  // ADR-0010: the old blind-retry and fill-guard constants are gone.
  it("carries no EQUIP_FILL_GUARD or BUDGET_RETRY_ATTEMPTS", () => {
    const src = randomizeSource;
    expect(src).not.toMatch(/EQUIP_FILL_GUARD|BUDGET_RETRY_ATTEMPTS/);
  });
});
