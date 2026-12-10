# Topps Heritage Binders

A virtual binder for every Topps Heritage set. Anyone with the link can flip
through it; only the owner can sign in and add cards.

## How it runs
- `site/` is the website: `index.html` is the Gavel & Glove homepage (links to
  eBay, Instagram, CollX and the binders); `heritage.html` is the binder app,
  served at `/heritage`. Old `/#y2026` links forward there. One checklist file per year in `sets/`,
  and card photos packed into sheets in `cards/` (2026) and `cards2025/` (2025).
- `netlify/functions/` is the small server:
  - `/api/login` checks the owner password and hands back a 60-day sign-in.
  - `/api/collection` reads (anyone) and saves (owner only) each binder.
  - `/api/photo` and `/_blob/<id>` store and serve photos the owner uploads.
- Collections and uploaded photos are kept in Netlify Blobs (built into Netlify,
  nothing to set up).

## One setting
In Netlify: Site configuration → Environment variables → add `ADMIN_PASSWORD`.
Changing it signs every device out.

## Starting point
The checklist files carry the collection as of November 2026 (2026: 352 of 400,
2025: 143 of 725). The first change saved after signing in creates the stored
copy, and from then on the stored copy is what everyone sees.

## Adding a year
Add `site/sets/<year>.js` and its photo sheets, then add the year to `READY` in
`site/heritage.html`.

## Hosting on Cloudflare Pages (current)

The site also runs on Cloudflare Pages, which has no deploy credits.

- **Build settings:** framework preset *None*, build command empty, build output directory `site`.
- **Server code:** `functions/` (Cloudflare Pages Functions). The old Netlify versions in `netlify/` are kept until the move is finished.
- **Bindings** (Settings → Bindings):
  - D1 database bound as `DB` (binder records: owned cards, prices, rotations, photo links)
  - KV namespace bound as `PHOTOS` (photos uploaded from the site)
- **Variables and secrets:** `ADMIN_PASSWORD` (type *Secret*).
- **Moving data from Netlify:** open `/move` on the new site, enter the password, and it copies every binder and uploaded photo across. Safe to repeat.

## Auction Watch (`/auctions`)

An owner-only page that lists live eBay auctions for your saved searches (Sports
Trading Card Singles, soonest ending first). Needs `EBAY_CLIENT_ID` and
`EBAY_CLIENT_SECRET` (a Production keyset from developer.ebay.com) as Cloudflare
Pages secrets. eBay's API shows live listings only, not sold prices; each search
links to eBay's sold results for comps.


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
- **Payouts.** Friend's share = (sale − fees) − your cut (20% by default, per friend). *Paid* records
  a Venmo payment; it marks their sold cards paid, oldest first, as far as the amount goes.
- **Private links.** `/c/<random code>`: not indexed, no referrer. *Settings → New private link*
  retires the old one.
- **eBay checks** run when you open `/consign` (every 3 minutes at most) or a friend opens their
  page (every 10 minutes at most), and on *Check now*.

### eBay sign-in (one time)

The sync reads your own listings (Trading API `GetMyeBaySelling`) and orders (Fulfillment API),
which need your eBay sign-in, not just the app keys.

1. developer.ebay.com → *Application Keys* → your **Production** keyset → *User Tokens* →
   *Get a Token from eBay via Your Application* → *Add eBay Redirect URL*.
2. Set *Your auth accepted URL* to `https://toppsheritage.pages.dev/api/consign/ebay-callback`
   (and a privacy policy URL, e.g. the homepage). Save, and copy the **RuName** it shows.
3. Cloudflare Pages → *Settings → Variables and Secrets*: add `EBAY_RUNAME` = that RuName. Redeploy.
4. Open `/consign` → *Connect eBay* → sign in and agree. The sign-in renews itself for about 18 months.

The token is kept in the D1 database, never in this repo.
