// ggFind(2024, 7, "Shohei Ohtani") -> an eBay search for that Topps Heritage card. Used by /wants and the checklist pages.
// Sellers leave out accents, "Jr." and the (notes) in our checklist names; cards with several players are listed by last names.
globalThis.ggFind = (year, n, name) => {
  const clean = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\(.*?\)/g, "").replace(/\b(jr|sr)\b\.?/gi, "").replace(/[^\w\s/'-]/g, "").trim();
  const people = clean(String(name)).split(/\s*\/\s*/).filter(Boolean);
  const who = people.length > 1 ? people.slice(0, 2).map((p) => p.split(/\s+/).pop()).join(" ") : people[0] || "";
  return "https://www.ebay.com/sch/i.html?_sacat=261328&_nkw=" + encodeURIComponent(`${year} Topps Heritage ${who} ${n}`.replace(/\s+/g, " "));
};
