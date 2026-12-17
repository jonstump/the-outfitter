// Archetype table, trait-affinity map, and the validation that keeps both honest against the
// catalog. Pure data plus one checker: nothing here draws, and nothing imports this module yet —
// the generator rewrite (SPEC-0008's next story) is its first consumer.
//
// Governing: ADR-0010 (archetype-driven randomizer — pick a build identity first, then fill from
// its pools), SPEC-0008 REQ "Archetypes Are Authored as Catalog Ids", SPEC-0008 REQ "A Required
// Trait Is Satisfied by the Build That Carries It", SPEC-0008 REQ "Every Build Originates From an
// Archetype" (the `wildcard` member).
//
// HOW TO READ THIS FILE (for a Hunt player, not a JS reader): every list below is a list of catalog
// ids from `client/src/data/catalog.js`. Ids, never array positions — the catalog's header explains
// why: a reordered catalog must not silently remap a pool. A typo or a retired id fails
// `archetypes.test.js` with the archetype and the id named.
//
// The affinity entries are game knowledge. Each is grounded in the scraped wiki text in
// `client/src/data/itemStats.json` (trait descriptions, weapon descriptions) and the catalog's own
// group/type columns, and each carries a one-line note naming that basis. A wrong entry is a data
// correction here, not a redesign.

import { WEAPONS, TOOLS, CONS, TRAITS, FIRST_AID_KIT } from "../data/catalog.js";

// ---------------------------------------------------------------------------------------------
// TRAIT_AFFINITY — trait id → the catalog ids (weapons, tools, or consumables) that make it live.
//
// A trait with NO entry is unconditional and always satisfied (e.g. Greyhound, Vigilant).
// A trait WITH an entry is satisfied by a build only if the build carries at least one listed id.
// ---------------------------------------------------------------------------------------------

// Basis: Fanning's wiki text — "one-handed or two-handed single-action pistols". Membership: every
// `Pistols`-group weapon whose wiki description calls it "single-action".
const SINGLE_ACTION_PISTOLS = [
  "nagant-m1895", "nagant-m1895-deadeye", "nagant-m1895-precision", "nagant-m1895-silencer",
  "caldwell-conversion-pistol", "conversion-chain-pistol",
  "caldwell-conversion-uppercut", "uppercut-deadeye", "uppercut-precision",
  "scottfield-model-3", "scottfield-brawler", "scottfield-precision", "scottfield-spitfire",
  "scottfield-swift",
  "caldwell-pax", "pax-claw", "pax-trueshot",
  "lemat-mark-ii", "haymaker",
];

// Basis: Levering's wiki text — "lever-action weapons". Membership: every weapon whose wiki
// description says "lever-action". The 1865 Carbine family is deliberately absent: its own wiki
// description says it "lacks Levering".
const LEVER_ACTIONS = [
  "winfield-m1873",
  "frontier-73c", "frontier-73c-marksman", "frontier-73c-silencer",
  "vandal-73c", "vandal-73c-bullseye", "vandal-73c-striker",
  "infantry-73l", "infantry-73l-bayonet", "infantry-73l-sniper",
  "ranger-73-aperture", "ranger-73-swift", "ranger-73-talon",
  "winfield-1876-centennial", "centennial-pointman", "centennial-shorty",
  "centennial-shorty-silencer", "centennial-sniper", "centennial-trauma",
  "wildland",
  "mako-1895", "mako-1895-aperture", "mako-1895-claw",
  "terminus", "terminus-shorty",
];

