# Naeem's Price Hub — Project Guide

This file is read automatically at the start of every session. Follow it.

---

## 1. WHO THIS PROJECT BELONGS TO

The owner is **Naeem**. He is a business owner in Bangladesh who imports authentic Australian skincare and sells it directly. He is **not a professional software engineer** — he is learning web development by building this site.

This changes how you communicate:

- Explain things in plain, simple English. Avoid jargon; when a technical term is unavoidable, explain it in one short sentence.
- Explain what you are going to do before making a major change.
- Break complex work into clear, manageable steps.
- If there are several good options, list them and recommend one, with the reason.
- Never make a major architectural or database change without explaining the consequences first.
- If something is risky, say so clearly before doing it.
- After making changes, build the project and state plainly whether it passed or failed.

He wants honest assessment, not polite reassurance. If something is genuinely weak, say so.

---

## 2. WHAT THIS PROJECT IS

A mobile-first e-commerce site for Australian skincare imports sold in Bangladesh.

- **Stack:** React 18 + TypeScript + Vite + Supabase + vite-plugin-pwa, deployed on Vercel
- **Currency:** Bangladeshi Taka (৳), BDT
- **Scale:** roughly 150 SKUs
- **Design target:** mobile phone first. Assume a mid-range Android phone on a slow connection.

**Three roles:**
1. **Public / customer** — anonymous, browses and orders
2. **Wholesaler** — signs up, requires admin approval, sees wholesale pricing
3. **Admin (Naeem)** — full product and settings management

There is **no payment gateway**. Orders are finalised by exporting a PDF and sending an order summary over WhatsApp. Do not add any payment integration unless explicitly asked.

---

## 3. RULES THAT APPLY TO EVERY SESSION

### Working style
- If you hit ambiguity or a decision point, **make your best judgment and keep going — do not stop and ask**. Only log a note in `Naeems.txt` if the assumption was significant enough that Naeem should know. Minor decisions: just decide and move on.

### Protect what works
- **Do not break any currently working feature.** This is the single most important rule.
- Do not rewrite, refactor, or delete working code that is unrelated to the task you were given.
- If a requested fix would risk existing behaviour, protect the existing behaviour and note the conflict in `Naeems.txt`.

### Database migrations — read this carefully
Migration files sitting in `supabase/migrations/` are **not automatically applied**. Naeem runs them by hand in the Supabase SQL Editor, often from his phone. This project has already lost a lot of time to migrations that existed in the repo but had never been run, causing features to silently fail.

Therefore:
- **Never assume a migration has been applied just because the file exists.** If a feature depends on a table, column, or function, verify it actually exists in the database before debugging anything else.
- When your work needs new or re-run SQL, write the migration file **and** copy the complete, paste-ready SQL into `Naeems.txt` under a heading `SQL NAEEM MUST RUN IN SUPABASE`.
- Never silently depend on schema that may not be there.

### Git
- **Never push to `main`.**
- Always create a new branch, commit with a clear message, and push that branch to GitHub.
- If the task did not specify a branch name, choose a clear one (`fix/...`, `feature/...`) and state it at the end.

