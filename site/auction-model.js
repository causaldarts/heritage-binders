// Owner only: what the G&G score makes a Bowman auto worth, beside its price on Auction Watch. Friends and guests never
// load the model: the server refuses it, and this stops before asking.
import { api, cardWorth, owner, ranker, worthTag, WORTH_CSS } from "./players.js?v=17105636";
if (owner) {
  const css = document.createElement("style"); css.textContent = WORTH_CSS; document.head.appendChild(css);
  try {
    const rk = ranker(await api("/api/ranker"));
    window.ggWorth = (it) => worthTag(it, cardWorth(it.title, rk));
    window.dispatchEvent(new Event("gg-worth"));      // listings already on the page get theirs
  } catch (e) {}                                       // no ranker, no prices: the page works as it did
}
