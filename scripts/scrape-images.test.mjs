// Governing: ADR-0002 (Source Weapon/Equipment Images from huntshowdown.wiki.gg via a One-Time, Self-Hosted Scrape)
// Implements: SPEC-0001 REQ "Ethical, Self-Hosted Image Sourcing", SPEC-0001 REQ "Error Handling Standards"
//
// Unit tests for scripts/scrape-images.mjs. No live network calls are made anywhere in this
// file — HTTP is faked via an injected fetchFn, and the filesystem is faked via injected
// fs-like functions, per the constraint that this script must never be exercised against the
// real huntshowdown.wiki.gg as a side effect of testing.

import test from "node:test";
import assert from "node:assert/strict";
import { CONS, TOOLS, TRAITS, WEAPONS } from "../client/src/data/catalog.js";

import {
  slugify,
  buildItemPageUrl,
  extractImageUrl,
  extForContentType,
  parseRobotsTxt,
  isAllowedByRobots,
  fetchRobotsTxt,
  RateLimiter,
  collectCatalogItems,
  resolveWikiPath,
  WIKI_TITLE_OVERRIDES,
  WIKI_CATEGORY,
  KNOWN_CATALOG_DUPLICATES,
  CATEGORIES,
  scrapeItem,
  runScrape,
  createSummary,
  recordResult,
  formatSummary,
  ScrapeError,
  ItemPageNotFoundError,
  ImageAssetNotFoundError,
  NetworkFailureError,
  RobotsDisallowedError,
} from "./scrape-images.mjs";
import { RateLimitedError } from "./lib/wiki.mjs";

// ---------------------------------------------------------------------------
// slugify
// ---------------------------------------------------------------------------

test("slugify: matches the documented shared-contract examples", () => {
  assert.equal(slugify("Nagant M1895"), "nagant-m1895");
  assert.equal(slugify("LeMat Mark II"), "lemat-mark-ii");
  assert.equal(slugify("Winfield M1873C"), "winfield-m1873c");
});

test("slugify: collapses non-alphanumeric runs into a single hyphen", () => {
  assert.equal(slugify("Crown & King Auto-5"), "crown-king-auto-5");
  assert.equal(slugify("Caldwell Conversion Uppercut"), "caldwell-conversion-uppercut");
});

test("slugify: strips leading/trailing hyphens and drops apostrophes", () => {
  assert.equal(slugify("  Bomb Lance  "), "bomb-lance");
  assert.equal(slugify("O'Brien's Special"), "obriens-special");
});

test("slugify: is idempotent", () => {
  const once = slugify("Mosin-Nagant M1891");
  assert.equal(slugify(once), once);
});

// The writer end of the asset-path contract must be the SAME function as the reader end in
// client/src/components/ItemThumb/ItemThumb.jsx — not merely one that agrees on the cases
// above. Both previously carried their own copy and the copies had drifted on apostrophes
// and diacritics, which is invisible at runtime: a mismatched slug renders the SVG fallback,
// exactly like an item that has not been scraped yet (issue #119).
//
// Value equality would pass again the moment someone reintroduced a local copy that happened
// to agree on the tested names. Identity is what fails.
test("slugify: is the canonical shared definition, not a scripts-local copy", async () => {
  const { slugify: canonical } = await import("../client/src/utils/slugify.js");
  assert.equal(slugify, canonical);
});

// ---------------------------------------------------------------------------
// buildItemPageUrl
// ---------------------------------------------------------------------------

test("buildItemPageUrl: spaces become underscores under /wiki/", () => {
  assert.equal(buildItemPageUrl("Weapons/Nagant M1895"), "https://huntshowdown.wiki.gg/wiki/Weapons/Nagant_M1895");
});

test("buildItemPageUrl: namespace and variant separators survive encoding", () => {
  // Regression: encodeURIComponent over the whole path turned every "/" into %2F, which 404s.
  assert.equal(buildItemPageUrl("Weapons/Sparks/Pistol"), "https://huntshowdown.wiki.gg/wiki/Weapons/Sparks/Pistol");
  assert.ok(!buildItemPageUrl("Weapons/Mosin-Nagant/Avtomat").includes("%2F"));
});

test("buildItemPageUrl: special characters inside a segment are percent-encoded", () => {
  const url = buildItemPageUrl("Weapons/Crown & King Auto-5");
  assert.ok(url.startsWith("https://huntshowdown.wiki.gg/wiki/Weapons/"));
  assert.ok(!url.includes(" "));
  assert.ok(url.includes("%26"), "the ampersand should be encoded");
  // Round-trips back to the original title once decoded.
  const decoded = decodeURIComponent(url.replace("https://huntshowdown.wiki.gg/wiki/Weapons/", "")).replace(/_/g, " ");
  assert.equal(decoded, "Crown & King Auto-5");
});

// ---------------------------------------------------------------------------
// resolveWikiPath / override table
// ---------------------------------------------------------------------------

test("resolveWikiPath: defaults to the item's own category namespace", () => {
  assert.equal(resolveWikiPath("weapons", "nagant-m1895", "Nagant M1895"), "Weapons/Nagant_M1895");
  assert.equal(resolveWikiPath("traits", "bulletgrubber", "Bulletgrubber"), "Traits/Bulletgrubber");
});

