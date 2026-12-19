import { CONS, FIRST_AID_KIT, QM, TOOLS, TRAITS, WEAPONS } from "../data/catalog.js";
import { ammoSlotsFor } from "../data/itemStats.js";
import { ARCHETYPES, TRAIT_AFFINITY, WILDCARD_ID } from "./archetypes.js";
import { TRAIT_MAX, consAllowed, hasFreeCell, slotMax, totalCost, weaponSize } from "./calc.js";

// ARCHETYPE-DRIVEN GENERATOR (issue #211).
//
// Governing: ADR-0010 (pick a build identity first, then fill from its pools), SPEC-0008 REQ
// "Every Build Originates From an Archetype".
//
// Pipeline, in draw order:
//   1. select one archetype, weighted, from those whose required traits fit TRAIT_MAX, the UP
//      budget and the grid (`eligible`) — `wildcard` always fits, so selection always lands;
//   2. draw traits: every required trait, then flavor traits, under TRAIT_MAX and the UP cap;
//   3. draw weapons from the archetype's primary/secondary pools under the size cap;
//   4. draw each weapon's ammo through `ammoSlotsFor`;
//   5. fill the eight-cell grid: First Aid Kit, then an item for every required trait the
//      weapons left unsatisfied, then tools/consumables from the archetype's pools;
//   6. when `budgetOn`, repeat 2–5 a bounded number of times WITHIN the same archetype.
//
// Every draw goes through the injected `rng`. Catalog rows are resolved by stable id through the
// maps below, never by array position (SPEC-0008 REQ "Archetypes Are Authored as Catalog Ids").

// Draws per budget search — all of them from the one archetype selected before the search.
const BUDGET_ATTEMPTS = 40;
// Flavor traits drawn after the required ones; TRAIT_MAX and the UP cap can only lower it.
const FLAVOR_TRAIT_COUNT = 3;

const indexById = (rows) => new Map(rows.map((r, i) => [r[0], i]));
const WEAPON_INDEX = indexById(WEAPONS);
const TOOL_INDEX = indexById(TOOLS);
const CONS_INDEX = indexById(CONS);
const TRAIT_UP = new Map(TRAITS.map((t) => [t[0], t[2]]));
const FIRST_AID_KIT_INDEX = TOOL_INDEX.get(FIRST_AID_KIT);

const pick = (list, rng) => list[Math.floor(rng() * list.length)];
const upOf = (traitIds) => traitIds.reduce((a, id) => a + (TRAIT_UP.get(id) || 0), 0);
const sizeOf = (weaponId) => weaponSize({ i: WEAPON_INDEX.get(weaponId), d: false });

// Catalog ids a build actually carries: its weapons and every occupied cell.
function carriedIds(weapons, equip) {
  const ids = new Set();
  for (const w of weapons) if (w) ids.add(WEAPONS[w.i][0]);
  for (const e of equip) if (e) ids.add(e.t === "T" ? TOOLS[e.i][0] : CONS[e.i][0]);
  return ids;
}

// Governing: SPEC-0008 REQ "A Required Trait Is Satisfied by the Build That Carries It". A trait
// with no TRAIT_AFFINITY entry is unconditional.
function traitLive(trait, carried) {
  const members = TRAIT_AFFINITY[trait];
  return !members || members.some((id) => carried.has(id));
}

// The size cap: 5, or 6 with Quartermaster (calc.js `capMax`, applied to a trait list).
const capFor = (traits) => 5 + (traits.includes(QM) ? 1 : 0);

/**
 * Whether an archetype can carry its whole required list under these options. Never truncates:
 * an archetype that fails is exchanged, not cut down.
 *
 * Governing: SPEC-0008 REQ "Generated Builds Hold At Most Fifteen Traits", REQ "The
 * Upgrade-Point Budget Sheds Flavor Before Required Traits" (both: exchanged, never truncated).
 */
