# Gavel & Glove website (heritage-binders)

The Gavel & Glove site at gavelandglove.com (Cloudflare Pages project `toppsheritage`; the old toppsheritage.pages.dev address forwards there).

## Pages
- `/` (`site/index.html`): the Gavel & Glove homepage, linking to eBay, Instagram, CollX and the binders.
- `/heritage` (`site/heritage.html`): a virtual binder for every Topps Heritage set, 2001 to 2026. Anyone can
  flip through; only the owner can sign in and add cards. Old `/#y2026` links forward there.
- `/shop`: For Sale, a public grid of every card listed on eBay right now (each links to its eBay listing).
- `/auctions`: Auction Watch (owner and signed-in friends).
- `/consign`: consignment tracker (owner only). Friends see theirs at `/c/<link>` or `/friend` after `/signin`.
- `/today`: owner only, and where the owner lands after signing in. What needs doing, who is owed, Bowman autos from 2024 on ending soon under the G&G score, players on the move, and the week's sales. It only reads.
- `/player?id=<MLB id>`: one page per hitter: G&G score and price, what every parallel is worth, live eBay listings and season stats. The owner also sees their own copies, the price rating and a price box.
- `/movers`: owner, friends and guests. Hitters who climbed or dropped most in the G&G rankings over a week or a month: ranks only, no
  dollar values. The owner can save it as a picture to post. Empty until the saved history is that long.
- `/ranker`: owner; friends and guests view only. Hitter prospect ranker for 1st Bowman autos.
- `/collection`: owner only. The inventory: every card from its first photo to its sale (to list, listed, keeping, sold), what it cost, what it sells for (raw and PSA 10, 9, 8), and what sold. Bowman cards also show the ranker's model value.
- `/cards`: forwards to `/collection#tolist`, where the photo library's cards now are.
- `/security`: owner only. Paid lookups used, recent sign-ins, sign out everywhere, two-step sign-in.
- `/signin`: where friends sign in with their code.
- `/wants`: public want list, every card still missing from the started Heritage binders, with Copy and an Instagram DM button.
- `/heritage/<year>`: public checklist of one set, with short prints and rookies marked, where visitors tick the cards they own
  (`functions/heritage/[year].js`, `site/checklist.js`). `/heritage/<year>?binder` is the share link for our own binder: previews show
  its progress and visitors go straight to `/heritage#y<year>`.
- `/checklists`: all 26 checklists, plus the visitor's totals and the link that moves their binder to another device.
- `/shop/<player>`, `/shop/<set>`, `/shop/players`: cards for sale by player (2 or more listed) or set (4 or more), read from listing titles
  (`functions/shop/[slug].js`).
- `/grade`: public for typed-in prices; look-ups need a sign-in.
- `404.html`, `robots.txt` (keeps the private pages out of search) and `/sitemap.xml` (`functions/sitemap.xml.js`, lists the checklists and player pages).

Checklists are in `site/sets/<year>.js`; card photos are packed into WebP strips of 10 cards in `site/photos/<year>/`, so a
binder page only downloads the cards on it.

## The visitor's binder
- Ticks are kept in the visitor's browser (`gg-my-binder`), never sent here. The binder link (`/checklists#b=...`) carries them after the
  `#`, which browsers don't send to a server either.
- `/api/heritage-sale` matches shop titles to checklist cards: year, *Topps Heritage*, the plain card number and the player's full name
  must all agree, because Heritage football and the inserts reuse numbers (`heritageCard` in `functions/_lib/heritage.js`).
- `FACTS` in that file holds the counts the pages print. A test fails if a checklist file changes and they don't.
- *eBay* links on missing cards, here and on `/wants`, are searches built by `site/ebay-find.js`.