test("resolveWikiPath: the 1896 names need no override at all", () => {
  // These three had overrides until #232 brought the catalog's display names current. The resolved
  // path is unchanged — it is now produced by the DEFAULT rather than by a table entry, which is why
  // the entries were removed. Asserting the resolved path rather than the mechanism means this test
  // states the contract that matters and does not care which half of resolveWikiPath satisfies it.
  assert.equal(resolveWikiPath("weapons", "sparks-lrr", "Sparks"), "Weapons/Sparks");
  assert.equal(resolveWikiPath("weapons", "caldwell-pax", "Pax"), "Weapons/Pax");
  assert.equal(resolveWikiPath("weapons", "winfield-1876-centennial", "Centennial"), "Weapons/Centennial");
});

test("resolveWikiPath: maps weapon variants to their subpage", () => {
  assert.equal(resolveWikiPath("weapons", "sparks-pistol", "Sparks Pistol"), "Weapons/Sparks/Pistol");
  assert.equal(
    resolveWikiPath("weapons", "mosin-nagant-avtomat", "Mosin-Nagant Avtomat"),
    "Weapons/Mosin-Nagant/Avtomat"
  );
  assert.equal(
    resolveWikiPath("weapons", "nagant-officer-carbine", "Nagant Officer Carbine"),
    "Weapons/Officer/Carbine"
  );
});

test("resolveWikiPath: the Katana resolves as the weapon it is, with no override", () => {
  // This asserted the cross-category override `tools.katana -> "Weapons/Katana"`, which #156 deleted
  // by moving the row into WEAPONS. The resolved path is unchanged; what changed is that the DEFAULT
  // produces it, because the catalog and the wiki finally agree on what kind of item this is.
  //
  // The override is worth remembering as a caution rather than a pattern: it made the scrape work
  // while leaving the classification wrong, so every run reported success against a page that
  // disagreed with the catalog. An override that silences a mismatch can hide one.
  assert.equal(resolveWikiPath("weapons", "katana", "Katana"), "Weapons/Katana");
  assert.ok(
    !Object.prototype.hasOwnProperty.call(WIKI_TITLE_OVERRIDES.tools, "katana"),
    "the Katana is not a tool, so a tools override for it can never be consulted"
  );
});

test("resolveWikiPath: pluralizes the trap tools the way the wiki does", () => {
  // The catalog now carries the plural itself (#232), so this is the default's output rather than an
  // override's. The page these resolve to has not moved.
  assert.equal(resolveWikiPath("tools", "alert-trip-mine", "Alert Trip Mines"), "Tools/Alert_Trip_Mines");
  assert.equal(resolveWikiPath("tools", "poison-trip-mine", "Poison Trip Mines"), "Tools/Poison_Trip_Mines");
});

test("KNOWN_CATALOG_DUPLICATES is empty, and the skip path is still tested without it", () => {
  // #243 retired the last entry (`winfield-m1873c`, a duplicate of `frontier-73c`), so no live catalog
  // row is a known duplicate. The MECHANISM is deliberately kept — a future duplicate is likely — and
  // it stays covered by the scrapeItem/scrapeItemStats tests below, which pass `wikiPath: null`
  // directly rather than relying on this table having an entry. That is the difference between testing
  // the capability and testing the current data.
  assert.deepEqual(Object.keys(KNOWN_CATALOG_DUPLICATES), []);
  // And the retired id resolves like any other unknown id now: by its display name, not to null.
  assert.equal(resolveWikiPath("weapons", "winfield-m1873c", "Winfield M1873C"), "Weapons/Winfield_M1873C");
});

// Issue #67: the "Choke Bomb" consumable duplicated the "Choke Bombs" tool and was skipped
// by the scrape rather than removed from the catalog. It is gone from CONS now, so the
// surviving tool must resolve normally and nothing may re-add a null override for the
// retired consumable id.
test("resolveWikiPath: the retired Choke Bomb duplicate is gone, the tool resolves", () => {
  assert.equal(resolveWikiPath("tools", "choke-bombs", "Choke Bombs"), "Tools/Choke_Bombs");
  assert.equal(KNOWN_CATALOG_DUPLICATES["choke-bomb"], undefined);
  assert.ok(!collectCatalogItems(["consumables"]).some((i) => i.id === "choke-bomb"));
});

// Regression: "Winfield M1873" is the live weapon the wiki calls "Ranger 73", not a duplicate.
// It was mapped to null, so the only catalog entry for that weapon was skipped by every run.
test("resolveWikiPath: the Ranger 73 row resolves to its page, not null", () => {
  // It was mapped to null on the mistaken belief a separate "Ranger 73" row covered it. Its id is
  // still `winfield-m1873` per ADR-0005 — only the display name changed — so this asserts the id has
  // not been re-keyed to match the name, which is the thing ADR-0005 forbids.
  assert.equal(resolveWikiPath("weapons", "winfield-m1873", "Ranger 73"), "Weapons/Ranger_73");
});

// The override table is keyed by catalog id precisely so that ADR-0005's name write-through
// (the wiki is authoritative for display names) cannot silently invalidate it. Renaming an item
// must not change which page it resolves to.
test("resolveWikiPath: overrides survive a display-name change", () => {
  assert.equal(
    resolveWikiPath("weapons", "nagant-officer-carbine", "Officer Carbine"),
    "Weapons/Officer/Carbine"
  );
  assert.equal(resolveWikiPath("weapons", "caldwell-pax", "Pax"), "Weapons/Pax");
});

test("every null override has an explanation in KNOWN_CATALOG_DUPLICATES", () => {
  for (const [category, overrides] of Object.entries(WIKI_TITLE_OVERRIDES)) {
    for (const [id, target] of Object.entries(overrides)) {
      if (target === null) {
        assert.ok(
          KNOWN_CATALOG_DUPLICATES[id],
          `${category}/"${id}" is mapped to null but has no KNOWN_CATALOG_DUPLICATES entry`
        );
      }
    }
  }
});

