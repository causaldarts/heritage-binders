// The pages search engines should know about: the fixed ones, all 26 checklists, and today's player and set pages.
import { YEARS } from "./_lib/heritage.js";
import { ORIGIN } from "./_lib/page.js";
import { groups, shopItems } from "./shop/[slug].js";

export async function onRequestGet(ctx) {
  const { players, sets } = groups(await shopItems(ctx).catch(() => []));
  const paths = ["/", "/shop", "/shop/players", "/heritage", "/checklists", "/wants", "/grade", ...YEARS.map((y) => "/heritage/" + y), ...[...players, ...sets].map((g) => "/shop/" + g.slug)];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `  <url><loc>${ORIGIN}${p}</loc></url>`).join("\n")}
</urlset>
`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
