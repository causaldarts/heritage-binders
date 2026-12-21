// "Ending soonest, with bids": only auctions someone has bid on, ending soonest first.
import test from "node:test";
import assert from "node:assert/strict";
import { searchPieces, sorter } from "../functions/_lib/ebay.js";

test("bids sort keeps only listings with bids and asks eBay for ending soonest", () => {
  const p = searchPieces({ sort: "bids", exclude: "lot" });
  assert.equal(p.sort, "endingSoonest");
  assert.equal(p.bidsOnly, true);
  assert.equal(p.keep({ title: "Michael Young Bowman Chrome Auto", bids: 3 }), true);
  assert.equal(p.keep({ title: "Michael Young Bowman Chrome Auto", bids: 0 }), false);
  assert.equal(p.keep({ title: "Lot of 5 Bowman", bids: 4 }), false);
});

test("other sorts still keep listings without bids", () => {
  const p = searchPieces({ sort: "ending" });
  assert.equal(p.bidsOnly, false);
  assert.equal(p.keep({ title: "Card", bids: 0 }), true);
});

test("bids sort orders by end time", () => {
  const a = [{ endsAt: "2026-12-21T09:00:00Z" }, { endsAt: "2026-12-21T07:00:00Z" }];
  assert.deepEqual(a.sort(sorter("bids")).map((x) => x.endsAt), ["2026-12-21T07:00:00Z", "2026-12-21T09:00:00Z"]);
});