test("every override key names a real catalog item", () => {
  for (const [category, overrides] of Object.entries(WIKI_TITLE_OVERRIDES)) {
    const ids = new Set(collectCatalogItems([category]).map((i) => i.id));
    for (const id of Object.keys(overrides)) {
      assert.ok(ids.has(id), `override ${category}/"${id}" does not match any catalog item`);
    }
  }
});

// Guards the ADR-0005 invariant that ids are the stable key: a name-keyed override would pass
// the test above today and start failing silently the first time a rename lands.
test("override keys are catalog ids, never display names", () => {
  for (const [category, overrides] of Object.entries(WIKI_TITLE_OVERRIDES)) {
    for (const id of Object.keys(overrides)) {
      assert.equal(
        id,
        slugify(id),
        `override ${category}/"${id}" is not a slug-style catalog id (did you key it by display name?)`
      );
    }
  }
});

// ---------------------------------------------------------------------------
// extractImageUrl
// ---------------------------------------------------------------------------

test("extractImageUrl: prefers the og:image meta tag", () => {
  const html = `<html><head><meta property="og:image" content="https://huntshowdown.wiki.gg/images/a/ab/Nagant.png"></head></html>`;
  assert.equal(extractImageUrl(html), "https://huntshowdown.wiki.gg/images/a/ab/Nagant.png");
});

test("extractImageUrl: handles reversed attribute order on the meta tag", () => {
  const html = `<meta content="https://huntshowdown.wiki.gg/images/x.png" property="og:image">`;
  assert.equal(extractImageUrl(html), "https://huntshowdown.wiki.gg/images/x.png");
});

test("extractImageUrl: falls back to an infobox image when there's no og:image", () => {
  const html = `<div class="pi-image"><img src="/images/b/bc/Item.jpg" alt="Item"></div>`;
  assert.equal(extractImageUrl(html), "/images/b/bc/Item.jpg");
});

// Weapons/Lancaster's shape on 2026-12-14: no og:image (the wiki has no art for it yet), and the
// first image container on the page holds the price's Hunt Dollars glyph.
test("extractImageUrl: never returns a wiki UI glyph as an item's art", () => {
  const glyphsOnly =
    `<div class="image"><img src="/images/thumb/Currency_Hunt_Dollars.png/16px-Currency_Hunt_Dollars.png?e9b470"></div>` +
    `<div class="image"><img src="/images/thumb/Icon_Filter_Size_1_Slot.png/35px-Icon_Filter_Size_1_Slot.png"></div>` +
    `<div class="image"><img src="/images/thumb/Ammo_Medium_Poison.png/16px-Ammo_Medium_Poison.png"></div>`;
  assert.equal(extractImageUrl(glyphsOnly), null);
});

test("extractImageUrl: skips a leading UI glyph to reach the item's own art", () => {
  const html =
    `<div class="image"><img src="/images/thumb/Currency_Hunt_Dollars.png/16px-Currency_Hunt_Dollars.png"></div>` +
    `<div class="pi-image"><img src="/images/Weapon_Burgess.png?b5cd92"></div>`;
  assert.equal(extractImageUrl(html), "/images/Weapon_Burgess.png?b5cd92");
});

test("extractImageUrl: an item whose own art is named like a glyph prefix is not rejected", () => {
  // The Ammo Box consumable: a one-part `Ammo_Box` name is item art, not a two-part ammo glyph.
  const html = `<div class="pi-image"><img src="/images/thumb/Ammo_Box.png/256px-Ammo_Box.png"></div>`;
  assert.equal(extractImageUrl(html), "/images/thumb/Ammo_Box.png/256px-Ammo_Box.png");
});

test("extractImageUrl: returns null when nothing matches", () => {
  const html = `<html><body><p>No images here.</p></body></html>`;
  assert.equal(extractImageUrl(html), null);
});

// ---------------------------------------------------------------------------
// extForContentType
// ---------------------------------------------------------------------------

test("extForContentType: maps known content types", () => {
  assert.equal(extForContentType("image/png", "https://x/y"), "png");
  assert.equal(extForContentType("image/jpeg; charset=binary", "https://x/y"), "jpg");
});

test("extForContentType: falls back to the URL extension, then jpg", () => {
  assert.equal(extForContentType(null, "https://x/y/image.webp?foo=bar"), "webp");
  assert.equal(extForContentType(null, "https://x/y/no-extension"), "jpg");
});

// ---------------------------------------------------------------------------
// robots.txt parsing + enforcement
// ---------------------------------------------------------------------------

test("parseRobotsTxt: groups rules under their user-agent(s)", () => {
  const text = [
    "User-agent: *",
    "Disallow: /private/",
    "Allow: /private/allowed/",
    "",
    "User-agent: BadBot",
    "Disallow: /",
  ].join("\n");
  const groups = parseRobotsTxt(text);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].userAgents, ["*"]);
  assert.deepEqual(groups[0].rules, [
    { type: "disallow", path: "/private/" },
    { type: "allow", path: "/private/allowed/" },
  ]);
  assert.deepEqual(groups[1].userAgents, ["BadBot"]);
});

test("parseRobotsTxt: ignores comments and blank lines", () => {
  const text = "# comment\nUser-agent: *\n# another comment\nDisallow: /wiki/Special:\n";
  const groups = parseRobotsTxt(text);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].rules, [{ type: "disallow", path: "/wiki/Special:" }]);
});