function eligible(arch, { upBudgetOn, upBudget, freeCells }) {
  const required = arch.requiredTraits ?? [];
  if (required.length > TRAIT_MAX) return false;
  if (upBudgetOn && upOf(required) > upBudget) return false;
  // A required trait only equipment can satisfy needs a cell beside the First Aid Kit. Doctor's
  // affinity is the kit itself, which needs one cell of its own.
  const cap = capFor(required);
  let cellsNeeded = 0;
  for (const trait of required) {
    const members = TRAIT_AFFINITY[trait];
    if (!members) continue;
    const viaWeapon = [...(arch.primary ?? []), ...(arch.secondary ?? [])].some(
      (id) => members.includes(id) && WEAPON_INDEX.has(id) && sizeOf(id) <= cap
    );
    if (viaWeapon) continue;
    if (members.includes(FIRST_AID_KIT)) {
      if (freeCells < 1) return false;
      continue;
    }
    const viaEquip = [...(arch.tools ?? []), ...(arch.consumables ?? [])].some((id) => members.includes(id));
    if (!viaEquip) return false;
    cellsNeeded += 1;
  }
  return cellsNeeded === 0 || freeCells >= 1 + cellsNeeded;
}

// Weighted selection over the eligible archetypes. Weights are data (SPEC-0008 REQ "Generated
// Builds Remain Varied"); a table with no eligible member falls back to the catalog `wildcard`.
function selectArchetype(archetypes, opts, rng) {
  const pool = archetypes.filter((a) => eligible(a, opts));
  const total = pool.reduce((s, a) => s + Math.max(a.weight || 0, 0), 0);
  if (!pool.length || total <= 0) {
    return pool.find((a) => a.id === WILDCARD_ID) ?? ARCHETYPES.find((a) => a.id === WILDCARD_ID);
  }
  let r = rng() * total;
  for (const a of pool) {
    r -= Math.max(a.weight || 0, 0);
    if (r < 0) return a;
  }
  return pool[pool.length - 1];
}

// Governing: ADR-0012 (fifteen-trait cap), SPEC-0008 REQ "Generated Builds Hold At Most Fifteen
// Traits", REQ "The Upgrade-Point Budget Sheds Flavor Before Required Traits".
//
// Required first, all of them (eligibility already proved they fit TRAIT_MAX and the UP cap),
// then flavor. The flavor draw is bounded by the remaining headroom under TRAIT_MAX — the clamp
// carried over from the pre-archetype generator — and each flavor trait is kept only if it still
// fits the UP cap, so a tight cap sheds flavor and never a required trait.
function drawTraits(arch, { upBudgetOn, upBudget }, rng) {
  const upCap = upBudgetOn ? upBudget : Infinity;
  const traits = [...(arch.requiredTraits ?? [])];
  let upSpent = upOf(traits);
  const flavor = (arch.flavorTraits ?? []).filter((id) => !traits.includes(id) && TRAIT_UP.has(id));
  const nFlavor = Math.min(FLAVOR_TRAIT_COUNT, flavor.length, Math.max(TRAIT_MAX - traits.length, 0));
  for (let k = 0; k < nFlavor; k++) {
    const id = flavor.splice(Math.floor(rng() * flavor.length), 1)[0];
    const up = TRAIT_UP.get(id);
    if (upSpent + up <= upCap) {
      traits.push(id);
      upSpent += up;
    }
  }
  return traits;
}

// Governing: ADR-0014, SPEC-0010 REQ "A Weapon Holds Up to Two Independently Chosen Rounds",
// SPEC-0008 REQ "The Returned Payload Is Store-Acceptable".
//
// Rolls each of the weapon's OWN slots independently — up to two, per `ammoSlotsFor`, which
// already resolves split-reserve (both slots share one group, may repeat) vs. dual-family
// (#431's disjoint groups) vs. one-slot. A slot past the weapon's own count, or one whose group
// is empty, stays `null`; each filled slot is an independent 30% draw.
function mkAmmo(i, rng) {
  const slots = ammoSlotsFor(WEAPONS[i][0]);
  return [0, 1].map((slotIndex) => {
    const group = slotIndex < slots.count ? slots.groups[slotIndex] : null;
    if (!group || !group.length || rng() >= 0.3) return null;
    return group[Math.floor(rng() * group.length)].id;
  });
}

