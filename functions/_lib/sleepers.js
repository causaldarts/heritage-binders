// Auction Watch "Sleepers": listings a normal eBay search misses because the seller misspelled or
// mislabeled the card. For each player it runs a handful of Browse API searches side by side:
//  1. Name typos: one name part spelled right, the other as any of ~30 likely misspellings, OR'd in a
//     single search ("young (micheal, michal, mikhael...)"). Same for the name run together.
//  2. Typos eBay already knows about: the Player/Athlete values eBay has for that last name, kept when
//     they are a letter or two off the real name ("Micheal Young"), then searched by that value.
//  3. Name missing: listings whose Player/Athlete item specific is the player but whose title doesn't
//     name them (or names them wrong).
//  4. Hidden auto: the player's listings marked Autographed = Yes with no auto/signed word in the title.
//  5. Misspelled card words: each Title word that is a hobby word (Bowman, Chrome, Refractor...) swapped
//     for its misspellings ("bowmen", "bowan"...).
// A near-miss name that belongs to another player (Jaison Chourio for Jackson Chourio) is not a slip: see players.js.
// Only listings that really have a slip are kept, each tagged with why. Results are kept 3 minutes.
import { SPORTS_CARD_SINGLES, aspectFilterFor, browse, fillMissingImages, searchPieces, sorter, summarize, titleFinds } from "./ebay.js";
import { nearNames, realPlayers } from "./players.js";
import { HOBBY, SAYS_AUTO, dist, nameParts, norm, typoVariants, words } from "./typos.js";

const memo = new Map();                // key -> { at, value }, for this function instance
const FRESH = 3 * 60e3;
const CHUNK = 30;                      // misspellings OR'd into one search

export async function sleeperSearch(env, f) {
  const key = JSON.stringify(f);
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < FRESH) return hit.value;
  const value = await runSleepers(env, f);
  memo.set(key, { at: Date.now(), value });
  if (memo.size > 40) memo.delete(memo.keys().next().value);
  return value;
}