## Keeping it fast
- Fonts are served from `site/fonts/`. Every page's `<head>` links `/fonts/fonts.css`.
- `site/_routes.json` lets photos, fonts, brand art and checklists skip `functions/`. Their headers go in `site/_headers`.
- Browsers keep photos for 30 days and fonts for a year. When you replace one, give the new file a new name.
- `/api/shop` answers from its saved list and reads eBay again in the background once the list is 10 minutes old.
- API errors never use status 502 or 504: Cloudflare swaps those answers for its own page and the message is lost.
- *Mark paid* and *Add a sale* send a one-time id (`once`), so a save sent twice is recorded once.
- `/wants` makes one request, `/api/missing` (every missing card in the started binders), and first shows the list saved from the
  last visit. The **Short list** (`site/short-list.js`, also in `/heritage`) opens by address too: `/wants#list-2025`.
- `/consign` shows what's recorded first (`/api/consign?saved=1`), then checks eBay.

## Hosting on Cloudflare Pages
- **Build settings:** framework preset *None*, build command empty, build output directory `site`.
- **Server code:** `functions/` (Cloudflare Pages Functions). `/api/login` checks the owner password (or a friend's
  code) and hands back a sign-in; `/api/collection` reads (anyone) and saves (owner only) each binder;
  `/api/photo` and `/_blob/<id>` store and serve photos the owner uploads.
- **Bindings** (Settings → Bindings):
  - D1 database bound as `DB` (binder records, consignments, eBay sync state)
  - KV namespace bound as `PHOTOS` (photos uploaded from the site)
- **Variables and secrets:** `ADMIN_PASSWORD` (Secret; changing it signs every device out, friends included),
  `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RUNAME`.
  Optional: `COMPSNIPER_API_KEY`, `COMPSNIPER_FRIEND_DAILY` (lookups a day for each consignment friend, 50),
  `COMPSNIPER_GUEST_DAILY` (lookups a day shared by everyone with a guest code, 100), `OWNER_2FA` = `off` (see below).

## Prospect ranker (`/ranker`)
- **Stats** come from MLB's free Stats API (`statsapi.mlb.com`, no key), straight into the browser: two seasons of minor-league
  hitting plus six drafts. *Update stats* pulls them; in season a visit does it by itself once a day. The scored result is kept in D1.
- **Who is in it:** every minor-league hitter who batted this season or was just drafted (about 3,400). Pitchers and players who
  have reached the majors are left out unless they're on the list or have a price. A misspelled name offers the closest ones.
- **Two models**, side by side: each row has the market price, the G&G price and the list model's, with a rating for each. *Rank by* at
  the top (or a column heading) picks whose price orders the page and drives the filters. *G&G score* (`mine` in the setup
  file) prices everyone from stats alone, with a minimum weight on power, walks, strikeouts, whiffs and steals. The other (`model`, labelled
  with the file's `listBy`) is trained to line up with a rankings list the owner follows, and adds back each listed player's gap to it,
  so those ratings equal the list's. In both, more power, walks or steals, or fewer strikeouts or
  whiffs, can never lower a price.
- **Who sees what:** friends and guests get the G&G score only, view only (`shared` in `functions/api/ranker.js`). The rankings list, its
  prices, the model that follows it, saved versions, watched players and the track record go to the owner alone.
- **Weights:** the G&G score is locked. Sliders try other weights on the spot, turn the screen purple and show how many spots each player
  moved. They read as percentages: each skill's share of what moves the listed hitters' prices (`reach`, `shares`). Raising one shrinks the
  rest (`setShare`). Saved weights are multipliers (1 = as trained), so new stats never shift them.
- **Prospect rankings** (`rankLift`) are an 11th slider, at 0% in the G&G score. The rankings themselves come with the setup file
  (`ranks`), never from this repo; a newer file replaces them. A setup file can also bring ready-made scores (`versions`), such as one
  fitted to the rankings list. They can be saved as named versions; changing the G&G score itself takes an unlock.
- **History:** the day's ranks and prices are saved when the owner opens the page (`recordDay`, table `ranker_history`; after 90 days only
  Mondays stay). The first time a player rates 4.5 or better at a price goes in `ranker_calls`, and *Track record* scores those
  against later prices.
- **Price my top 50** makes one CompSniper request a player and takes the middle of the newest clean base-auto sales (`baseAutoPrice`; at
  least two in 120 days). Typed prices always win.