test("isAllowedByRobots: allows paths with no matching rule", () => {
  const groups = parseRobotsTxt("User-agent: *\nDisallow: /admin/\n");
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/Nagant_M1895"), true);
});

test("isAllowedByRobots: disallows paths matching a Disallow rule", () => {
  const groups = parseRobotsTxt("User-agent: *\nDisallow: /wiki/Special:\n");
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/Special:Search"), false);
});

test("isAllowedByRobots: longest-prefix match wins, Allow overrides a shorter Disallow", () => {
  const groups = parseRobotsTxt("User-agent: *\nDisallow: /wiki/\nAllow: /wiki/Nagant_M1895\n");
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/Nagant_M1895"), true);
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/OtherPage"), false);
});

test("isAllowedByRobots: no groups at all means allow-all", () => {
  assert.equal(isAllowedByRobots([], "AnyBot", "/wiki/Anything"), true);
});

test("isAllowedByRobots: merges every matching '*' group, not just the first", () => {
  // Regression: huntshowdown.wiki.gg publishes a Cloudflare-managed "User-agent: *" block with
  // only "Allow: /", then wiki.gg's own "User-agent: *" block with the real Disallow list.
  // Taking the first matching group silently discarded the second one.
  const groups = parseRobotsTxt(
    ["User-agent: *", "Allow: /", "", "User-agent: *", "Disallow: /wiki/File:", "Disallow: /wiki/Special:"].join("\n")
  );
  assert.equal(groups.filter((g) => g.userAgents.includes("*")).length, 2, "fixture should have two '*' groups");
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/File:Foo.png"), false);
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/Special:Search"), false);
  assert.equal(isAllowedByRobots(groups, "AnyBot", "/wiki/Weapons/Nagant_M1895"), true);
});

test("isAllowedByRobots: a UA-specific group still wins over the wildcard groups", () => {
  const groups = parseRobotsTxt(["User-agent: *", "Disallow: /", "", "User-agent: GoodBot", "Allow: /"].join("\n"));
  assert.equal(isAllowedByRobots(groups, "GoodBot/1.0", "/wiki/Anything"), true);
  assert.equal(isAllowedByRobots(groups, "OtherBot/1.0", "/wiki/Anything"), false);
});

test("fetchRobotsTxt: parses a successful response", async () => {
  const fetchFn = async (url) => {
    assert.equal(url, "https://huntshowdown.wiki.gg/robots.txt");
    return {
      ok: true,
      status: 200,
      text: async () => "User-agent: *\nDisallow: /admin/\n",
    };
  };
  const groups = await fetchRobotsTxt(fetchFn, "TestAgent");
  assert.equal(groups.length, 1);
});

test("fetchRobotsTxt: a 404 is treated as allow-all (empty rule set)", async () => {
  const fetchFn = async () => ({ ok: false, status: 404, text: async () => "" });
  const groups = await fetchRobotsTxt(fetchFn, "TestAgent");
  assert.deepEqual(groups, []);
});

test("fetchRobotsTxt: a non-404 HTTP failure throws NetworkFailureError", async () => {
  const fetchFn = async () => ({ ok: false, status: 503, text: async () => "" });
  await assert.rejects(() => fetchRobotsTxt(fetchFn, "TestAgent"), NetworkFailureError);
});

test("fetchRobotsTxt: a network exception is wrapped as NetworkFailureError", async () => {
  const fetchFn = async () => {
    throw new Error("ECONNRESET");
  };
  await assert.rejects(() => fetchRobotsTxt(fetchFn, "TestAgent"), NetworkFailureError);
});

// ---------------------------------------------------------------------------
// RateLimiter
// ---------------------------------------------------------------------------

test("RateLimiter: does not sleep before the first request", async () => {
  const sleeps = [];
  const limiter = new RateLimiter(1000, { now: () => 0, sleep: async (ms) => sleeps.push(ms) });
  await limiter.wait();
  assert.deepEqual(sleeps, []);
});

test("RateLimiter: sleeps for the remaining delay on a subsequent request", async () => {
  const sleeps = [];
  let currentTime = 0;
  const limiter = new RateLimiter(1000, {
    now: () => currentTime,
    sleep: async (ms) => {
      sleeps.push(ms);
      currentTime += ms; // simulate time passing during the sleep
    },
  });
  await limiter.wait(); // t=0, no sleep, lastRequestAt=0
  currentTime = 300; // only 300ms elapsed
  await limiter.wait(); // needs to sleep 700ms more
  assert.deepEqual(sleeps, [700]);
});

test("RateLimiter: does not sleep if enough time has already elapsed", async () => {
  const sleeps = [];
  let currentTime = 0;
  const limiter = new RateLimiter(500, { now: () => currentTime, sleep: async (ms) => sleeps.push(ms) });
  await limiter.wait();
  currentTime = 1000; // well past the minimum delay
  await limiter.wait();
  assert.deepEqual(sleeps, []);
});

// ---------------------------------------------------------------------------
// collectCatalogItems
// ---------------------------------------------------------------------------

test("collectCatalogItems: covers all four categories by default", () => {
  const items = collectCatalogItems();
  const seenCategories = new Set(items.map((i) => i.category));
  assert.deepEqual([...seenCategories].sort(), [...CATEGORIES].sort());
  assert.ok(items.length > 50, "expected a substantial number of catalog items");
});

test("collectCatalogItems: each item has a name and a slug", () => {
  const items = collectCatalogItems(["weapons"]);
  assert.ok(items.length > 0);
  for (const item of items) {
    assert.equal(item.category, "weapons");
    assert.ok(item.name.length > 0);
    assert.ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.slug), `unexpected slug shape: ${item.slug}`);
  }
});