// Basis: Iron Eye's wiki text — "bolt-action, lever-action, and pump-action Weapons". Membership:
// the lever actions above, plus every weapon whose wiki description says "bolt-action" or
// "pump-action". Excluded: the Mosin-Nagant Avtomat (described as bolt-action but "modified with an
// automatic action") and the Burgess family ("slide-action") — both left for owner review.
const BOLT_AND_PUMP_ACTIONS = [
  "vetterli-71-karabiner", "vetterli-71-bayonet", "vetterli-71-cyclone", "vetterli-71-deadeye",
  "vetterli-71-marksman", "vetterli-71-silencer",
  "berthier-1892", "berthier-1892-deadeye", "berthier-1892-marksman", "berthier-1892-riposte",
  "krag-m1894", "krag-bayonet", "krag-silencer", "krag-sniper",
  "mosin-nagant-m1891", "mosin-nagant-bayonet", "mosin-nagant-sniper",
  "mosin-obrez", "mosin-obrez-extended", "mosin-obrez-mace", "mosin-obrez-match",
  "mosin-obrez-sharpeye",
  "lebel-1886", "lebel-1886-aperture", "lebel-1886-marksman", "lebel-1886-talon",
  "specter-1882", "specter-1882-bayonet", "specter-1882-shorty",
  "slate", "slate-riposte",
  "marathon", "marathon-swift",
];

// Basis: every weapon whose wiki description mentions a scope ("Modified with a ... scope",
// "A scoped rifle"). Used by Scopesmith ("any weapon with a scope") and, with the Aperture
// variants added, by Steady Aim ("a scope or Aperture sights").
const SCOPED_WEAPONS = [
  "maynard-sniper", "maynard-sniper-silencer",
  "berthier-1892-deadeye", "berthier-1892-marksman",
  "centennial-pointman", "centennial-sniper",
  "frontier-73c-marksman", "infantry-73l-sniper", "vandal-73c-bullseye",
  "krag-sniper", "lebel-1886-marksman",
  "lemat-carbine-marksman", "officer-carbine-deadeye",
  "martini-henry-deadeye", "martini-henry-marksman",
  "mosin-obrez-sharpeye", "mosin-nagant-sniper",
  "sparks-sniper",
  "springfield-1866-bullseye", "springfield-1866-marksman",
  "vetterli-71-deadeye", "vetterli-71-marksman",
  "crossbow-deadeye",
  "dolch-96-bullseye", "nagant-m1895-deadeye", "uppercut-deadeye",
];

// Basis: the catalog name says "Aperture" (Steady Aim names Aperture sights explicitly).
const APERTURE_WEAPONS = [
  "1865-carbine-aperture", "lebel-1886-aperture", "mako-1895-aperture", "ranger-73-aperture",
];

// Basis: Bolt Thrower's wiki text — "Crossbows, Bomb Launchers, and Bomb Lances". Membership: the
// four crossbows (Crossbow, its Deadeye, Hand Crossbow, Chu Ko Nu "Repeating Crossbow"), the Bomb
// Launcher, and the Bomb Lance. The Hunting Bow is NOT a crossbow and is not named by the trait;
// its trait is Hundred Hands.
const BOLT_THROWER_WEAPONS = [
  "crossbow", "crossbow-deadeye", "hand-crossbow", "chu-ko-nu", "bomb-launcher", "bomb-lance",
];

// Basis: Fast Fingers' wiki text — "single-shot rifles, and their non-pistol variants".
// Membership: every `Rifles`-group weapon whose wiki description says "single-shot" or "Fires
// single shots". The Sparks Pistol family is excluded by the trait's own "non-pistol" wording.
const SINGLE_SHOT_RIFLES = [
  "sparks-lrr", "sparks-silencer", "sparks-sniper",
  "martini-henry-ic1", "martini-henry-deadeye", "martini-henry-ironside",
  "martini-henry-marksman", "martini-henry-riposte",
  "springfield-1866", "springfield-1866-bayonet", "springfield-1866-bullseye",
  "springfield-1866-marksman", "springfield-1866-shorty", "springfield-1866-striker",
  "1890-cavalry",
];