- **Colors** put a stat on a red-to-green scale against hitters with 60+ plate appearances in the player's own league
  (`leagueCuts`, `standing`); two leagues are weighed by playing time.
- **Cheap end:** the G&G price falls faster below $20 (`bend`), so weak prospects land at $1 to $3. The model learned only from players good
  enough to be priced and never went under about $7. The order and everything from $20 up stay the same.
- **Not with a team:** each pull checks every hitter's roster history (`gone`). Anyone released, a free agent, retired or only on a team
  outside MLB's organizations leaves the lists and is worth $1 at most. A search still finds them.
- **1st auto year:** the lists start on hitters whose 1st Bowman auto is from 2024 or later; the filter can show older ones, those with none yet, or all.
  The years are in `site/bowman-firsts.js`, from published checklists. **Add to it when a new Bowman set comes out.**
- **Two lists:** by expected price, and by best buy (needs a price, except when a search names someone without one).
- **Team:** a model can add to a team's players (`model.teams`). Six big-market teams do, because the list pays more for them.
- **30-day trend and advanced stats** are shown on each player and can be filtered, but don't move the expected price: tested
  against the list, they made the match worse. A trend needs 40 plate appearances in both windows and a 150-point OPS move.
- **Quality of contact** (exit velocity, hard-hit, barrels, expected wOBA) comes from Baseball Savant's public file, which tracks only
  Triple-A and the Florida State League. Shown, never priced; if Savant doesn't answer, the pull goes on without it.
- **Rating** = `3 + 2 x (fair value / price - 1)`, held between 2.0 and 5.0 (`site/ranker-math.js`).
- The model and the list are **not in this repo** (it's public). The owner loads them on the page once (`ranker/setup` in D1); a new
  rankings workbook can be loaded the same way.

**Model prices elsewhere** (`site/players.js`, shared by `/player`, `/today` and Auction Watch). `cardWorth` reads a listing's title, finds
the parallel and multiplies the player's G&G score by that parallel's usual rate. Lots get no price, and a graded card is marked as priced
raw. On Auction Watch only the owner's browser loads it (`site/auction-model.js`).

**Menu.** `site/gg-bar.js` groups the owner's pages under Buy, Sell, My cards and Settings. Add a new owner page to `GROUPS` there.

## Collection (`/collection`, owner only)
- **In.** Load an Excel or CSV list and check which column is which. Loading a newer copy of the same list adds new cards, moves ones
  it says are sold, and updates market values. Three copies of a card stay three rows, each with its own price. The list itself is
  not in this repo.
- **Tabs.** Bowman 1st autos have their own tab (`/collection#bowman`), everything else, other Bowman cards too, is in *Collection* (`tabOf`, by the
  card's name and the year of the player's 1st auto, unless the card was moved by hand). Purchases go to the right tab, and a sale takes the card off either.
- **Gain** is the market value less what was paid, never the model. *Price* and *Grade* use the deep `/api/grade` lookup (2 or 3
  CompSniper requests); the answer is kept in `owned.prices` and sets the market value. Another version of the card is asked about first.
- **The owner's baseball listings** on eBay become cards (`planListings`, table `owned_lists`); friends' consignments are left out, and
  look-alikes and lots are asked about. Sales that match no card are added as sold (`owned.via = 'sale'`).
- **Own photos**: `POST /api/owned?photos=<card id>`, up to 10 a card, shrunk to 1600 pixels in the browser.
- **Model value** (`site/collection-math.js`): the ranker's price for the player's base 1st Bowman Chrome auto, times what that
  parallel usually sells for against a base (`TIMES`, from Prospect Pulse; `LIKE` covers parallels with no rate yet). *Update color rates* on `/ranker`
  works out rates per year and release from CompSniper sold listings (`measure`, kept in doc `ranker/rates`), and those win (`timesFor`). Pitchers and
  big leaguers have no model value, so the list's market value shows instead. New players trigger a fresh stats pull
  (`site/ranker-pull.js`).
- **Sales.** eBay sales come from the `/consign` connection; CollX sales from its sorter, when one of the owner's own is saved with the
  card's name. A sale that clearly names one card takes one copy off by itself (first bought goes first), with a *Put it back*
  button. Anything less clear is asked about. A cancelled eBay order puts the card back.
- **Purchases** (`functions/_lib/buys.js`). eBay ones come from the account's own orders, through the same connection (GetOrders as the
  buyer, 90 days back at most), and each listing is read once for its category, player and photos. A single card is added by itself;
  lots, sets and boxes are asked about, and so are cards bought before the list was first loaded. The cost is price, shipping and tax,
  shared over an order by price. CollX has no connection, so *Connect CollX* makes a small Google Apps Script for the Gmail that gets
  CollX's order confirmations; it posts them to `/api/buys` with a key that can only add purchases. Up to 4 photos a card are
  copied to this site, since eBay drops them after a sale. A card that is on the list too isn't added twice.