test("collectCatalogItems: restricting to one category excludes the others", () => {
  const items = collectCatalogItems(["traits"]);
  assert.ok(items.every((i) => i.category === "traits"));
});

// ---------------------------------------------------------------------------
// summary aggregation
// ---------------------------------------------------------------------------

test("createSummary/recordResult: buckets results by status", () => {
  const summary = createSummary();
  recordResult(summary, { status: "succeeded", category: "weapons", item: "A", slug: "a" });
  recordResult(summary, { status: "failed", category: "tools", item: "B", slug: "b", reason: "boom" });
  recordResult(summary, { status: "skipped", category: "traits", item: "C", slug: "c", reason: "exists" });
  assert.equal(summary.succeeded.length, 1);
  assert.equal(summary.failed.length, 1);
  assert.equal(summary.skipped.length, 1);
});

test("formatSummary: includes counts and per-item reasons for failed/skipped", () => {
  const summary = createSummary();
  recordResult(summary, { status: "failed", category: "weapons", item: "Nagant M1895", slug: "nagant-m1895", reason: "HTTP 404" });
  const text = formatSummary(summary);
  assert.match(text, /0 succeeded, 1 failed, 0 skipped/);
  assert.match(text, /Nagant M1895/);
  assert.match(text, /HTTP 404/);
});

// ---------------------------------------------------------------------------
// scrapeItem: per-item flow against a faked fetch + faked filesystem, including every sentinel
// error path and the "never crash the whole run" guarantee (exercised via runScrape below).
// ---------------------------------------------------------------------------

function makeFsStub({ existing = new Set() } = {}) {
  const written = [];
  return {
    written,
    fsAccess: async (p) => {
      if (!existing.has(p)) {
        const err = new Error("ENOENT");
        err.code = "ENOENT";
        throw err;
      }
    },
    fsMkdir: async () => {},
    fsWriteFile: async (p, buf) => {
      written.push({ path: p, size: buf.length });
    },
  };
}

const okRobots = [];
const okRateLimiter = { wait: async () => {} };

test("scrapeItem: succeeds end-to-end with og:image extraction", async () => {
  const html = `<meta property="og:image" content="https://huntshowdown.wiki.gg/images/a/ab/Nagant.png">`;
  const fetchFn = async (url) => {
    if (url.includes("/wiki/")) {
      return { ok: true, status: 200, text: async () => html };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => new TextEncoder().encode("fake-bytes").buffer,
    };
  };
  const fs = makeFsStub();
  const result = await scrapeItem(
    { category: "weapons", name: "Nagant M1895", slug: "nagant-m1895" },
    { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, ...fs }
  );
  assert.equal(result.status, "succeeded");
  assert.ok(result.path.endsWith("weapons/nagant-m1895.png"));
  assert.equal(fs.written.length, 1);
});

test("scrapeItem: skips when a file for the slug already exists and force is not set", async () => {
  const imagesRoot = `${process.cwd()}/whatever`;
  const fsExisting = new Set([`${imagesRoot}/weapons/nagant-m1895.png`]);
  const fs = makeFsStub({ existing: fsExisting });
  const fetchFn = async () => {
    throw new Error("should not be called");
  };
  const result = await scrapeItem(
    { category: "weapons", name: "Nagant M1895", slug: "nagant-m1895" },
    { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, imagesRoot, ...fs }
  );
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /already exists/);
});

test("scrapeItem: skips a known catalog duplicate without spending a request", async () => {
  const fetchFn = async () => {
    throw new Error("should not be called for an item with no wiki page");
  };
  const fs = makeFsStub();
  const result = await scrapeItem(
    {
      category: "weapons",
      id: "winfield-m1873c",
      name: "Winfield M1873C",
      slug: "winfield-m1873c",
      wikiPath: null,
    },
    { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, ...fs }
  );
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /no wiki page/);
  // The reason used to quote KNOWN_CATALOG_DUPLICATES' explanation. That table is empty since #243, so
  // an unmapped item falls back to the generic reason — still explained, still not a silent skip.
  assert.match(result.reason, /no wiki page mapped for this catalog entry/);
  assert.equal(fs.written.length, 0);
});

test("scrapeItem: requests the namespaced page URL, not the bare item name", async () => {
  // Regression: the script used to build /wiki/Nagant_M1895, which 404s for every catalog item.
  const requested = [];
  const html = `<meta property="og:image" content="https://huntshowdown.wiki.gg/images/x.png">`;
  const fetchFn = async (url) => {
    requested.push(url);
    return { ok: true, status: 200, text: async () => html };
  };
  const fs = makeFsStub();
  await scrapeItem(
    { category: "weapons", name: "Nagant M1895", slug: "nagant-m1895" },
    { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, dryRun: true, ...fs }
  );
  assert.equal(requested[0], "https://huntshowdown.wiki.gg/wiki/Weapons/Nagant_M1895");
});

test("scrapeItem: throws ItemPageNotFoundError on a 404 page", async () => {
  const fetchFn = async () => ({ ok: false, status: 404, text: async () => "" });
  const fs = makeFsStub();
  await assert.rejects(
    () =>
      scrapeItem(
        { category: "weapons", name: "Ghost Weapon", slug: "ghost-weapon" },
        { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, ...fs }
      ),
    ItemPageNotFoundError
  );
});

test("scrapeItem: throws ImageAssetNotFoundError when the page has no extractable image", async () => {
  const fetchFn = async () => ({ ok: true, status: 200, text: async () => "<html>no image here</html>" });
  const fs = makeFsStub();
  await assert.rejects(
    () =>
      scrapeItem(
        { category: "tools", name: "Mystery Tool", slug: "mystery-tool" },
        { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, ...fs }
      ),
    ImageAssetNotFoundError
  );
});

