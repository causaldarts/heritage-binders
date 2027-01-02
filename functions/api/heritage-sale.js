// Public: the cards in the shop that belong to a Topps Heritage checklist, so a visitor's binder can show which
// missing ones are for sale here. GET /api/heritage-sale -> { items: [{ y, n, name, kind, price, auction, url, image }] }
import { onRequestGet as shop } from "./shop.js";
import { checklist, heritageCard, YEARS } from "../_lib/heritage.js";

export async function heritageForSale(ctx) {
  const d = await (await shop(ctx)).json(), items = d.items || [];
  const lists = new Map();
  await Promise.all(YEARS.filter((y) => items.some((it) => it.title.includes(y) && /heritage/i.test(it.title)))
    .map(async (y) => { const l = await checklist(ctx.env, ctx.request, y).catch(() => null); if (l) lists.set(y, l.cards); }));
  return items.map((it) => {
    const c = heritageCard(it.title, (y) => lists.get(y));
    return c && { ...c, price: it.price, auction: !!it.auction, url: it.url, image: it.image };
  }).filter(Boolean);
}

export async function onRequestGet(ctx) {
  const items = await heritageForSale(ctx);
  return new Response(JSON.stringify({ items }), { headers: { "content-type": "application/json", "cache-control": "public, max-age=120" } });
}
