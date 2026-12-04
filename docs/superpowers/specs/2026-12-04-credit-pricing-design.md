# Credit pricing: 1 credit = 1 cent, charged per component

Date: 2026-12-04. Status: approved by Ryan, built in this PR.

## Intent

Today a customer buys run credits at 5 EUR each and every sourcing run costs one credit, whatever
the size of the board. A run costs us about 0.40 USD of Keenable queries per BOM line
(`sourcer-backend/README.md`, Cost), so the 73-line demo board costs about 30 USD and sells for
5 EUR. The part risk analysis (up to 0.40 USD of Keenable plus inference) is free.

Credits become a small unit, 1 credit = 1 cent, so that each paid action can carry its own price
and a customer pays for the components they have searched.

## Prices

| Action | Credits |
|---|---|
| Component search: one BOM line sourced in a run | 50 |
| Component answered from the line cache (sourced at most 24 h ago) | 5 |
| Part risk analysis | 50 |

Credits are sold at 1 cent each, in packs of 500, 2,000, 5,000 and 10,000 (5, 20, 50, 100 EUR).
No volume bonus.

## Goals

- A run is charged by its number of lines, in the module, in the transaction that queues it.
- A part risk analysis is charged before the agent starts.
- Nobody loses credits they already have.

## Non-goals

- No volume discounts, subscriptions or per-supplier prices.
- No charge by measured cost (`run.cost_usd`): the price of a run is known before it starts.
- No refund for single lines that find no offer: the queries were paid for.

## Anti-goals

- A run or analysis that starts without enough credits.
- A charge or refund that can be booked twice.

## Approaches

1. **Flat price per line, charged when the run is queued, cache discount as a refund (chosen).**
   The customer sees the price before the run; one debit per run keeps the existing `run:<id>`
   event; the worker's `plan_cache` gives 45 back per cached line while the run is still queued.
2. **Charge each line when the worker starts it.** Exact, but a run can stop halfway for want of
   credits, and every line needs its own event and a writer-side reducer.
3. **Charge the measured Keenable cost with a margin after the run.** Fair to us, but the customer
   cannot know the price beforehand and the balance can go negative.

Ryan approved the prices and approach 1 in the conversation on 2026-12-04.

## Design

### Module (`sourcer-backend/module/src`)

- `credits.ts`: `RUN_COST` is replaced by `LINE_COST = 50`, `CACHED_LINE_COST = 5`,
  `ANALYSIS_COST = 50`. `chargeRun(tx, runId, ownerId, nLines)` books `-nLines * LINE_COST` under
  `run:<runId>`. `refundRun` gives back what is left of that charge (the charge less the cache
  refunds already booked), under `refund:<runId>`. New `refundCachedLine(tx, runId, lineId, ownerId)`
  books `+(LINE_COST - CACHED_LINE_COST)` under `cache:<runId>:<lineId>`. The "No credits left"
  error keeps its first words (the web app matches on them) and names the amount needed and the
  balance. The limit on one booking rises from 100,000 to 10,000,000.
- `index.ts`: `queueRun` passes `lines.length`; `plan_cache` calls `refundCachedLine` for every
  `cached_line` row it inserts. Runs without an owner stay free.
- `web_routes.ts`: `POST /web/credits` is unchanged; the web app uses it with a negative number
  for an analysis. `GET /web/credits` is unchanged.
- **Old balances:** `rescaleCredits` multiplies every account by 500 once, booking
  `+balance * 499` under `rescale:<userId>` and scaling `purchased` and `spent` the same way; the
  marker event `rescale:done` keeps it from running twice. It runs by itself before the first
  booking, balance read or worker call after the deploy, like `backfillGrants`.

### Web app (`web`)

- `lib/credits.ts`: `CREDIT.priceCents = 1`; `LINE_COST`, `CACHED_LINE_COST`, `ANALYSIS_COST` as
  in the module; `CREDIT_PACKS = [500, 2000, 5000, 10000]`; `MAX_CREDITS = 10000`; a purchase is at
  least 100 credits (Creem's 1 EUR minimum) and a multiple of 100; `SIGNUP_CREDITS = 500`.
- `lib/creem.ts`: the credit product becomes "100 Sourcery credits" at 1 EUR; a checkout of `n`
  credits has `units = n / 100` and `metadata.credits = n`. The product id comes from the new env
  `CREEM_CREDITS_100_PRODUCT_ID` or is looked up or created by name; `CREEM_CREDIT_PRODUCT_ID`
  (the 5 EUR product) is no longer read.
- `lib/creditPurchase.ts`: the expected amount is `credits * 1` cent. A checkout opened under the
  old pricing and paid after the deploy is booked as 500 credits per old credit.
- `app/dashboard/credits`: the page and `BuyCredits` show packs as "500 credits · 5 EUR", the
  price list above, and how many components the balance covers.
- `app/api/part-risk/route.ts`: `POST` books `-ANALYSIS_COST` under `risk:<uuid>` before the agent
  starts and answers 402 with the "No credits left" text when the balance is short. If the
  analysis ends in an error, the credits go back under `risk-refund:<uuid>`. The limit of 20
  analyses per hour is removed. `GET` stays free. The part detail no longer starts an analysis
  when it opens (#107): it starts on a click on "Analyze risk · 50 credits".
- The order page shows what the run will cost (lines x 50 credits) beside the upload, and the
  existing `no_credits` state shows the amount needed.

### Contract

`sourcer-backend/CONTRACT.md`, section "Run credits", is rewritten to the above. → all: the
meaning of a credit changes; `RUN_COST` is gone.

## Rollout

One merge. The module and the web app deploy separately, so for a few minutes one of them is on
the old pricing: a purchase or a run in that window is booked at the wrong scale.

## My calls (not discussed, say so if wrong)

- New accounts get 500 credits (10 components) instead of 3 runs.
- A purchase is a multiple of 100 credits.
- Failed analyses are refunded; lines without offers are not.
- The order page shows the price of the run before it starts.
- A risk analysis no longer starts by itself when a part is opened.