test("scrapeItem: throws NetworkFailureError on a non-404 page HTTP error", async () => {
  const fetchFn = async () => ({ ok: false, status: 503, text: async () => "" });
  const fs = makeFsStub();
  await assert.rejects(
    () =>
      scrapeItem(
        { category: "tools", name: "Some Tool", slug: "some-tool" },
        { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, ...fs }
      ),
    NetworkFailureError
  );
});

test("scrapeItem: throws NetworkFailureError when the underlying fetch rejects", async () => {
  const fetchFn = async () => {
    throw new Error("getaddrinfo ENOTFOUND");
  };
  const fs = makeFsStub();
  await assert.rejects(
    () =>
      scrapeItem(
        { category: "tools", name: "Unreachable Tool", slug: "unreachable-tool" },
        { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, ...fs }
      ),
    NetworkFailureError
  );
});

test("scrapeItem: throws RobotsDisallowedError when robots.txt disallows the page path", async () => {
  const groups = parseRobotsTxt("User-agent: *\nDisallow: /wiki/\n");
  const fetchFn = async () => {
    throw new Error("should not be called");
  };
  const fs = makeFsStub();
  await assert.rejects(
    () =>
      scrapeItem(
        { category: "traits", name: "Blocked Trait", slug: "blocked-trait" },
        { fetchFn, rateLimiter: okRateLimiter, robotsGroups: groups, ...fs }
      ),
    RobotsDisallowedError
  );
});

test("scrapeItem: dry-run resolves the image URL but does not fetch or write it", async () => {
  const html = `<meta property="og:image" content="https://huntshowdown.wiki.gg/images/x.png">`;
  let imageFetchCalled = false;
  const fetchFn = async (url) => {
    if (url.includes("/wiki/")) return { ok: true, status: 200, text: async () => html };
    imageFetchCalled = true;
    throw new Error("should not fetch the image in dry-run mode");
  };
  const fs = makeFsStub();
  const result = await scrapeItem(
    { category: "consumables", name: "Vitality Shot", slug: "vitality-shot" },
    { fetchFn, rateLimiter: okRateLimiter, robotsGroups: okRobots, dryRun: true, ...fs }
  );
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /dry-run/);
  assert.equal(imageFetchCalled, false);
  assert.equal(fs.written.length, 0);
});

// ---------------------------------------------------------------------------
// runScrape: the run-level guarantee that one item's failure never aborts the whole run, and
// that a per-run structured summary is produced.
// ---------------------------------------------------------------------------

test("runScrape: one item's failure does not abort the run; summary captures both outcomes", async () => {
  const html = `<meta property="og:image" content="https://huntshowdown.wiki.gg/images/x.png">`;
  const fetchFn = async (url) => {
    if (url === "https://huntshowdown.wiki.gg/robots.txt") {
      return { ok: true, status: 200, text: async () => "User-agent: *\n" };
    }
    if (url.includes("/wiki/Traits/Quartermaster")) {
      return { ok: false, status: 404, text: async () => "" };
    }
    if (url.includes("/wiki/")) {
      return { ok: true, status: 200, text: async () => html };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => new TextEncoder().encode("bytes").buffer,
    };
  };
  const fs = makeFsStub();
  const logs = [];

  const summary = await runScrape(
    { categories: ["traits"], delayMs: 0 },
    { fetchFn, log: (e) => logs.push(e), ...fs }
  );

  assert.equal(summary.failed.length, 1);
  assert.equal(summary.failed[0].item, "Quartermaster");
  assert.ok(summary.succeeded.length > 0, "other traits should still have succeeded");

  const summaryLog = logs.find((l) => l.event === "run-summary");
  assert.ok(summaryLog, "expected a structured run-summary log entry");
  assert.equal(summaryLog.failed, 1);

  const failureLog = logs.find((l) => l.event === "item-failed");
  assert.ok(failureLog);
  assert.equal(failureLog.item, "Quartermaster");
  assert.ok(failureLog.reason.length > 0);
});

test("runScrape: a throttled item page ends the run rather than failing one item and continuing (ADR-0016 C2)", async () => {
  // Covers the guard at scrapeItem's page read AND the run loop's rethrow: SPEC-0007 REQ
  // "Throttling Is Detected on Content, Not Status" — an error envelope SHALL fail the run loudly.
  const pageCalls = [];
  const fetchFn = async (url) => {
    if (url.endsWith("/robots.txt")) return { ok: false, status: 404, text: async () => "" };
    if (url.includes("/wiki/")) {
      pageCalls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ error: { code: "ratelimited" } }) };
    }
    throw new Error("no image should be fetched for a throttled page");
  };
  const fs = makeFsStub();
  await assert.rejects(
    () => runScrape({ categories: ["traits"], delayMs: 0 }, { fetchFn, log: () => {}, ...fs }),
    RateLimitedError
  );
  assert.equal(pageCalls.length, 1, "no further page was requested after the throttle");
});

test("runScrape: aborts the whole run (fails closed) if robots.txt itself cannot be fetched", async () => {
  const fetchFn = async (url) => {
    if (url === "https://huntshowdown.wiki.gg/robots.txt") {
      throw new Error("network down");
    }
    throw new Error("should not reach item fetches");
  };
  const fs = makeFsStub();
  const logs = [];
  await assert.rejects(
    () => runScrape({ categories: ["traits"], delayMs: 0 }, { fetchFn, log: (e) => logs.push(e), ...fs }),
    NetworkFailureError
  );
  assert.ok(logs.some((l) => l.event === "robots-fetch-failed"));
});

