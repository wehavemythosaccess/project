import { saveCreemCustomer } from "@/lib/account";
import { CREDIT, MAX_CREDITS, maxCreditsFor, OLD_CREDIT, SIGNUP_CREDITS } from "@/lib/credits";
import { addCredits, type Credits } from "@/lib/sourcer/server";

// Books a paid Creem checkout of run credits (metadata.kind = "credits"). Called by the webhook
// (checkout.completed) and by the credits page on the return from Creem (/api/account/credits/confirm),
// whichever comes first. Both book under `creem:<checkout id>`, so the credits are added once.

/** A Creem checkout as the webhook sends it and as GET /v1/checkouts returns it. */
export interface CreemCheckout {
  id?: string;
  status?: string;
  metadata?: Record<string, unknown> | null;
  order?: { id?: string; status?: string; amount?: number; currency?: string };
  customer?: { id?: string } | string;
}

const PAID_TOLERANCE = 0.01;
const log = (event: string, data: object) => console.log(JSON.stringify({ at: "credits/purchase", event, ...data }));
const idOf = (v: { id?: string } | string | undefined) => (typeof v === "string" ? v : (v?.id ?? ""));

export type CreditsBooking =
  | { credited: boolean; balance: number; credits: number }
  | { credited: false; reason: string };

export async function bookCreditsCheckout(checkout: CreemCheckout): Promise<CreditsBooking> {
  const metadata = checkout.metadata ?? {};
  const userId = typeof metadata.userId === "string" ? metadata.userId : "";
  let credits = Number(metadata.credits);
  // Credits paid for; the rest of `credits` is volume bonus and promo. Checkouts before scaled pricing have no `paid`.
  const hasPaid = metadata.paid != null;
  let paid = hasPaid ? Number(metadata.paid) : credits;
  const paidCents = Math.round(Number(checkout.order?.amount));
  if (metadata.kind !== "credits") return { credited: false, reason: "not a credits checkout" };
  if (checkout.order?.status !== "paid") return { credited: false, reason: `payment ${checkout.order?.status ?? "not completed"}` };
  if (
    !userId ||
    !checkout.id ||
    !Number.isInteger(credits) ||
    !Number.isInteger(paid) ||
    paid < 1 ||
    paid > MAX_CREDITS ||
    credits < paid ||
    credits > maxCreditsFor(paid)
  ) {
    log("credits_invalid", { checkout: checkout.id, userId, credits, paid });
    return { credited: false, reason: "credits checkout without user or count" };
  }
  // A checkout opened under the old pricing (one credit per run, 5 EUR) and paid now: booked in today's credits.
  if (!hasPaid && credits <= OLD_CREDIT.max && paidCents >= credits * OLD_CREDIT.priceCents * (1 - PAID_TOLERANCE)) paid = credits *= OLD_CREDIT.credits;
  const expected = paid * CREDIT.priceCents;
  if (!Number.isFinite(paidCents) || paidCents < expected * (1 - PAID_TOLERANCE)) {
    log("credits_amount_mismatch", { checkout: checkout.id, userId, paidCents, expected });
    return { credited: false, reason: "amount mismatch" };
  }
  // A backend error throws: the caller retries, and the checkout id keeps the retry from adding twice.
  const booked = await addCredits(userId, credits, `creem:${checkout.id}`, "purchase");
  await saveCreemCustomer(userId, idOf(checkout.customer)).catch((e) => console.warn("Creem customer not stored", e));
  log("credits_added", { checkout: checkout.id, userId, credits, paid, new: booked.booked, balance: booked.balance });
  return { credited: booked.booked, balance: booked.balance, credits };
}

/**
 * Gives a new account its SIGNUP_CREDITS once. Only an account that has never held a credit
 * qualifies; the `signup:<user id>` key keeps a repeat (two tabs, a reload) from adding twice.
 * Returns the credits after the grant, or the ones passed in when nothing was booked.
 */
export async function grantSignupCredits(userId: string, now: Credits): Promise<Credits> {
  if (now.balance !== 0 || now.purchased !== 0 || now.spent !== 0) return now;
  const booked = await addCredits(userId, SIGNUP_CREDITS, `signup:${userId}`, "signup");
  if (booked.booked) log("signup_credits", { userId, credits: SIGNUP_CREDITS });
  return { balance: booked.balance, purchased: booked.purchased, spent: booked.spent };
}
