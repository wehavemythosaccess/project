# Supplier side of the landing page: design and plan

Approved by Ryan on 2026-12-03 ("Yes, build it"). Step two, the consulting view in the dashboard, gets its own design.

## Intent

The landing page speaks only to teams that build hardware. Suppliers should also see why working with Sourcery pays off: we see customer orders across distributors, know what arrives on time, and advise suppliers on what to change.

## Goals

- A supplier who lands on the page finds a nav link and a section written for them.
- The network effect (more orders, better data, better advice) is shown, not only stated.
- Every number on the page comes from the same sample orders as the control center (`web/lib/orders.ts`), and is labelled as sample data.

## Non-goals

- No supplier login, no real data, no new dashboard pages (step two).
- No new dependencies.

## Anti-goals

- Traction claims that the sample data does not back.
- Animation that costs per-frame JavaScript while scrolling (see #14).

## Approaches

1. **One page, supplier section inside it (picked).** The network effect is the argument for both audiences, so they share a page.
2. A separate `/suppliers` page. Cleaner per audience, but splits the story and doubles the upkeep during the hackathon.
3. An audience switch that swaps the whole page. Most tailored, but hides half of the product from each visitor.

## Page structure

Hero → lead → how it works → statement → demo → facts → **for suppliers** (new: a dotted map of Europe per supplier with slow regions, expensive regions and a suggested supply center, then three insight cards) → control center preview (plus Advice tab) → comparison (builders / suppliers toggle) → closing (two calls to action).

## Plan

| # | Deliverable | Files |
|---|---|---|
| 1 | `useInView` (ref, inView, seen) and `useSampleData` (orders, stats, advice from `lib/orders`) | `web/components/useInView.ts`, `web/components/useSampleData.ts` |
| 2 | Supplier map: dotted map of Europe with delivery-time, cost and supply-center layers (replaced the first network diagram on 2026-12-03) | `web/components/SupplierMap.tsx`, `web/lib/regions.ts`, `web/lib/europe-dots.ts` |
| 3 | Supplier section: supplier picker, benchmark against anonymised peers, slipped lines and their cost, advice with lead-time comparison | `web/components/SupplierInsights.tsx`, `web/app/landing.css` |
| 4 | Comparison with audience toggle | `web/components/Compare.tsx`, `web/app/page.tsx` |
| 5 | Lead copy, nav link, Advice tab in the preview, second call to action | `web/app/page.tsx`, `web/components/SiteHeader.tsx`, `web/components/ControlPreview.tsx` |

Constraints for every task: CSS and SVG animation only; animations pause off screen and stop under `prefers-reduced-motion`; layouts hold at 375px.

Checks: `npx tsc --noEmit`, `npm run build`, and a pass through the page in the browser at desktop and phone width. The repo has no test runner.
