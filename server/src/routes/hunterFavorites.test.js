import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import request from "../testSupport/request.js";
import { randomUUID } from "node:crypto";
import { hunterFavoritesRouter } from "./hunterFavorites.js";
import { isKnownHunterId, rosterSize } from "../lib/hunterRoster.js";
import { ipLimiter, readLimiter, tokenLimiter } from "../lib/ownership.js";
import { db } from "../db.js";

// Governing: ADR-0006, ADR-0007, SPEC-0003 REQ "Favorite Hunters", REQ "Cross-Collection
// Ownership Enforcement", REQ "Error Handling Standards", REQ "Database Operation Standards"
//
// Runs against a throwaway data file (OUTFITTER_DB_FILE, set by the `test` script) rather
// than a developer's real data — see the fix in PR #95.

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/hunter-favorites", hunterFavoritesRouter);
  return app;
}

const TOKEN_A = "11111111-1111-4111-8111-111111111111";
const TOKEN_B = "22222222-2222-4222-8222-222222222222";

// Real roster ids, so the dataset validation this endpoint performs is exercised rather
// than mocked away. `the-rat` is the spec's own worked example throughout SPEC-0003.
const RAT = "the-rat";
const REAPER = "the-reaper";

const fav = (app, token, hunterId) =>
  request(app).put(`/api/hunter-favorites/${hunterId}`).set("x-loadout-token", token);
const unfav = (app, token, hunterId) =>
  request(app).delete(`/api/hunter-favorites/${hunterId}`).set("x-loadout-token", token);
const list = (app, token) =>
  request(app).get("/api/hunter-favorites").set("x-loadout-token", token);

