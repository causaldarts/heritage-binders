// Names a card from its photos with Claude (needs the ANTHROPIC_API_KEY setting; without it, cards are named by hand).
// The page sends one picture, front and back side by side, as base64 text. It goes into the request as is:
// decoding and re-encoding it here would use up the processor time a free Cloudflare plan allows.
const MODEL = "claude-haiku-5-5";
const ASK = `This is one trading card: the front on the left and, when there is one, the back on the right.
Write the title a seller would give it on eBay, at most 80 characters, in this order, leaving out anything you can't see:
year, brand and set, player, "RC" or "1st Bowman", insert or parallel name, "Auto" or "Relic", serial numbering such as /99, card number such as #BCP-50, grade such as PSA 10.
Take the year, set and card number from the printing on the back when it is legible. Name a colour parallel only when you are sure of it. Never guess: a shorter title is better than a wrong one.
If you can't tell who is on the card, give an empty title.`;
// What eBay sellers call cards that look like this one: a help with the set and parallel, but often a different card.
const HINTS = (titles) => `\n\nListings with similar photos, for reference only. They can be a different card, year or parallel, and the photo always wins:\n` + titles.map((t) => "- " + t).join("\n");
const SCHEMA = { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false };

export const canRead = (env) => !!env.ANTHROPIC_API_KEY;
export async function readCard(env, b64, titles = []) {
  const SLOT = "@@photo@@";
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: SLOT } }, { type: "text", text: ASK + (titles.length ? HINTS(titles) : "") }] }],
  }).replace(SLOT, () => b64);
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? "The card reader's key was refused. Check ANTHROPIC_API_KEY in Cloudflare." : "The card reader is unavailable (" + r.status + ").");
  if (j.stop_reason !== "end_turn") return "";
  try { return String(JSON.parse(j.content.find((b) => b.type === "text").text).title || "").replace(/\s+/g, " ").trim().slice(0, 120); } catch { return ""; }
}