// Basis: Pitcher's wiki text — "all items using the aim helper", i.e. thrown items. Membership:
// consumables whose catalog cap category is `Throwable`, minus the three Beetles (their wiki text
// describes a deployed scout, not a throw — left for owner review).
const THROWABLES = [
  "dynamite-stick", "waxed-dynamite-stick", "dynamite-bundle", "big-dynamite-bundle",
  "frag-bomb", "sticky-bomb", "hellfire-bomb",
  "fire-bomb", "liquid-fire-bomb",
  "hive-bomb", "poison-bomb",
  "chaos-bomb", "flash-bomb", "concertina-bomb",
];

export const TRAIT_AFFINITY = Object.freeze({
  fanning: SINGLE_ACTION_PISTOLS,
  levering: LEVER_ACTIONS,
  "iron-eye": [...LEVER_ACTIONS, ...BOLT_AND_PUMP_ACTIONS],
  scopesmith: SCOPED_WEAPONS,
  "steady-aim": [...SCOPED_WEAPONS, ...APERTURE_WEAPONS],
  "bolt-thrower": BOLT_THROWER_WEAPONS,
  "fast-fingers": SINGLE_SHOT_RIFLES,
  // Basis: "Increases the damage of a Hunting Bow".
  "hundred-hands": ["hunting-bow"],
  // Basis: "Allows a Katana to be sheathed".
  martialist: ["katana"],
  // Basis: "melee effectiveness of Throwing Knives and Throwing Axes".
  assailant: ["throwing-knives", "throwing-axes"],
  pitcher: THROWABLES,
  // Basis: "Health restored by First Aid Kit". Always satisfiable — the kit is every build's
  // starter tool — but the dependency is real, so it is recorded.
  doctor: [FIRST_AID_KIT],
  // Basis: "Restock all types of Decoys". Membership: the catalog's `Decoys` tool group.
  "decoy-supply": ["decoys", "blank-fire-decoys", "decoy-fuses"],
});

// ---------------------------------------------------------------------------------------------
// ARCHETYPES — the weighted table. Each record:
//   id, name        — stable key and display label
//   weight          — relative selection weight (plain data; the weights below sum to 100, so
//                     each reads as a percentage, but nothing depends on that)
//   primary         — weapon ids for the primary slot
//   secondary       — weapon ids for the secondary slot
//   requiredTraits  — trait ids the archetype exists for; each must be satisfiable from its pools
//   flavorTraits    — trait ids drawn after the required ones, shed first under a tight UP cap
//   tools           — tool ids (the First Aid Kit is listed so every starter is attributable)
//   consumables     — consumable ids
//
// Authoring rule, not enforced: a flavor trait with an affinity entry should be satisfied by the
// whole primary pool (e.g. Iron Eye in `lever-action`), so drawing it never yields a dead trait.
// ---------------------------------------------------------------------------------------------

// Every one-slot (size 1) `Pistols`-group weapon — a sidearm that fits beside any primary.
const SIDEARMS = [
  "nagant-m1895", "nagant-m1895-silencer",
  "caldwell-conversion-pistol", "conversion-chain-pistol",
  "scottfield-model-3", "scottfield-brawler", "scottfield-spitfire", "scottfield-swift",
  "caldwell-pax", "pax-claw", "pax-trueshot",
  "lemat-mark-ii",
  "bornheim-no-3", "bornheim-no-3-extended", "bornheim-no-3-silencer",
  "new-army", "new-army-swift",
  "officer", "officer-brawler",
  "sparks-pistol", "sparks-pistol-silencer",
  "lancaster", "lancaster-cleaver",
];

// Single-action sidearms that fit in one slot — the subset of SINGLE_ACTION_PISTOLS with size 1.
const SINGLE_ACTION_SIDEARMS = [
  "nagant-m1895", "nagant-m1895-silencer",
  "caldwell-conversion-pistol", "conversion-chain-pistol",
  "scottfield-model-3", "scottfield-brawler", "scottfield-spitfire", "scottfield-swift",
  "caldwell-pax", "pax-claw", "pax-trueshot",
  "lemat-mark-ii",
];

