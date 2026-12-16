// Seeded PRNG for tests — mulberry32, dependency-free.
//
// Governing: ADR-0010, SPEC-0008 REQ "Randomness Is Injectable and Reproducible"
//
// TEST-ONLY. Production code never imports this: `randomizeLoadout` defaults its `rng`
// option to the platform generator, and tests inject one of these instead. Each call
// returns a fresh, independent generator — there is no module-level seed and no
// `setSeed`, so tests cannot leak state into each other through it.
//
// Returns a zero-argument function yielding floats in [0, 1), the same contract as
// the platform generator.
export function seededRng(seed) {
  let a = seed >>> 0;
  return function mulberry32() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