## Card photos (part of `/collection`)
- **In.** Photograph cards in the iPhone's Camera app (front, back, front, back), tap *Add photos*, pick them all. The page puts
  camera files in number order, pairs them, trims each to the card when the background is plain, and saves them at 1,600 px.
  *Where it is* is free text, like `Box 3`, for the whole batch.
- **Out.** Search, open a card, *Save to phone* (the iPhone share sheet, then *Save Images*). They become the newest photos on
  the phone, ready for the eBay app or Card Dealer Pro's *upload from your phone*. *Select* does up to 25 cards, in tapped order.
- **Identifying.** After an upload each card's front goes to eBay's image search (`functions/_lib/cardmatch.js`, same eBay keys, free) and
  the wording most of the look-alike listings share becomes its suggested name. With the secret `ANTHROPIC_API_KEY` set, Claude
  Haiku then reads the front and back, with those listings as a hint (`functions/_lib/cardread.js`, one request a card, owner only).
  Suggestions wait under *To check*: agree, pick another listing's name, or type one. A name the owner typed or agreed with is
  never replaced unless they tap *Identify again*.
- **Should I grade it?** Looks the card up through `/api/grade` (the exact PSA card, 2 or 3 CompSniper requests) and makes the call
  with the same maths as `/grade` (`site/grade-math.js`). No raw or PSA 10 sales: no call. Pop reports under 20 cards aren't used
  for the odds. When the priced card looks like a different parallel it asks first, and makes no call until that's settled. *Worth grading* lists the cards that came out as Grade.
- **One record a card.** Everything is in table `owned`; `stageOf` in `collection-math.js` says where a card is in its life. Views:
  `#tolist`, `#listed`, `#keeping`, `#sold`, `#check` (to name), `#bowman`. The old library's table `card_photos` is copied over once,
  by itself, the first time the owner opens a page that needs it (`bringPhotos`). Its rows stay, marked `moved`.
- **Same card twice.** A photographed card that matches one already on the list is asked about; joining moves its photos there.
- **Grade answers** are saved on the card, from here or from `/grade`. `/grade` entries for other cards are in doc `grade/saved`.
- **Storage.** `owned_thumbs` in D1 holds the small pictures; the photos go to KV (`PHOTOS`: on Cloudflare's free plan
  1 GB and 1,000 uploads a day, so about 500 cards a day). Bind an R2 bucket as `CARD_PHOTOS` (10 GB free) and new photos go
  there instead; older ones keep working. A photo's address is a long random id, like the binder photos.

## Sign-in safety and spending limits (`/security`, owner only)
- **Tries.** One address gets 10 in 15 minutes. After 100 failed tries on the whole site in an hour, the owner password only
  works on a device that has signed in as owner before (a signed cookie); friends' codes keep working.
- **Two-step sign-in** (optional): the owner password plus a 6-digit authenticator code. Lost the phone? Set `OWNER_2FA`
  to `off` in Cloudflare, sign in, and set it up again.
- **Sign out everywhere** ends every owner sign-in. Changing `ADMIN_PASSWORD` ends everyone's.
- Sign-ins are signed with a random key made on first use (D1 doc `auth/key`) plus the password. Older ones, signed with
  the password alone, are accepted until they run out (`OLD_UNTIL` in `functions/_lib/auth.js`).