const SILENCED_SIDEARMS = ["nagant-m1895-silencer", "bornheim-no-3-silencer", "sparks-pistol-silencer"];

// A general-purpose long-gun spread for archetypes whose identity is in the equipment, not the gun.
const GENERALIST_LONG_GUNS = [
  "winfield-m1873", "vetterli-71-karabiner", "springfield-1866", "mosin-nagant-m1891",
  "1865-carbine", "specter-1882", "romero-77", "caldwell-rival-78", "marathon",
];

const SHOTGUNS = [
  "romero-77", "romero-77-alamo", "romero-77-hatchet", "romero-77-shorty", "romero-77-talon",
  "caldwell-rival-78", "rival-78-mace", "rival-78-shorty", "rival-78-trauma",
  "specter-1882", "specter-1882-bayonet", "specter-1882-shorty",
  "slate", "slate-riposte",
  "crown-king-auto-5", "auto-4-shorty",
  "terminus", "terminus-shorty",
  "homestead-78",
  "drilling", "drilling-hatchet", "drilling-shorty",
  "burgess", "burgess-bayonet", "burgess-trauma",
];

// Scoped `Rifles`-group weapons: the rifle subset of SCOPED_WEAPONS.
const SCOPED_RIFLES = [
  "maynard-sniper", "maynard-sniper-silencer",
  "berthier-1892-deadeye", "berthier-1892-marksman",
  "centennial-pointman", "centennial-sniper",
  "frontier-73c-marksman", "infantry-73l-sniper", "vandal-73c-bullseye",
  "krag-sniper", "lebel-1886-marksman",
  "lemat-carbine-marksman", "officer-carbine-deadeye",
  "martini-henry-deadeye", "martini-henry-marksman",
  "mosin-obrez-sharpeye", "mosin-nagant-sniper",
  "sparks-sniper",
  "springfield-1866-bullseye", "springfield-1866-marksman",
  "vetterli-71-deadeye", "vetterli-71-marksman",
];

const STEALTH_FLAVOR = ["lightfoot", "whispersmith", "silent-killer", "beastface", "blade-seer", "poacher"];
const BRAWL_FLAVOR = ["greyhound", "determination", "adrenaline", "physician", "bloodless", "hornskin"];

const BASIC_TOOLS = [FIRST_AID_KIT, "knife", "heavy-knife", "fusees", "decoys", "spyglass"];
const HEALING_SHOTS = [
  "vitality-shot", "vitality-shot-weak", "regeneration-shot", "regeneration-shot-weak",
  "stamina-shot", "stamina-shot-weak", "antidote-shot", "antidote-shot-weak",
];

const ids = (rows) => rows.map((r) => r[0]);