async function runSleepers(env, f) {
  const p = searchPieces(f);
  const players = p.players.slice(0, 3);
  // Narrow net: the likeliest dozen misspellings, eBay names one letter off. Broad: ~30, two letters off,
  // plus misspelled card words.
  const broad = p.net === "broad", perWord = broad ? CHUNK : 12, nameSlack = broad ? 2 : 1;
  if (!players.length) throw new Error("Type a player for Sleepers");
  const found = new Map();             // item id -> item with finds
  const checked = [];
  let calls = 0;

  const search = async (q, filters, how) => {
    const params = { category_ids: SPORTS_CARD_SINGLES, limit: "100", filter: p.filter };
    if (p.sort) params.sort = p.sort;
    if (q) params.q = q;
    const af = aspectFilterFor(filters); if (af) params.aspect_filter = af;
    calls++;
    try { return (await browse(env, params, { shipping: true })).itemSummaries || []; } catch (e) { checked.push({ how, error: e.message }); return []; }
  };
  const keepIf = async (list, why) => {
    const real = await realPlayers(nearNames(list.map((x) => x.title), currentPlayer));
    for (const raw of list) {
      const it = summarize(raw);
      if (!p.keep(it)) continue;
      const finds = why(it, real);
      if (!finds.length) continue;
      const have = found.get(it.id);
      if (have) { for (const x of finds) if (!have.finds.some((y) => y.text === x.text)) have.finds.push(x); }
      else found.set(it.id, Object.assign(it, { finds, raw, player: currentPlayer }));
    }
  };

  let currentPlayer = "";
  for (const player of players) {
    currentPlayer = player;
    const parts = nameParts(player);
    const last = parts[parts.length - 1] || norm(player);
    const filters = { ...p.filters };
    const tagged = (it, real) => titleFinds(it.title, player, real);
    const jobs = [];

    // 1. Name typos, one part at a time, other parts spelled right.
    parts.forEach((part, i) => {
      const rest = parts.filter((_, j) => j !== i).join(" ");
      const vars = typoVariants(part, perWord);
      checked.push({ how: "Spellings of “" + part + "”", n: vars.length, sample: vars.slice(0, 8) });
      for (let k = 0; k < vars.length; k += CHUNK) {
        const q = [rest, "(" + vars.slice(k, k + CHUNK).join(", ") + ")", p.extra].filter(Boolean).join(" ");
        jobs.push(search(q, filters, "typos").then((l) => keepIf(l, tagged)));
      }
    });
    if (parts.length > 1) jobs.push(search([parts.join(""), p.extra].filter(Boolean).join(" "), filters, "joined").then((l) => keepIf(l, tagged)));

    // 2. Misspelled names eBay's own Player/Athlete list already has, from a search on the last name.
    jobs.push((async () => {
      calls++;
      let values = [];
      try {
        const ref = await browse(env, { category_ids: SPORTS_CARD_SINGLES, q: last, limit: "1", fieldgroups: "ASPECT_REFINEMENTS", filter: p.filter });
        const a = (ref.refinement?.aspectDistributions || []).find((x) => x.localizedAspectName === "Player/Athlete");
        const want = parts.join(" ");
        values = (a?.aspectValueDistributions || []).map((v) => v.localizedAspectValue)
          .filter((v) => { const n = words(v).filter((w) => w.length >= 3).join(" "); return n !== want && dist(n, want, 2) <= nameSlack; })
          .slice(0, 12);
        const real = await realPlayers(values);
        values = values.filter((v) => !real.has(words(v).filter((w) => !/^(jr|sr|ii|iii|iv)$/.test(w)).join(" "))).slice(0, 6);
      } catch {}
      checked.push({ how: "eBay player names close to “" + player + "”", n: values.length, sample: values });
      if (!values.length) return;
      const list = await search(p.extra, { ...filters, "Player/Athlete": values.map((v) => v.replace(/[{}|,]/g, " ")).join("|") }, "aspect typos");
      await keepIf(list, (it, real) => {
        const t = tagged(it, real);
        return t.length ? t : [{ kind: "typo", text: "Player listed as a misspelling" }];
      });
    })());

    // 3. eBay says it's this player, the title doesn't.
    jobs.push(search(p.extra, { ...filters, "Player/Athlete": cleanAspect(player) }, "name missing").then((l) => keepIf(l, (it, real) => {
      const ws = new Set(words(it.title));
      if (ws.has(last)) return [];
      const t = tagged(it, real);
      return t.length ? t : [{ kind: "label", text: "Player name not in title" }];
    })));

    // 4. Autographed = Yes, no auto word in the title.
    if (f.auto !== "no") jobs.push(search([player, p.extra].filter(Boolean).join(" "), { ...filters, Autographed: "Yes" }, "hidden auto").then((l) => keepIf(l, (it) =>
      SAYS_AUTO.test(it.title || "") ? [] : [{ kind: "label", text: "Auto not in title" }])));

    // 5. Card words misspelled: "bowmen chrome", "refactor".
    const kwWords = broad ? words(p.extra).filter((w) => HOBBY.includes(w)).slice(0, 2) : [];
    for (const w of kwWords) {
      const vars = typoVariants(w, CHUNK);
      checked.push({ how: "Spellings of “" + w + "”", n: vars.length, sample: vars.slice(0, 8) });
      const others = words(p.extra).filter((x) => x !== w).join(" ");
      jobs.push(search([player, others, "(" + vars.join(", ") + ")"].filter(Boolean).join(" "), filters, "card words").then((l) => keepIf(l, tagged)));
    }
    await Promise.all(jobs);
  }

  const items = [...found.values()];
  await fillMissingImages(env, items.map((x) => x.raw).filter((r) => !(r.image?.imageUrl || r.thumbnailImages?.[0]?.imageUrl)));
  for (const it of items) {
    if (!it.image) { const r = it.raw; it.image = summarize(r).image; }
    delete it.raw;
    p.fit(it, it.player);
    delete it.player;
  }
  items.sort(sorter(f.sort));
  return { items, total: items.length, next: null, sleepers: true, checked, calls };
}
// eBay item specific values as sellers pick them: "michael young" -> "Michael Young".
const cleanAspect = (v) => String(v).replace(/[{}|,]/g, " ").replace(/\s+/g, " ").trim().replace(/(^|[\s'-])\p{Ll}/gu, (m) => m.toUpperCase());