// ---------------------------------------------------------------------------
// Sentinel error shape
// ---------------------------------------------------------------------------

test("sentinel errors carry item/url context and are distinguishable by class", () => {
  const err = new ItemPageNotFoundError("item page not found", { item: "Foo", url: "https://x/y" });
  assert.ok(err instanceof ScrapeError);
  assert.ok(err instanceof Error);
  assert.equal(err.item, "Foo");
  assert.equal(err.url, "https://x/y");
  assert.equal(err.name, "ItemPageNotFoundError");
});

// Governing: #232. Seventeen of this table's twenty-two entries existed only to compensate for stale
// display names, and once the names were current they restated what the default already produced. A
// redundant entry is worse than useless: it is indistinguishable from a live mapping, so the next
// person cannot tell which rows are load-bearing.
test("WIKI_TITLE_OVERRIDES: every entry differs from the default it overrides", () => {
  const rows = { weapons: WEAPONS, tools: TOOLS, traits: TRAITS, consumables: CONS };
  const redundant = [];
  for (const [category, overrides] of Object.entries(WIKI_TITLE_OVERRIDES)) {
    for (const [id, override] of Object.entries(overrides)) {
      const row = rows[category].find((r) => r[0] === id);
      assert.ok(row, `${category}/${id} has an override but no catalog row`);
      // A null override is a deliberate skip and can never equal a default path.
      if (override === null) continue;
      const fallback = `${WIKI_CATEGORY[category]}/${row[1].trim().replace(/\s+/g, "_")}`;
      if (override === fallback) redundant.push(`${category}/${id} -> ${override}`);
    }
  }
  assert.deepEqual(redundant, [], "an override equal to the default should be deleted, not kept");
});

test("WIKI_TITLE_OVERRIDES: what remains is only what the default cannot express", () => {
  // This was a literal inventory, "so a new entry has to justify itself against these reasons rather
  // than being added by reflex". #254 added 89 variant sub-pages, every one justified by the SAME
  // reason the list's first entry already carried, and re-listing 92 ids would have kept the letter
  // of that guard while destroying what made it readable.
  //
  // So the justification is asserted structurally instead: every weapons override is a variant
  // sub-page the default provably cannot express, because the default builds `Weapons/{DisplayName}`
  // and joins spaces with "_", so it can never produce a three-segment path. A reflex entry — an
  // override whose path the default would have produced anyway — still fails, here and in the
  // redundancy test above.
  //
  // Arity alone would not be enough: `Weapon/Dolch_96/Claw` and a `Tools/...` path misfiled under
  // `weapons` are both three segments. The namespace is asserted too, so a typo cannot pass as a
  // variant sub-page — that specificity is part of what the literal inventory used to provide.
  const weapons = WIKI_TITLE_OVERRIDES.weapons;
  const notVariantPaths = Object.entries(weapons)
    .filter(([, path]) => path === null || path.split("/").length !== 3 || !path.startsWith("Weapons/"))
    .map(([id, path]) => `${id} -> ${path}`);
  assert.deepEqual(notVariantPaths, [], "a weapons override that is not a variant sub-page");
  // The three that predate #254, named because they are the precedent the 89 followed.
  for (const id of ["mosin-nagant-avtomat", "nagant-officer-carbine", "sparks-pistol"]) {
    assert.ok(Object.hasOwn(weapons, id), `${id} is still overridden`);
  }
  // `winfield-m1873c` was a fourth entry and the only null, until #243 retired the row it pointed at.
  // Its null override went with it — an override for an id no catalog row carries can never be
  // consulted — which is why the check above admits no null at all rather than exempting one.
  // Empty since #156. The one cross-namespace entry, `katana`, existed because the catalog filed a
  // weapon as a Tool; moving the row rather than keeping the override is what removed the need.
  assert.deepEqual(Object.keys(WIKI_TITLE_OVERRIDES.tools), []);
  assert.deepEqual(Object.keys(WIKI_TITLE_OVERRIDES.traits), []);
  assert.deepEqual(Object.keys(WIKI_TITLE_OVERRIDES.consumables), []);
});

// Governing: ADR-0002, SPEC-0001 REQ "Image Coverage Across All Catalog Categories, with Fallback"
//
// The on-disk contract, asserted rather than eyeballed. It has been broken twice in quick succession
// and neither break produced an error: #157 added 26 trait rows with no art, so eight Stealth traits
// shared one group-keyed SVG; #232 renamed 18 items, and because `slugify(name)` IS the image path,
// every one of them would have pointed at a file that no longer existed. Both were caught by hand.
//
// Read from disk on purpose. The failure mode is a missing or misnamed FILE, so a fixture would test
// the wrong thing — this is the one place where touching the filesystem is the point.
// Rows whose wiki page has no item art YET, so the row shows its group glyph for now — exempt from the
// "every row has art" half below, and only that half. Deliberately not KNOWN_CATALOG_DUPLICATES: those
// are skipped by the scrape, while these are still fetched on every run, so their art lands on its
// own the day the wiki uploads it. Self-retiring: an entry whose file now exists fails the test.
const AWAITING_WIKI_ART = {
  // Update 2.9.1. Pages revs 17578 / 17575 carry no og:image and no Weapon_*.png infobox art, only a
  // 3D render (2026-12-14). Owner's call: ship on the Pistols glyph rather than the render.
  lancaster: "Weapons/Lancaster has no item art yet (2026-12-14)",
  "lancaster-cleaver": "Weapons/Lancaster/Cleaver has no item art yet (2026-12-14)",
};