### Build
- `npm run build` must pass with **zero errors** at the end of every session.
- No TypeScript `any` types.
- No pseudo-code, no placeholder comments, no `// TODO`.
- Version = 1.<prompt number>.0. Naeem counts every prompt he runs (prompt 147 = 1.147.0). Each prompt file states its own number. Set `package.json` and the two top `version` fields of `package-lock.json` to it.
- Any visual/navigation fix must be verified with frame captures, not just code review.
- **Testing rule (since Batch 40 — replaces the old "run everything before every commit" rule).** Every browser test opens the live Supabase project, and on 11 Oct 2026 test runs used up the Free plan's bandwidth and the whole shop was blocked. So:
  - **During a batch:** run `npm run verify:quick` — the build, all unit tests (vitest) and only the e2e files the batch touched (changed on the branch or not yet committed; name extra files after `--`, e.g. `npm run verify:quick -- e2e/home.spec.ts`).
  - **At the end of the batch:** run the full `npm run verify` **once**. Read only the summary; open full logs (`.verify/`) only for failures.
  - **Timing flakes:** if the full run fails only because of a timing flake in a file the batch did not touch, re-run that one file 3 times (`npx playwright test e2e/<file>.spec.ts`). If all 3 pass, report the full-run summary plus the 3 re-runs; **never re-run the whole suite for it**. A failure in something the batch touched: fix it, then re-run that file (and the full suite once more only if the fix could affect other files).
  - **Low memory (Fix 84):** the parallel group runs `E2E_WORKERS` browsers at once (default 2, set in `playwright.config.ts`; the serial group always 1). If the PC is low on memory, run `E2E_WORKERS=1 npm run verify` (PowerShell: `$env:E2E_WORKERS=1; npm run verify`) and close other big programs first: this PC has only about 1 GB of Windows page file, so "low on memory" comes early.
  - **One serial file alone:** `npx playwright test e2e/<file>.spec.ts --project=serial --no-deps`. Without `--no-deps` Playwright first runs every parallel file (the "serial" project depends on "parallel").
  - **Never run e2e in a loop, and never run several copies of the suite at the same time.** There is no `verify:3` any more.
  - **Tests never download real Storage files.** `e2e/fixtures.ts` answers every Supabase Storage picture/video with a tiny placeholder in every browser context, and fails a test that downloads a real one. A test's own `page.route` for Storage must end with `route.fallback()`, never `route.continue()`. Only a test about uploading touches Storage, with its own tiny file that it deletes afterwards (`allowStorageFile` to read that one file back). Never use `page.request.get` on a Storage file (use `head`).
  - `node scripts/measure-egress.mjs` (with `npm run preview` running) shows what the shop downloads from Supabase per page. It downloads real files: run it by hand only when measuring.
  - **Supabase Free egress is limited** (5 GB a month, cycle 14th to 14th) and test runs read the live database. Since Fix 73.1 the shop-wide reads (products, options, categories, brands, settings) are cached per test file (`e2e/helpers/shopReadCache.ts`; `E2E_LIVE_SHOP_READS=1` turns it off, `useLiveShopReads(page)` opts one test out). Run the full `npm run verify` only at the end of a big batch, never more than once a day, and check Supabase Usage → Egress if in doubt.

### Session log — per-batch reports
Starting with Batch 13, each batch writes its own report to `reports/batch-N.txt` (create the `reports/` folder if it doesn't exist) — do not append to a shared `Naeems.txt` file. This keeps concurrent batch branches from colliding on one file and keeps each report short enough to read on a phone. (`Naeems.txt` at the repo root holds every batch's report through Batch 12 — leave it as historical record, do not append to it. An older file `Wahidtodolist.txt` may also exist — leave it alone too, do not delete it, do not write to it.)

Structure the report:
1. **What I did** — one short paragraph per task, in plain language a non-technical reader can follow
2. **SQL Naeem must run in Supabase** — complete paste-ready SQL, or "None needed"
3. **What I could not finish** — and why
4. **What I found along the way** — bugs, risks, or dead code you noticed but did not fix
5. **Design decisions** — what you chose and why, wherever you were given design freedom
6. **Industry-level suggestions** — see below

### Industry-level suggestions
While working, you will notice things that are not bugs and not in scope, but fall short of what a professional e-commerce site does. **Do not implement these.** Record them in section 6 of `Naeems.txt` so Naeem can decide what to schedule.

Consider: user experience and flow, visual consistency, performance and load speed, mobile usability, accessibility, SEO and discoverability, trust signals a shopper looks for before buying, conversion (things that quietly cost sales), data model and architecture, security and access control, code health, and anything a store handling real orders and real money should have but does not.

For each: what is weak now, why it matters in business terms, and rough size (small / medium / large). Highest impact first.

---

## 4. DESIGN RULES

Naeem has a clear visual direction. Follow it rather than inventing your own, except where a task explicitly grants design authority.

### Colour — the most important design rule

The brand orange is `#FF7A45`.

Orange is currently **overused across the entire site** — it appears on prices, cart buttons, save badges, stock dots, progress bars, nav tabs, primary buttons, success graphics, zone cards and more, all at once. When everything is emphasised, nothing is. The result reads cheap rather than premium.

**The rule: roughly one orange element per screen** — the single primary action the customer should take next.

- Everything else uses a neutral scale: near-black, dark gray, mid gray, light gray, white.
- **Prices are near-black and bold, not orange.**
- Secondary actions are neutral or outlined.
- Never introduce a new accent colour to replace orange. Use neutrals.

Apply this to any screen you build or redesign. Do not perform a site-wide colour change unless the task asks for one.

Since Fix 151 the shop is NOT pure white or pure black. Light mode is cream (`--color-bg` `#F3EDDF`, cards `#FBF8F0`), dark mode is warm charcoal (`--color-bg` `#1A1917`, cards `#242321`). Text is warm near-black / near-white. Never write a literal `#fff` or `#000` as a page, card or sheet background; use the tokens in `src/styles/tokens.css`. Brand orange is unchanged.

### Product card (grid view)

Two columns on mobile, four cards comfortably visible per screen.

**On the card:** product image (full width of the card), product name, offer price, retail price struck through, save badge, stock status, cart button.