- **Paid lookups.** The owner has no limit; friends get 50 a day each and all guest codes share 100, taken before the request
  is sent. eBay searches are free but capped by eBay, so friends and guests have a daily limit there too (`ebayuse.js`).
- `site/_headers` sets a content policy: a new outside script, font or API host has to be added there.

## Duplicates, parallels and TCDB (`/heritage`, Extras tab)
- **Versions.** Every copy is Base or a named parallel (Chrome, Black Border, Flip Stock…). Each binder record keeps
  `bv` (the version in the pocket, only when it differs from the checklist's own `parallel` column) and `ex`
  (`{card: {version: copies}}`, every copy kept outside the binder; `""` is base). The old `qty` copy count is folded
  into `ex` the first time the owner opens that binder.
- **Adding cards.** Quick add has a Version box (Base by default). A card not in the binder goes in the pocket; another
  copy of a version you already have goes to **Duplicates**; any other version goes to **Parallels** and never counts as
  a duplicate of the base card. A card's dialog shows every copy with −/+, *Put in binder* (swap versions) and *In the pocket*.
- **Extras tab.** Lists Duplicates and Parallels for the open binder, with Copy duplicates and CSV downloads.
- **TCDB.** tcdb.com has no API and no file import (its owner has refused CSV import), so *Send to TCDB* lists, per TCDB
  set (base, High Number for 720/725-card years, and each parallel as `<set> - <version>`), the numbers to tick in
  *Update your collection…*, quantities, and the Trade list (duplicates). *CSV, every binder* gathers all binders.

## Recently added (`/api/recent`)
Each time a card is added to a binder, `/api/collection` notes the year, number and time in doc `binder/added`
(last 60; removing a card takes it off). The Heritage home shows the newest 12.

## Adding a year
Add `site/sets/<year>.js` and its photo sheets, then add the year to `READY` in `site/heritage.html`.

## For Sale (`/shop`)

Filters: sport (eBay's own Sport item specific, read in `sellerSports`, with the title as a fallback), New this week /
Graded / Autos / Numbered / Rookies (read from the title and condition), price range, and Show more (48 at a time).
*Recently sold* at the bottom lists the last 12 eBay sales the /consign sync has recorded (title, price, date).

Public page for Instagram followers: everything live in the eBay account, as a cream-and-navy grid with
search, Auctions / Buy It Now and sort. Each card opens the eBay listing. Linked first on the homepage.
`/api/shop` reads eBay's Browse API (Sports Mem, Cards & Fan Shop, one seller) and keeps the list for
10 minutes. After that, visitors still get the saved list at once while it refreshes, and the page swaps in the new one;
if eBay is down it shows the last good list.

**Buy on CollX.** A green bar at the top asks buyers to use CollX for batch deals and lower fees. Tapping it
switches every card link (and the store button) to CollX for that visit; eBay stays the default. CollX has no way
for the site to look up a single card, so a card opens the CollX store's For sale list (by sport for baseball and
basketball), not that card's own page.

**Featured cards.** Signed in as the owner (same sign-in as `/consign`), open `/shop` and tap *Edit featured*,
then tap cards in the list to add or remove them (up to 12) and use the arrows to reorder. *Save* shows them at
once in a Featured row at the top of `/shop` and above *Just listed* on the homepage. Cards that sell or end drop
out by themselves. Stored in D1 (`shop/featured`).

**Sport, player and shipping** come from each full listing (Browse `getItemByLegacyId`, 36 a refresh), kept in the saved
record `shop/details` and read again every two days, so a refresh only asks about new cards. A card eBay doesn't answer for falls
back to its title. The player is what makes *N more <player>* under a card.

Whose listings: set `EBAY_SELLER` (the eBay user name, not the store name) in Cloudflare, or leave it out
and the site looks up the account connected on `/consign` once and remembers it.

## Auction Watch (`/auctions`)

Live eBay listings (Sports Trading Card Singles) from plain filter boxes: player (several, with commas), team,
sport, set, year, parallel (or any numbered), 1st Bowman, auto, graded, grader, rookie, auction or Buy It Now,
words to leave out, max price. Titles with a misspelled player name or card word get a red tag. *Comps* shows the same card's live
asks across parallels and links to eBay's sold results. Open to the owner and to friends signed in with
their code. Needs `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` (a Production keyset from developer.ebay.com).
eBay's API shows live listings only, not sold prices.

**Sleepers** (the second tab) finds listings a normal search misses because the seller got the title wrong
(`functions/_lib/sleepers.js`, spelling rules in `functions/_lib/typos.js`). For each player (up to 3) it runs
about 6 to 8 Browse API searches side by side, and keeps only listings that really have a slip, each tagged:
- **Name misspelled:** one part of the name spelled right and ~30 likely misspellings of the other OR'd in one search
  (`young (micheal, michal, mikhael, ...)`), plus the name run together (`michaelyoung`).
- **eBay's own misspellings:** Player/Athlete values eBay lists for the last name that are a letter or two off.
- **Player name not in title:** Player/Athlete item specific is the player, the title doesn't say so.
- **Auto not in title:** marked Autographed = Yes, but no auto/signed word in the title.
- **Card words misspelled:** hobby words in *Title words* (Bowman, Chrome, Refractor...) as `bowmen`, `refactor`...

A near-miss name that belongs to another real player (Jaison Chourio for Jackson Chourio) is not a misspelling:
`functions/_lib/players.js` asks MLB's public player search. It covers baseball only.

A first visit opens on 1st Bowman autos with bids. Opening the page can reuse the same search from the last 90 seconds;
pressing *Search* always reads eBay. Sold prices are kept three days, shared by listings of the same card and grade.

**Net** (Narrow / Broad, both tabs). Broad ORs each player name and card word with its likeliest misspellings in the
same search, and Sleepers tries ~30 misspellings, eBay names two letters off and misspelled card words. Narrow
keeps only titles with every word spelled right, and Sleepers tries the likeliest dozen.

**Scores** (`functions/_lib/fit.js`), 0 to 100 on every listing, each with a sort:
- **Glove Score**, how big the card is: Rookie/1st 25, Auto 30, Patch 30 (relic/jersey 20), memorabilia kind
  (game worn/used +15, player worn/game issued +7, event worn or unstated "napkin" +0), numbered (1/1 or /5 25,
  /25 20, /99 15, other 10; unnumbered parallel 5), gem mint grade 10 (other grade 4). Rookie patch auto game worn = 100.
  Autos: on-card 35, not said 30, sticker 22, cut 20. On-card vs sticker comes from eBay's *Autograph Format* item
  specific when the search can read it (up to two extra searches, only when that specific exists and the page has
  autos), else title words ("on card", "hard signed", "sticker"), else what the set is known for (Bowman Chrome
  prospect/1st and Topps Chrome rookie autos on-card; Prizm, Select, Optic, Mosaic, Donruss mostly stickers).
- **Fit**, how well the title matches the boxes: player 45, card words 40, auto 15, minus 30 for lots/reprints/customs.

Results are kept 3 minutes per set of boxes. Browse API allows 5,000 calls a day by default, so that's
hundreds of Sleepers runs. Tests: `node --test tests/*.test.js` (eBay is faked, no keys needed).
After editing a script that pages import, run `STAMP=1 node --test tests/versions.test.js` so browsers don't keep the old one.


**Guest codes** (owner: *Guest codes* button on `/auctions`). For friends who don't consign: an 8-character code that
signs in at `/signin` or `/auctions` and opens Auction Watch and Grade or skip, never a consignment page. Table `aw_guests`;
*New code* or *Remove* signs that guest out everywhere. *Friends without consignment* (id `shared`) is one code for any
number of people. All guest codes share one pool of lookups a day.

## Consignments (`/consign`, friends at `/c/<link>`)

Owner-only tracker for cards consigned by friends, plus a private page for each friend.
Nothing on the public site links to it.

- **Linking cards to a friend.** Each friend has a short code (like `JAKE`). Put it in eBay's
  *Custom label (SKU)*, alone or at the start (`JAKE-014`), and the listing links to them on the
  next check. Listings without a code show under *Not linked yet*: tick them, pick a friend, Link.
  Cards for CollX or not listed yet can be added by hand (one title per line).
- **Sales.** eBay sales fill in the sale price (item price, not shipping) and eBay's
  `totalMarketplaceFee` (shared across items in a multi-card order). Promoted-listing fees aren't
  in that number; edit the card to adjust. CollX or in-person sales: tap *Sold* and enter what you received.
- **Your cut.** Taken from what's left after platform fees, with the tier set by the sale price:
  under $50 25% (at least $1.50), $50–$249.99 20%, $250–$999.99 15%, $1,000 and up 10%
  (`TIERS` in `functions/_lib/consign.js`). A friend or a single card can be set to a flat % instead.
  Cards sold before the tiers keep the rate they sold under.
- **Taxes.** The *Taxes* tab shows a year's consigned sales, fees, friends' share, your income and the
  payments sent, and downloads them as a CSV.
- **Payouts.** Friend's share = (sale − fees) − your cut. *Paid* records
  a Venmo payment; it marks their sold cards paid, oldest first, as far as the amount goes.
- **Private links.** `/c/<random code>`: view only (accepting the agreement takes the friend's sign-in code), not indexed, no referrer. *Settings → New private link*
  retires the old one.
- **Friend sign-in codes.** Each friend also gets an 8-character code (like `K7QM-3XPA`), shown on their card.
  *Copy sign-in* copies a message with `/signin` and the code. Signed in, a friend can use Auction Watch and
  see only their own cards and payments. *Settings → New sign-in code* retires the old code and signs them out.
- **eBay checks** run when you open `/consign` (every 3 minutes at most) or a friend opens their
  page (every 10 minutes at most), and on *Check now*.

### eBay sign-in (one time)

The sync reads your own listings (Trading API `GetMyeBaySelling`) and orders (Fulfillment API),
which need your eBay sign-in, not just the app keys.

1. developer.ebay.com → *Application Keys* → your **Production** keyset → *User Tokens* →
   *Get a Token from eBay via Your Application* → *Add eBay Redirect URL*.
2. Set *Your auth accepted URL* to `https://<your site address>/api/consign/ebay-callback` (the address you sign in on; update it if the domain changes)
   (and a privacy policy URL, e.g. the homepage). Save, and copy the **RuName** it shows.
3. Cloudflare Pages → *Settings → Variables and Secrets*: add `EBAY_RUNAME` = that RuName. Redeploy.
4. Open `/consign` → *Connect eBay* → sign in and agree. The sign-in renews itself for about 18 months.

### eBay's June 2027 switch-off

eBay ends every Trading API call on or before June 30, 2027. What used it, and what replaces it:

| Was | Now | Needs |
|---|---|---|
| `GetItem` (category, player, photos of a listing) | Browse API (`functions/_lib/listing.js`); `GetItem` only for listings Browse doesn't know | nothing |
| `GetUser` (the account's user name) | asked for once and kept (doc `shop/seller`) | nothing |
| `GetMyeBaySelling` (live listings) | GraphQL `sellerListingSearch` (`functions/_lib/ebaynew.js`) | `sell.listing.read` |
| `GetOrders` as the buyer (purchases) | GraphQL `buyerOrders` (same file) | `buy.order.read` |

The last two need *Update sign-in* on `/consign` once. Until June 30 the old calls stay in charge and the new ones are only compared
with them (once a day when they agree, hourly when not); `/consign` shows the result. If an old call fails, its replacement steps in, but only
if it has matched before. From June 30 the replacements are asked first. If eBay refuses a permission, `/consign` offers a smaller set.
The new purchases call gives no card title: a new purchase is named from its listing, or as *eBay item <number>* when eBay no longer shows it.

The token is kept in the D1 database, never in this repo.