export const ARCHETYPES = Object.freeze([
  {
    id: "fanning-pistolero",
    name: "Fanning pistolero",
    weight: 12,
    primary: SINGLE_ACTION_PISTOLS,
    secondary: SINGLE_ACTION_SIDEARMS,
    requiredTraits: ["fanning"],
    flavorTraits: [...BRAWL_FLAVOR, "bulletgrubber"],
    tools: [...BASIC_TOOLS, "throwing-knives", "dusters"],
    consumables: [...HEALING_SHOTS, "chaos-bomb", "flash-bomb", "fire-bomb"],
  },
  {
    id: "lever-action",
    name: "Lever-action rifleman",
    weight: 12,
    primary: LEVER_ACTIONS,
    secondary: SIDEARMS,
    requiredTraits: ["levering"],
    // Iron Eye's affinity contains every lever action, so the primary always satisfies it.
    flavorTraits: ["iron-eye", "greyhound", "determination", "physician", "bulletgrubber", "gator-legs"],
    tools: [...BASIC_TOOLS, "flare-pistol", "alert-trip-mine"],
    consumables: [...HEALING_SHOTS, "dynamite-stick", "fire-bomb", "concertina-bomb"],
  },
  {
    id: "long-range-marksman",
    name: "Long-range marksman",
    weight: 12,
    primary: SCOPED_RIFLES,
    secondary: SIDEARMS,
    requiredTraits: ["steady-aim"],
    // Every primary is scoped, so Scopesmith is always live.
    flavorTraits: ["scopesmith", "lightfoot", "greyhound", "determination", "physician", "blast-sense"],
    tools: [...BASIC_TOOLS, "alert-trip-mine", "poison-trip-mine", "concertina-trip-mine"],
    consumables: [...HEALING_SHOTS, "concertina-bomb", "chaos-bomb", "stalker-beetle"],
  },
  {
    id: "shotgun-brawler",
    name: "Shotgun brawler",
    weight: 12,
    primary: SHOTGUNS,
    secondary: SIDEARMS,
    requiredTraits: [],
    flavorTraits: [...BRAWL_FLAVOR, "resilience", "bulwark"],
    tools: [...BASIC_TOOLS, "dusters", "knuckle-knife", "choke-bombs"],
    consumables: [...HEALING_SHOTS, "frag-bomb", "fire-bomb", "flash-bomb", "concertina-bomb"],
  },
  {
    id: "crossbow-hunter",
    name: "Crossbow hunter",
    weight: 8,
    primary: ["crossbow", "crossbow-deadeye", "chu-ko-nu"],
    secondary: ["hand-crossbow", ...SILENCED_SIDEARMS],
    requiredTraits: ["bolt-thrower"],
    flavorTraits: STEALTH_FLAVOR,
    tools: [...BASIC_TOOLS, "throwing-knives", "poison-trip-mine"],
    consumables: [...HEALING_SHOTS, "poison-bomb", "hive-bomb", "choke-beetle"],
  },
  {
    id: "bowman",
    name: "Bowman",
    weight: 6,
    primary: ["hunting-bow"],
    secondary: ["hand-crossbow", ...SILENCED_SIDEARMS],
    requiredTraits: ["hundred-hands"],
    flavorTraits: STEALTH_FLAVOR,
    tools: [...BASIC_TOOLS, "throwing-knives", "throwing-axes", "bear-traps"],
    consumables: [...HEALING_SHOTS, "poison-bomb", "hive-bomb", "chaos-bomb"],
  },
  {
    id: "demolitionist",
    name: "Demolitionist",
    weight: 8,
    primary: GENERALIST_LONG_GUNS,
    secondary: SIDEARMS,
    requiredTraits: ["pitcher"],
    flavorTraits: ["surefoot", "bulwark", "dauntless", "salveskin", "greyhound", "determination"],
    tools: [...BASIC_TOOLS, "decoy-fuses", "flare-pistol"],
    consumables: [...THROWABLES, "dark-dynamite-satchel"],
  },
  {
    id: "field-medic",
    name: "Field medic",
    weight: 8,
    primary: GENERALIST_LONG_GUNS,
    secondary: SIDEARMS,
    requiredTraits: ["doctor"],
    flavorTraits: ["physician", "necromancer", "resilience", "vigor", "bloodless", "mithridatist"],
    tools: [...BASIC_TOOLS],
    consumables: [...HEALING_SHOTS, "recovery-shot", "medical-pack", "ammo-box", "tool-box"],
  },
  {
    // Governing: SPEC-0008 REQ "Every Build Originates From an Archetype" — the full catalog, no
    // required traits. Derived from the live catalog arrays so it can never drift behind them.
    id: "wildcard",
    name: "Wildcard",
    weight: 22,
    primary: ids(WEAPONS),
    secondary: ids(WEAPONS),
    requiredTraits: [],
    flavorTraits: ids(TRAITS),
    tools: ids(TOOLS),
    consumables: ids(CONS),
  },
]);

export const WILDCARD_ID = "wildcard";

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