test("image coverage: every catalog row has art, and no file is orphaned", async () => {
  const { readdirSync } = await import("node:fs");
  const rows = { weapons: WEAPONS, tools: TOOLS, traits: TRAITS, consumables: CONS };
  const missing = [];
  const orphaned = [];
  const staleExemptions = [];
  for (const [category, items] of Object.entries(rows)) {
    const dir = new URL(`../client/public/images/${category}/`, import.meta.url);
    const onDisk = new Set(readdirSync(dir).map((f) => f.replace(/\.[a-z0-9]+$/i, "")));
    for (const row of items) {
      // A known duplicate has no wiki page of its own, so it has no art to fetch. That is the same
      // list the scrape skips against, so the exemption cannot drift from the reason for it.
      if (Object.prototype.hasOwnProperty.call(KNOWN_CATALOG_DUPLICATES, row[0])) continue;
      if (Object.prototype.hasOwnProperty.call(AWAITING_WIKI_ART, row[0])) {
        if (onDisk.has(slugify(row[1]))) staleExemptions.push(`${category}/${slugify(row[1])} (${row[0]})`);
        continue;
      }
      if (!onDisk.has(slugify(row[1]))) missing.push(`${category}/${slugify(row[1])} (${row[0]})`);
    }
    const wanted = new Set(items.map((r) => slugify(r[1])));
    for (const file of onDisk) if (!wanted.has(file)) orphaned.push(`${category}/${file}`);
  }
  assert.deepEqual(missing, [], "a row with no art falls back to its GROUP's icon, so items share a glyph");
  assert.deepEqual(staleExemptions, [], "art has landed for an AWAITING_WIKI_ART row — delete its entry");
  // Every exemption must name a real row, or it is silently exempting nothing.
  const allIds = new Set(Object.values(rows).flat().map((r) => r[0]));
  assert.deepEqual(Object.keys(AWAITING_WIKI_ART).filter((id) => !allIds.has(id)), []);
  // Orphans are the rename half: a file left behind under an old slug is dead weight, and its
  // presence means nothing is pointing at it.
  assert.deepEqual(orphaned, [], "an image no catalog row resolves to should be deleted or renamed");
});

// Governing: SPEC-0004, SPEC-0001, issue #389. Related: #147.
//
// The fifth on-disk coverage tree — hunter portraits, 253 of the 532 committed image files
// (2.72 MB, 2026-12-15; 242 of 498 and 2.49 MB when written), the largest single tree and previously the only one with NO on-disk test. Every
// hunter-scraper filesystem test up to this point uses an in-memory fake; this is the one place
// that reads the real directory, same as the four-tree test above and for the same reason: the
// failure mode is a missing or misnamed FILE, so a fixture would test the wrong thing.
//
// #147 deleted all 242 `-thumb` files and a human caught it, not a test — this closes that gap.
//
// Keyed on the dataset's own `portrait` field, NOT `slugify(name)`: two roster entries'
// `portrait` differs from `slugify(name)` ("Union Suit: Red Drawers" carries portrait
// "union-suit-red", and "Union Suit: Sunday Best" carries "union-suit-white"), so keying on the
// slug would produce two false failures. It was three until the wiki relabelled "The Statesman:
// Desolation's Delegate" as "Desolation's Delegate" (2026-12-15), whose slug now matches. Keyed on `.avif`, the format every hunter portrait is encoded
// to (unlike the four trees above, which keep their scraped extension) — every file under this
// directory is `.avif` today, and the strip-any-extension comparison below would silently accept
// a stray `.png` if one were ever added, so this test would not catch a format regression, only
// a naming one. That is the same scope the four-tree test above has.
test("hunter portrait coverage: every roster entry has art, and no file is orphaned", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  // Read the dataset directly rather than importing client/src/data/hunters.js: that module
  // imports data/hunters.json as an ES module, which needs Vite's bundler-level JSON handling
  // and fails under plain Node with ERR_IMPORT_ATTRIBUTE_MISSING. The underlying file is the
  // same either way — hunters.js does no transformation beyond re-exporting it as HUNTERS.
  const datasetUrl = new URL("../data/hunters.json", import.meta.url);
  const HUNTERS = JSON.parse(readFileSync(datasetUrl, "utf8"));
  const missing = [];
  const orphaned = [];
  const dir = new URL(`../client/public/images/hunters/`, import.meta.url);
  const onDisk = new Set(readdirSync(dir).map((f) => f.replace(/\.[a-z0-9]+$/i, "")));
  for (const hunter of HUNTERS) {
    // A hunter with no portrait has no art to fetch by design — scrape-hunters.mjs writes such
    // an entry with portrait: null rather than skipping it (see scrape-hunters.test.mjs "writes
    // a hunter with no portrait into the dataset anyway") — so it is exempt the same way a
    // KNOWN_CATALOG_DUPLICATES row is exempt above.
    if (!hunter.portrait) continue;
    if (!onDisk.has(hunter.portrait)) missing.push(`hunters/${hunter.portrait} (${hunter.id})`);
  }
  const wanted = new Set(HUNTERS.filter((h) => h.portrait).map((h) => h.portrait));
  for (const file of onDisk) if (!wanted.has(file)) orphaned.push(`hunters/${file}`);
  assert.deepEqual(missing, [], "a roster entry with no on-disk portrait falls back to the neutral placeholder");
  assert.deepEqual(orphaned, [], "an image no roster entry resolves to should be deleted or renamed");
});