describe("hunter favorites API", () => {
  beforeEach(async () => {
    await db.read();
  });
  afterEach(async () => {
    await db.read();
    // Favorites carry no name to prefix, so the fixture tokens are the cleanup key.
    db.data.hunterFavorites = db.data.hunterFavorites.filter(
      (f) => f.owner !== TOKEN_A && f.owner !== TOKEN_B
    );
    await db.write();
  });

  // --- the roster the validator reads ----------------------------------------------

  it("validates against the generated roster, which the server actually loaded", () => {
    // Guards the shared-artifact read in lib/hunterRoster.js: the roster is the repo-root
    // data/hunters.json that the client bundles and the server validates against. Note the
    // module now REFUSES TO BOOT on a missing or unparseable roster, so a packaging defect
    // fails here as an import error rather than as 242 mysterious 400s — this assertion is
    // the belt to that braces, pinning that the file the server actually found is the full
    // roster and not some truncated stand-in.
    expect(rosterSize()).toBeGreaterThan(200);
    expect(isKnownHunterId(RAT)).toBe(true);
    expect(isKnownHunterId(REAPER)).toBe(true);
    expect(isKnownHunterId("not-a-hunter")).toBe(false);
  });

  // --- REQ "Favorite Hunters": persistence and idempotency --------------------------

  it("starts a fresh token with no favorites, and never pre-populates", async () => {
    const app = makeApp();
    const res = await list(app, TOKEN_A);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("persists a favorite so it survives a reload", async () => {
    const app = makeApp();
    const created = await fav(app, TOKEN_A, RAT);
    expect(created.status).toBe(201);
    expect(created.body.hunterId).toBe(RAT);

    // A second, independent GET is what a reload looks like from the server's side.
    const refetched = await list(app, TOKEN_A);
    expect(refetched.body.map((f) => f.hunterId)).toContain(RAT);
  });

  it("is idempotent: favoriting twice leaves exactly one favorite", async () => {
    const app = makeApp();
    const first = await fav(app, TOKEN_A, RAT);
    const second = await fav(app, TOKEN_A, RAT);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);

    const mine = (await list(app, TOKEN_A)).body.filter((f) => f.hunterId === RAT);
    expect(mine).toHaveLength(1);
  });

  it("is idempotent: unfavoriting something never favorited is not an error", async () => {
    const app = makeApp();
    const res = await unfav(app, TOKEN_A, REAPER);
    expect(res.status).toBe(204);
    expect((await list(app, TOKEN_A)).body).toEqual([]);
  });

  it("unfavorites, and unfavoriting again stays a no-op", async () => {
    const app = makeApp();
    await fav(app, TOKEN_A, RAT);
    expect((await unfav(app, TOKEN_A, RAT)).status).toBe(204);
    expect((await unfav(app, TOKEN_A, RAT)).status).toBe(204);
    expect((await list(app, TOKEN_A)).body.map((f) => f.hunterId)).not.toContain(RAT);
  });

  it("favoriting one hunter does not disturb another", async () => {
    const app = makeApp();
    await fav(app, TOKEN_A, RAT);
    await fav(app, TOKEN_A, REAPER);
    await unfav(app, TOKEN_A, RAT);

    const ids = (await list(app, TOKEN_A)).body.map((f) => f.hunterId);
    expect(ids).toContain(REAPER);
    expect(ids).not.toContain(RAT);
  });

  // --- REQ "Cross-Collection Ownership Enforcement" ---------------------------------

  it("never returns another token's favorites", async () => {
    const app = makeApp();
    await fav(app, TOKEN_A, RAT);

    const asB = await list(app, TOKEN_B);
    expect(asB.body.some((f) => f.hunterId === RAT)).toBe(false);
    expect(asB.body).toEqual([]);
  });

  it("does not let token B unfavorite token A's favorite", async () => {
    const app = makeApp();
    const created = await fav(app, TOKEN_A, RAT);

    // A no-op for B, and deliberately indistinguishable from unfavoriting anything else
    // B has not favorited — the response discloses nothing about A.
    const res = await unfav(app, TOKEN_B, RAT);
    expect(res.status).toBe(204);

    await db.read();
    expect(db.data.hunterFavorites.some((f) => f.id === created.body.id)).toBe(true);
    expect((await list(app, TOKEN_A)).body.map((f) => f.hunterId)).toContain(RAT);
  });

  it("keeps two tokens' favorites of the same hunter as separate records", async () => {
    const app = makeApp();
    const a = await fav(app, TOKEN_A, RAT);
    const b = await fav(app, TOKEN_B, RAT);

    expect(b.status).toBe(201);
    expect(b.body.id).not.toBe(a.body.id);
    expect((await list(app, TOKEN_A)).body).toHaveLength(1);
    expect((await list(app, TOKEN_B)).body).toHaveLength(1);
  });

  it("scopes a request carrying no token to that request alone", async () => {
    const app = makeApp();
    await request(app).put(`/api/hunter-favorites/${RAT}`).expect(201);

    // No header, so no durable scope: a later no-token request sees nothing.
    const later = await request(app).get("/api/hunter-favorites");
    expect(later.body).toEqual([]);

    await db.read();
    db.data.hunterFavorites = db.data.hunterFavorites.filter(
      (f) => !String(f.owner || "").startsWith("request-scoped:")
    );
    await db.write();
  });

  // --- Output encoding --------------------------------------------------------------

  it("never discloses `owner` in any response", async () => {
    const app = makeApp();
    const created = await fav(app, TOKEN_A, RAT);
    const repeated = await fav(app, TOKEN_A, RAT);
    const fetched = await list(app, TOKEN_A);

    expect(created.body).not.toHaveProperty("owner");
    expect(repeated.body).not.toHaveProperty("owner");
    for (const record of fetched.body) expect(record).not.toHaveProperty("owner");
    expect(JSON.stringify(fetched.body)).not.toContain(TOKEN_A);
  });

  // --- Input validation -------------------------------------------------------------

  it("rejects a hunter id absent from the dataset", async () => {
    const app = makeApp();
    const res = await fav(app, TOKEN_A, "no-such-hunter");
    expect(res.status).toBe(400);

    await db.read();
    expect(db.data.hunterFavorites.some((f) => f.hunterId === "no-such-hunter")).toBe(false);
  });

  it("rejects an over-long hunter id without storing it", async () => {
    const app = makeApp();
    const res = await fav(app, TOKEN_A, "x".repeat(500));
    expect(res.status).toBe(400);

    await db.read();
    expect(db.data.hunterFavorites.filter((f) => f.owner === TOKEN_A)).toHaveLength(0);
  });

  it("still applies the length cap to unfavoriting", async () => {
    const app = makeApp();
    expect((await unfav(app, TOKEN_A, "x".repeat(500))).status).toBe(400);
  });

  // --- #386: a favorite whose hunter left the roster must stay removable ------------

  it("lets DELETE remove a favorite whose hunter id is absent from the roster", async () => {
    // Simulated directly against storage: there is no route to CREATE a favorite for an
    // unknown hunter (PUT still roster-checks via `assertKnownHunter`), so a stale favorite
    // can only be reproduced by seeding one under the hunter's feet, exactly as a future
    // re-scrape dropping or re-keying a hunter id would leave behind.
    const app = makeApp();
    const staleId = "retired-hunter-slug";
    await db.read();
    db.data.hunterFavorites.push({
      id: randomUUID(),
      owner: TOKEN_A,
      hunterId: staleId,
      createdAt: new Date().toISOString(),
    });
    await db.write();

    const res = await unfav(app, TOKEN_A, staleId);
    expect(res.status).toBe(204);

    await db.read();
    expect(db.data.hunterFavorites.some((f) => f.hunterId === staleId && f.owner === TOKEN_A)).toBe(
      false
    );
  });

  it("still returns 204 for DELETE of a known but unfavorited hunter", async () => {
    // Existing specified behaviour (the idempotent-unfavorite tests above cover this too);
    // pinned again here so the #386 fix is proven not to have widened DELETE's success case
    // beyond "no roster check", i.e. it did not also start returning something other than
    // 204 for the ordinary known/unfavorited no-op.
    const app = makeApp();
    const res = await unfav(app, TOKEN_A, REAPER);
    expect(res.status).toBe(204);
  });

  it("GET omits a favorite whose hunter id is absent from the roster", async () => {
    const app = makeApp();
    const staleId = "retired-hunter-slug";
    await db.read();
    db.data.hunterFavorites.push({
      id: randomUUID(),
      owner: TOKEN_A,
      hunterId: staleId,
      createdAt: new Date().toISOString(),
    });
    await db.write();

    const ids = (await list(app, TOKEN_A)).body.map((f) => f.hunterId);
    expect(ids).not.toContain(staleId);

    // Cleanup: this record was seeded directly and DELETE never sees it via the picker,
    // so the afterEach's owner-filtered sweep is what actually removes it — assert that
    // sweep can still find it, i.e. it was never silently dropped from storage by GET.
    await db.read();
    expect(db.data.hunterFavorites.some((f) => f.hunterId === staleId && f.owner === TOKEN_A)).toBe(
      true
    );
  });

  // --- Rate limiting ----------------------------------------------------------------

  it("mounts BOTH shared limiters on the two write verbs, and the read limiter on the read", () => {
    // Governing: SPEC-0003 Security Requirements. Nothing pinned this before, so dropping
    // `ipLimiter` from the PUT would have left every test green while removing the floor
    // that stops a client rotating its token to buy unlimited writes (issue #17's shape).
    //
    // Asserted by IDENTITY against the exports from lib/ownership.js rather than by driving
    // 241 requests: the requirement is "these two limiters, the shared ones, are in the
    // chain", and a header probe cannot tell one limiter from two stacked (both emit
    // draft-7 `RateLimit-*`, and the last to run wins the header).
    const layerFor = (method, path) =>
      hunterFavoritesRouter.stack.find((l) => l.route?.path === path && l.route?.methods?.[method]);

    for (const method of ["put", "delete"]) {
      const layer = layerFor(method, "/:hunterId");
      expect(layer, `${method.toUpperCase()} /:hunterId is not routed`).toBeTruthy();
      const handlers = layer.route.stack.map((s) => s.handle);
      expect(handlers, `${method.toUpperCase()} is missing ipLimiter`).toContain(ipLimiter);
      expect(handlers, `${method.toUpperCase()} is missing tokenLimiter`).toContain(tokenLimiter);
    }

    // The listing was deliberately unlimited, on the reasoning that a limiter there would
    // throttle the picker's own boot fetch. Issue #198 is the other half of that: a read
    // mutates nothing, but it calls db.read(), which re-parses the WHOLE data file, so an
    // unlimited read path is an unlimited parse rate. It carries the READ limiter — the
    // separate, far looser per-IP budget — and still neither of the write limiters, which
    // is what keeps the boot fetch clear.
    const get = layerFor("get", "/");
    const readHandlers = get.route.stack.map((s) => s.handle);
    expect(readHandlers).toContain(readLimiter);
    expect(readHandlers).not.toContain(ipLimiter);
    expect(readHandlers).not.toContain(tokenLimiter);
  });

  it("advertises a rate-limit budget on a write, and a looser one on the read", async () => {
    // The identity check above proves the mount; this proves the mounted middleware is live
    // in a real request rather than a reference nothing calls.
    const app = makeApp();
    const written = await fav(app, TOKEN_A, RAT);
    expect(written.headers).toHaveProperty("ratelimit-policy");

    const read = await list(app, TOKEN_A);
    expect(read.headers).toHaveProperty("ratelimit-policy");

    // "Bounded" is the requirement; "far more generous than a write" is what keeps it from
    // being felt by anyone using the app. Both are read off the advertised policy
    // ("<limit>;w=<seconds>") rather than restating the constants.
    const budget = (res) => Number.parseInt(res.headers["ratelimit-policy"], 10);
    expect(budget(read)).toBeGreaterThan(budget(written));
  });
});