// Governing: SPEC-0008 REQ "Weapon Size Caps Are Honored", ADR-0023 / SPEC-0009 REQ "A Pair
// Costs Its Weapon's Size Plus One" (`weaponSize` is the shared capacity predicate; the
// generator draws single weapons only, `d: false`).
//
// The primary may consume the whole cap, in which case the secondary is `null`. A required trait
// that only a weapon in this archetype can satisfy steers the draw: the primary (or failing that
// the secondary) is drawn from the pool members that satisfy it.
function drawWeapons(arch, traits, rng) {
  const cap = capFor(traits);
  const fits = (limit) => (id) => WEAPON_INDEX.has(id) && sizeOf(id) <= limit;
  const equipPool = new Set([...(arch.tools ?? []), ...(arch.consumables ?? []), FIRST_AID_KIT]);
  // Required traits whose affinity no equipment pool member can meet: a weapon must.
  const weaponBound = (arch.id === WILDCARD_ID ? [] : arch.requiredTraits ?? []).filter((t) => {
    const members = TRAIT_AFFINITY[t];
    return members && !members.some((id) => equipPool.has(id));
  });
  const steer = (cands, carried) => {
    const open = weaponBound.find((t) => !traitLive(t, carried));
    if (!open) return cands;
    const hit = cands.filter((id) => TRAIT_AFFINITY[open].includes(id));
    return hit.length ? hit : cands;
  };

  const primaries = steer((arch.primary ?? []).filter(fits(cap)), new Set());
  if (!primaries.length) return null;
  const p = pick(primaries, rng);
  const rem = cap - sizeOf(p);
  const secondaries = steer((arch.secondary ?? []).filter(fits(rem)), new Set([p]));
  const s = secondaries.length ? pick(secondaries, rng) : null;

  const i1 = WEAPON_INDEX.get(p);
  const i2 = s === null ? null : WEAPON_INDEX.get(s);
  return [{ i: i1, ammo: mkAmmo(i1, rng), d: false }, i2 === null ? null : { i: i2, ammo: mkAmmo(i2, rng), d: false }];
}

// GRID CONTRACT (SPEC-0006 REQ "Randomized and Bulk-Set Loadouts Produce Well-Formed Grids",
// ADR-0009): `equip` is a FIXED EIGHT-CELL GRID. Items go only into unblocked cells, lowest free
// first; holes remain at blocked positions.
//
// Governing: issue #383. `hasFreeCell` (calc.js) is the reducer's own capacity predicate, called
// here rather than re-derived; the `findIndex` that follows locates WHICH cell is free.
function place(equip, blocked, entry) {
  if (!hasFreeCell({ equip, blocked })) return false;
  const free = equip.findIndex((e, k) => e === null && !blocked.includes(k));
  equip[free] = entry;
  return true;
}

// The options the fill may draw next: tools not yet held, and consumables the reducer's own
// per-category cap still admits. Governing: ADR-0015 (four per cap category), SPEC-0008 REQ
// "Equipment Fill Respects Grid Capacity and Existing Item Rules".
function toolOptions(ids, equip) {
  return ids
    .map((id) => TOOL_INDEX.get(id))
    .filter((i) => i !== undefined && !equip.some((e) => e && e.t === "T" && e.i === i));
}
function consOptions(ids, equip) {
  return ids.map((id) => CONS_INDEX.get(id)).filter((i) => i !== undefined && consAllowed({ equip }, i));
}

// Governing: SPEC-0008 REQ "Equipment Fill Respects Grid Capacity and Existing Item Rules",
// REQ "A Required Trait Is Satisfied by the Build That Carries It".
//
// Terminates without an iteration guard: every loop pass either places one item — and the grid
// has eight cells — or finds no admissible option and stops, returning a shorter build.
function fillEquip(arch, weapons, blocked, rng) {
  const equip = Array(8).fill(null);
  // Starter tool resolved by stable catalog id so a reorder of TOOLS can't remap it.
  if (!place(equip, blocked, { t: "T", i: FIRST_AID_KIT_INDEX })) return equip;

  // Required traits the weapons and kit left dead get an item from their affinity set now,
  // before free cells run out (Demolitionist's Pitcher is met only by consumables).
  if (arch.id !== WILDCARD_ID) {
    for (const trait of arch.requiredTraits ?? []) {
      if (traitLive(trait, carriedIds(weapons, equip))) continue;
      const members = TRAIT_AFFINITY[trait];
      const tools = toolOptions((arch.tools ?? []).filter((id) => members.includes(id)), equip);
      const cons = consOptions((arch.consumables ?? []).filter((id) => members.includes(id)), equip);
      const options = [...tools.map((i) => ({ t: "T", i })), ...cons.map((i) => ({ t: "C", i }))];
      if (!options.length || !place(equip, blocked, pick(options, rng))) break;
    }
  }

  const target = Math.min(5 + Math.floor(rng() * 4), slotMax({ blocked }));
  while (equip.filter(Boolean).length < target) {
    const tools = toolOptions(arch.tools ?? [], equip);
    const cons = consOptions(arch.consumables ?? [], equip);
    if (!tools.length && !cons.length) break;
    const useTool = cons.length === 0 || (tools.length > 0 && rng() < 0.5);
    const entry = useTool ? { t: "T", i: pick(tools, rng) } : { t: "C", i: pick(cons, rng) };
    if (!place(equip, blocked, entry)) break;
  }
  return equip;
}