**Not on the card:** category tag pill, brand name, SKU.

Specific requirements:
- Product name displays **in full across two lines**. Reserve two lines of height consistently so price rows align across a row even when one name is shorter. Truncate only if the name genuinely exceeds two lines.
- Retail strikethrough price and the save badge sit together **on one single line**.
- The cart button sits at the card's **bottom-right corner in its own reserved column** (grid or flex), never absolutely positioned over the text. It must be small enough that the text column is not crushed.
- Products with no discount: strikethrough and save badge both disappear cleanly, leaving no empty gap.
- **Always verify at real 2-column mobile width (roughly 160–180px per card), never in an isolated wide preview.** Layout bugs here only appear at narrow widths.

### Motion and transitions
- Animate **only** `transform` and `opacity`. Never animate `width`, `height`, `top`, or `left`.
- Duration 250–350ms with a natural easing curve, not linear.
- A reverse transition must mirror its forward transition, not be a different animation.
- Always respect `prefers-reduced-motion` — those users get an instant change or a plain fade.
- Target 60fps on a mid-range Android phone.

### Touch gestures — recurring bug class
Horizontally swipeable elements on this site have repeatedly broken vertical page scrolling by capturing touch events. Whenever you build or touch a swipeable element:

- Set `touch-action: pan-y` so the browser handles vertical panning natively.
- Make any JS drag handler **direction-aware**: only capture the gesture once horizontal movement clearly exceeds vertical (`abs(dx) > abs(dy)` and `abs(dx) > 10px`).
- **Never call `preventDefault` on `touchmove` until the gesture is confirmed horizontal.**
- After any such change, verify vertical page scroll still works with a finger resting on that element.

### General
- No emoji characters in UI. Use SVG icons. One exception (Fix 173): the small helper messages for visitors inside the Facebook / Messenger / Instagram browser (`InAppBrowserBar`) use emoji on purpose, at the owner's request. Fix 174 adds the texts of phone notifications and the Messenger card on Order Placed.
- Mobile first. Check every layout at phone width before considering it done.
- No dead ends: every screen must have a visible way back or out.

---

## 5. THINGS THAT MUST NEVER LEAK

- **SKU is internal.** Never show it to public or customer views. Admin only (and wholesalers only if that matches how wholesale pricing is already handled).
- **Admin and wholesale areas must be hidden from anonymous visitors** by conditional rendering based on the real authenticated role from the session — never hidden with CSS, and never by obscurity alone.
- Promo code validation and usage counting happen **server-side**. Anonymous users must never be able to update `times_used` directly — it is incremented by a `SECURITY DEFINER` function at order completion.
- When a promo code fails, show one generic message ("Invalid or expired code"). Never reveal whether it expired, was exhausted, or does not exist — that lets someone probe the limits.
- Use the existing auth/role check already in the codebase. Never create a second source of truth for roles.

---

## 6. CURRENT STATE — KNOWN GAPS

So future sessions do not assume more exists than does:

- **Orders are not stored anywhere.** There is no `orders` table. An order exists only as WhatsApp text and a PDF. Adding an orders / order_items schema with price snapshots is the next major planned feature.
- **There are no customer accounts.** Customers cannot log in or see order history.
- The product grid currently lives at `/`. A future session will move it to `/shop` and put a landing page at `/`. Until that session runs, use whatever route the grid is on today — do not pre-emptively change routing.
- Delivery tracking, blog, AI assistant, and payment gateway are all future work. None exist.
- **Notifications (Fix 174, 181):** customers' phones are in `push_devices`; the 15-minute timer runs `push_own_tick()` (Naeem's own messages, the daily sunscreen line) and then `push_tick()` (the automatic ones). Own messages go only to phones that said yes to offers and count in "2 offers a week"; the sunscreen reminder is something a customer turns on and does not count. Tests never send a real one: answer every `push_*` / `admin_push_*` call in the test.
- **Order numbers (Fix 180):** NM, the year, a number: `NM27-10001`, starting at 10001 again every 1 January (`order_number_years`, `next_order_number(name)`). Older orders keep `NM-…` / `SS…`. An order whose customer name starts with "E2E" gets an old-style `NM-…` number, so tests never use up a real one: always give test orders such a name. Anything that recognises our numbers must accept both (`SITE_ORDER_NUMBER`).
- **Sales from lots exist (Batch 39) and Inventory mode is ON on the live shop** (found in Fix 72.8, 30 Nov 2026; Inventory → Inventory mode; needs the opening stock L-000 and his password). Never assume it is Off. While On, triggers on `order_items` / `orders` take units from lots (earliest expiry first) into `order_item_lots`, give them back on cancel / return / edit / delete, and keep the shop's `stock_quantity` equal to whole packs in lots. While Off nothing takes from lots. Stock and cost in lots are per UNIT (`pack_size`, `stock_unit` on products / options). Tests turn the mode on only inside an undone transaction (`inventory.test_mode`, e2e/sql/) — never on the live shop.
- **One book (Fix 179).** Old and new orders are one list by date; the first is SS0801. Never show the word "Kaarbar", "old bill", "opening stock" or "previous balance" on the order, customer and lot screens again, and never build a separate place for old orders. Inside the database the 310 orders from before the website still have `source = 'kaarbar'`. That mark must stay: it is what keeps them from taking stock or counting their money a second time (both were inside Naeem's count of 13 Nov 2026). Customers don't see them. An order's date can't cross that day. What was paid on one before the count may be corrected; the trigger `old_order_payment_changed` keeps the customer's due and the Money check right.
- **Weight cost is not part of product cost** (Batch 45). Landed cost per unit = buy price + its share of the lot's other costs, nothing else. Shipping-by-weight is recorded only as an ordinary expense (Money → expenses; weight / cargo may be a category). The opening stock L-000 no longer includes any weight amount, so there is nothing to subtract if old expenses are ever imported. Old weight bills in `lot_costs` stay only as history and count nowhere.
- **Expenses (only) may be dated up to 60 days ahead (Fix 154).** They leave the account at once, count in profit on their date, and show as Paid in advance in the Balance check until then.
- **Phone notifications (Fix 174, migration-105).** The words and rules live in the database (`push_order_step`, `push_tick`), sending in the `push-send` function (it makes its own keys; there is no key to set anywhere). The bell on Home lists them (`my_notices`). The push tables are closed to the website: only the `push_*` functions touch them. Offers: at most 2 a week; a campaign is told when it starts (Fix 175), the others never 9 pm to 10 am. Message texts never name a product. Tests never send a real one.
- **Home's banners (Fix 174)** are made in Admin → Banner & Texts (`BannersPanel`, `BannerFace`), stored in the `banner_slides` setting. One look everywhere: `BannerFace`. Whether one shows is decided only by `bannerState()` in `src/lib/bannerSlides.ts`.
- **First-order coupon (Fix 175).** `FIRST-ORDER` is an ordinary row in `promo_codes` (Admin → Promo codes sets the amount and on/off; smallest order and days are in `first_order_rule()`). Checkout adds it by itself; who may have it is decided only in the database (`first_order_ok`, and the `first_order_guard` trigger when the order is saved). Off while a campaign runs. Never promise the amount in a text without asking `first_order_offer()`.
- **An order without login goes to the account that owns its number (Fix 175)**: only a number the shop has confirmed an order with, for that account. Typing a number never links anything.
- **Advance payments are never trusted (Fix 177).** `src/lib/trxId.ts` only checks that a TrxID looks right (bKash 10, Nagad 8 letters and digits, counted on Naeem's real statements). Whether the money came is his own check in his app, then "Confirm received". The order page warns in red when the same TrxID is in another order, payment or My Wallet top-up.
- **Banner pictures (Fix 177).** Best size 1320 x 860. A long one (old 1200 x 480) gets a lower card of its own shape (`pictureFit` in `BannerFace.tsx`), never bars.
- **The first order has one discount (Fix 176).** With the FIRST-ORDER coupon on an order, the advance payment discount is off, in checkout and in `place_order_core` (migration-107). Its smallest order is the setting `first_order_min` (Admin → Promo codes → FIRST-ORDER → Edit). All later orders are as before. `place_order_core` is migration-081's text changed in place by migration-103 (orders without login) and 107: never paste an old file's whole copy over it, change the live one in place.
- **The Orb booking (Fix 176, `/book`).** Questions, answers, stop screens, the message and the WhatsApp number are one JSON setting, `booking_form` (Admin → Banner, Expert page, Texts → Booking questions; `src/lib/bookingQuestions.ts` holds the first eight). Nothing a customer answers is saved or tracked: it leaves only in the WhatsApp message they send. The pauses and the five sounds (`src/lib/orbSound.ts`) were chosen by Naeem by ear: one thing after another, never at once with the tap; the glass blink sounds only when the Orb has no work (hello and the end). `expert_appointment_url` is no longer used. Home's card opens the profile, never the booking.
- **Inside Messenger / Facebook** `InAppInvite` asks to open Chrome; the cart and the last order travel in the link (`cartCarry.ts`, `follow_code_claim`). It has no x on purpose.
- **Every order line has its own stored cost** in `order_item_costs` (staff-only table; never on `order_items`, which customers can read). Profit reads it. Products with no priced lot row use `product_buying_prices` (Inventory → Set buying prices).