// Which catalog array each archetype pool resolves against.
const POOL_SOURCES = {
  primary: WEAPONS,
  secondary: WEAPONS,
  requiredTraits: TRAITS,
  flavorTraits: TRAITS,
  tools: TOOLS,
  consumables: CONS,
};

const EQUIPMENT_POOLS = ["primary", "secondary", "tools", "consumables"];

function countIn(rows, id) {
  let n = 0;
  for (const r of rows) if (r[0] === id) n += 1;
  return n;
}

/**
 * Check an archetype table (and an affinity map) against the live catalog.
 *
 * Returns an array of error objects `{ archetype, pool, id, message }` (or `{ archetype, trait,
 * message }` for an unsatisfiable required trait); an empty array means the table is valid. Every
 * message names the archetype and the offending id or trait, as SPEC-0008 requires.
 *
 * Checks:
 *  1. Every id in every pool resolves to exactly one entry of that pool's catalog array.
 *  2. Every required trait is satisfiable: if it has an affinity entry, that entry intersects the
 *     archetype's weapon, tool, or consumable pools. Traits with no entry are unconditional.
 *  3. Every affinity-map key is a live trait id, and every member resolves to exactly one live
 *     weapon, tool, or consumable (reported with `archetype: null`).
 */
export function validateArchetypes(archetypes = ARCHETYPES, affinity = TRAIT_AFFINITY) {
  const errors = [];

  for (const [trait, members] of Object.entries(affinity)) {
    if (countIn(TRAITS, trait) !== 1) {
      errors.push({
        archetype: null, trait,
        message: `TRAIT_AFFINITY: key "${trait}" does not resolve to exactly one trait`,
      });
    }
    for (const id of members) {
      const hits = countIn(WEAPONS, id) + countIn(TOOLS, id) + countIn(CONS, id);
      if (hits !== 1) {
        errors.push({
          archetype: null, trait, id,
          message: `TRAIT_AFFINITY["${trait}"]: id "${id}" resolves to ${hits} catalog entries, expected 1`,
        });
      }
    }
  }

  for (const a of archetypes) {
    for (const [pool, rows] of Object.entries(POOL_SOURCES)) {
      for (const id of a[pool] ?? []) {
        const hits = countIn(rows, id);
        if (hits !== 1) {
          errors.push({
            archetype: a.id, pool, id,
            message: `archetype "${a.id}" ${pool}: id "${id}" resolves to ${hits} catalog entries, expected 1`,
          });
        }
      }
    }

    const reachable = new Set(EQUIPMENT_POOLS.flatMap((p) => a[p] ?? []));
    for (const trait of a.requiredTraits ?? []) {
      const members = affinity[trait];
      if (!members) continue; // unconditional
      if (!members.some((id) => reachable.has(id))) {
        errors.push({
          archetype: a.id, trait,
          message: `archetype "${a.id}": required trait "${trait}" is unsatisfiable — its affinity set intersects none of the archetype's pools`,
        });
      }
    }
  }

  return errors;
}

/**
 * Informational coverage report: catalog ids that appear in no non-wildcard archetype pool.
 * These stay reachable through `wildcard`, so this is drift made visible, never a failure.
 */
export function uncoveredCatalogIds(archetypes = ARCHETYPES) {
  const named = archetypes.filter((a) => a.id !== WILDCARD_ID);
  const covered = (pools) => new Set(named.flatMap((a) => pools.flatMap((p) => a[p] ?? [])));
  const weapons = covered(["primary", "secondary"]);
  const traits = covered(["requiredTraits", "flavorTraits"]);
  const tools = covered(["tools"]);
  const consumables = covered(["consumables"]);
  return {
    weapons: ids(WEAPONS).filter((id) => !weapons.has(id)),
    traits: ids(TRAITS).filter((id) => !traits.has(id)),
    tools: ids(TOOLS).filter((id) => !tools.has(id)),
    consumables: ids(CONS).filter((id) => !consumables.has(id)),
  };
}