// One complete build from one archetype, or `null` if this draw could not satisfy the
// archetype's required traits (the caller then exchanges the archetype — never returns it).
function buildFrom(arch, opts, rng) {
  const traits = drawTraits(arch, opts, rng);
  const weapons = drawWeapons(arch, traits, rng);
  if (!weapons) return null;
  const equip = fillEquip(arch, weapons, opts.blocked, rng);
  if (arch.id === WILDCARD_ID) return { weapons, equip, traits };

  // Governing: SPEC-0008 REQ "A Required Trait Is Satisfied by the Build That Carries It".
  // Checked against what was actually drawn, not against the table's authoring rule.
  const carried = carriedIds(weapons, equip);
  if (!(arch.requiredTraits ?? []).every((t) => traitLive(t, carried))) return null;
  // A flavor trait with an affinity the build does not meet would be dead weight; drop it. The
  // required list is never touched, and dropping can only lower the trait count and UP total.
  const required = new Set(arch.requiredTraits ?? []);
  return { weapons, equip, traits: traits.filter((t) => required.has(t) || traitLive(t, carried)) };
}

/**
 * Generate a build and report which archetype it came from. `randomizeLoadout` is the public
 * entry point; this exists so tests can attribute each build to its archetype without the
 * payload carrying an extra field.
 *
 * Returns `{ archetypeId, loadout }`.
 */
export function generateLoadout({
  blocked,
  budgetOn,
  budget,
  upBudgetOn,
  upBudget,
  // Governing: ADR-0010, SPEC-0008 REQ "Randomness Is Injectable and Reproducible"
  rng = Math.random,
  // Test seam: an alternative archetype table. `thunks.js` never passes it.
  archetypes = ARCHETYPES,
}) {
  const blockedCells = [...new Set(blocked || [])];
  const opts = { blocked: blockedCells, upBudgetOn, upBudget, freeCells: slotMax({ blocked: blockedCells }) };

  // Governing: SPEC-0008 REQ "Every Build Originates From an Archetype". Selected before any
  // other draw. If a draw cannot satisfy its required traits, the archetype is EXCHANGED for
  // another eligible one (ending at `wildcard`, which has no required traits and always builds),
  // never returned part-satisfied.
  let candidates = [...archetypes];
  let arch;
  let best;
  for (;;) {
    arch = selectArchetype(candidates, opts, rng);
    best = buildFrom(arch, opts, rng);
    if (best) break;
    candidates = candidates.filter((a) => a !== arch);
  }

  // Governing: SPEC-0008 REQ "The Dollar Budget Is Searched Within the Chosen Archetype".
  // Bounded, and every attempt re-draws from `arch` — the archetype is never re-selected. A miss
  // returns the cheapest attempt, which (like every attempt kept) satisfies `arch`'s contract.
  if (budgetOn && totalCost(best) > budget) {
    for (let k = 0; k < BUDGET_ATTEMPTS; k++) {
      const a = buildFrom(arch, opts, rng);
      if (!a) continue;
      if (totalCost(a) <= budget) {
        best = a;
        break;
      }
      if (totalCost(a) < totalCost(best)) best = a;
    }
  }
  return { archetypeId: arch.id, loadout: best };
}

// Returns { weapons, equip, traits } for a random loadout (SPEC-0008 REQ "The Returned Payload Is
// Store-Acceptable"): `name` and `blocked` are omitted, `equip` is a full eight-cell grid with
// blocked positions left as holes, and traits are stable catalog ids.
export function randomizeLoadout(options) {
  return generateLoadout(options).loadout;
}
