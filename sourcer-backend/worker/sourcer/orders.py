"""Order loop: price orders at Mouser, take Creem payments, place the Mouser order.

Runs next to the run queue in `serve`. One pass (`OrderLoop.tick`) does three steps:

  1. price    `purchase_order` rows in status `placed`: build a Mouser cart from the lines
              that Mouser can sell (a valid `supplier_pn` on a Mouser offer, or an exact `mpn`
              found by the Search API) and report it with `set_order_priced`. Lines Mouser
              cannot sell are `skipped` and charged at their sourcing price (`extra_cents`).
  2. payments `creem_event` rows not yet handled: verify the `creem-signature` HMAC with
              CREEM_WEBHOOK_SECRET; a paid `checkout.completed` with `metadata.orderId`
              moves that order to `paid`. Every event is marked handled once looked at.
  3. order    `purchase_order` rows in status `paid` with a cart: check the cart did not get
              more expensive (PRICE_TOLERANCE), then preview the Mouser order, or submit it
              when MOUSER_SUBMIT_ORDERS=true and the total is at most MOUSER_MAX_ORDER_EUR.

Tables and reducers: strau0106/ordering (module, section "Orders" in CONTRACT.md).
Mouser calls: mouser.py. Python stdlib only.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import threading
import time

from . import mouser
from .stdb import ReducerError, Stdb, _lit, opt

log = logging.getLogger("sourcer.orders")

PRICE_TOLERANCE = 0.02  # Mouser prices may move a little between checkout and payment


def _flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes")


def _max_order_eur() -> float:
    try:
        return float(os.environ.get("MOUSER_MAX_ORDER_EUR", "").strip() or 50)
    except ValueError:
        return 50.0


def _cents(v) -> int:
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


class OrderLoop:
    def __init__(self, stdb: Stdb, poll_interval: float = 3.0):
        self.s = stdb
        self.poll_interval = poll_interval

    # ------------------------------------------------------------ loop

    def tick(self) -> None:
        for step in (self.price_placed, self.take_payments, self.order_paid):
            try:
                step()
            except Exception:                            # noqa: BLE001 - keep the loop alive
                log.exception("order step %s failed", step.__name__)

    def run_forever(self, stop: threading.Event) -> None:
        log.info("order loop on (Mouser order key: %s, search key: %s, submit: %s, max %.2f EUR)",
                 "set" if os.environ.get("MOUSER_ORDER_API_KEY") else "mock",
                 "set" if os.environ.get("MOUSER_SEARCH_API_KEY") else "off",
                 "on" if _flag("MOUSER_SUBMIT_ORDERS") else "off (preview only)", _max_order_eur())
        while not stop.is_set():
            self.tick()
            stop.wait(self.poll_interval)

    # ------------------------------------------------------------ 1. price

    def _lines(self, order_id: str) -> list[dict]:
        rows = self.s.sql(f"SELECT * FROM purchase_order_line WHERE order_id = {_lit(order_id)}")
        return sorted(rows, key=lambda r: int(r.get("line_index") or 0))

    def price_placed(self) -> None:
        for order in self.s.sql("SELECT * FROM purchase_order WHERE status = 'placed'"):
            self.price(order)

    def price(self, order: dict) -> None:
        order_id = order["id"]
        lines = self._lines(order_id)
        direct, lookups = {}, []
        for line in lines:
            pn = (line.get("supplier_pn") or "").strip()
            if (line.get("supplier") or "").lower() == "mouser" and mouser.is_mouser_pn(pn):
                direct[line["key"]] = pn
            elif line.get("mpn"):
                lookups.append((line["mpn"], int(line.get("qty") or 0)))
        found = mouser.find_by_mpns(lookups) if lookups else {}

        cart_items, report, extra_cents = [], [], 0
        for line in lines:
            qty, price = int(line.get("qty") or 0), float(line.get("unit_price_eur") or 0)
            pn = direct.get(line["key"])
            if not pn and line.get("mpn"):
                hit = found.get(mouser.mpn_key(line["mpn"]))
                pn = hit["mouser_pn"] if hit else None
            if pn and qty > 0:
                cart_items.append((pn, qty, price))
                report.append({"key": line["key"], "supplier_pn": pn, "unit_price_eur": price, "status": "pending"})
            else:
                extra_cents += round(price * qty * 100)
                report.append({"key": line["key"], "supplier_pn": None, "unit_price_eur": price, "status": "skipped"})

        cart_key, cart_cents = None, 0
        if cart_items:
            try:
                cart = mouser.create_cart(cart_items, mock_key=order_id)
            except mouser.MouserError as e:
                self._status(order_id, "failed", order.get("checkout_id"), f"Mouser cart: {e}")
                return
            rejected = [f"{l.mouser_pn}: {'; '.join(l.errors)}" for l in cart.lines if l.errors]
            if rejected:
                self._status(order_id, "failed", order.get("checkout_id"), "Mouser rejected: " + " | ".join(rejected))
                return
            cart_key, cart_cents = cart.cart_key, cart.total_cents
            # Mouser's own unit prices replace the sourcing prices on the lines it sells.
            prices = {l.mouser_pn: l.unit_price for l in cart.lines if l.unit_price}
            for r in report:
                if r["status"] == "pending" and r["supplier_pn"] in prices:
                    r["unit_price_eur"] = prices[r["supplier_pn"]]
        self.s.call("set_order_priced", {
            "id": order_id, "cart_key": opt(cart_key), "cart_total_cents": opt(cart_cents if cart_key else None),
            "extra_cents": extra_cents, "lines_json": json.dumps(report),
        })
        log.info("order %s priced: %d at Mouser (%.2f EUR), %d skipped (%.2f EUR)", order_id,
                 len(cart_items), cart_cents / 100, sum(r["status"] == "skipped" for r in report), extra_cents / 100)

    # ------------------------------------------------------------ 2. payments

    def take_payments(self) -> None:
        secret = os.environ.get("CREEM_WEBHOOK_SECRET", "").strip()
        # Public view: unhandled events, visible only to the worker identity (INGEST_IDENTITIES).
        events = self.s.sql("SELECT * FROM creem_event_queue")
        if events and not secret:
            log.warning("%d Creem events waiting, but CREEM_WEBHOOK_SECRET is not set", len(events))
            return
        for ev in events:
            self.take_payment(ev, secret)
            self.s.call("mark_creem_event_handled", {"id": ev["id"]})

    def take_payment(self, ev: dict, secret: str) -> None:
        body, sig = ev.get("body") or "", (ev.get("signature") or "").strip()
        expected = hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, sig):
            log.warning("Creem event %s: bad signature, ignored", ev.get("id"))
            return
        try:
            event = json.loads(body)
        except json.JSONDecodeError:
            log.warning("Creem event %s: body is not JSON, ignored", ev.get("id"))
            return
        if event.get("eventType") != "checkout.completed":
            return
        obj = event.get("object") or {}
        order_id = (obj.get("metadata") or {}).get("orderId")
        paid = (obj.get("order") or {}).get("status") == "paid"
        if not isinstance(order_id, str) or not paid:
            return
        try:
            self._status(order_id, "paid", obj.get("id"), f"Creem order {(obj.get('order') or {}).get('id', '')}")
        except ReducerError as e:
            # Forward-only status: a repeated delivery for an order already past `paid` lands here.
            log.info("order %s not moved to paid: %s", order_id, e.message or e)

    # ------------------------------------------------------------ 3. order

    def order_paid(self) -> None:
        # Only orders this loop priced (they carry a cart); others belong to another flow.
        for order in self.s.sql("SELECT * FROM purchase_order WHERE status = 'paid'"):
            if order.get("cart_key"):
                self.place(order)

    def place(self, order: dict) -> None:
        order_id, checkout_id = order["id"], order.get("checkout_id")
        cart_key = order.get("cart_key")
        keys = [l["key"] for l in self._lines(order_id) if l.get("status") == "pending"]
        if not keys:
            self._status(order_id, "ordered", checkout_id, "nothing to order at Mouser")
            return
        quoted = _cents(order.get("cart_total_cents"))
        # Claim it first, so a crash or a second worker never submits twice.
        self._status(order_id, "ordering", checkout_id, "")
        try:
            current = mouser.get_cart(cart_key)
            if current is not None:
                if not current.lines:
                    self._status(order_id, "failed", checkout_id, "Mouser cart is empty (already ordered?)")
                    return
                if current.total_cents > quoted * (1 + PRICE_TOLERANCE):
                    self._status(order_id, "failed", checkout_id,
                                 f"Mouser cart now {current.total_cents / 100:.2f}, quoted {quoted / 100:.2f}")
                    return
            preview = mouser.place_order(cart_key, submit=False, mock_total=quoted / 100)
            submit = _flag("MOUSER_SUBMIT_ORDERS") and not preview.mock and preview.total <= _max_order_eur()
            result = mouser.place_order(cart_key, submit=True, mock_total=quoted / 100) if submit else preview
        except mouser.MouserError as e:
            self._status(order_id, "failed", checkout_id, str(e))
            self.s.call("set_order_lines_status", {"keys": keys, "status": "failed",
                                                   "supplier_order_id": "", "detail": str(e)})
            return

        if result.submitted:
            self.s.call("set_order_lines_status", {"keys": keys, "status": "ordered",
                                                   "supplier_order_id": result.order_id or "",
                                                   "detail": f"Mouser {result.shipping}"})
            self._status(order_id, "ordered", checkout_id,
                         f"Mouser order {result.order_id}, {result.total:.2f} {result.currency}")
        else:
            why = ("mock cart (no MOUSER_ORDER_API_KEY)" if result.mock else
                   "MOUSER_SUBMIT_ORDERS is off" if not _flag("MOUSER_SUBMIT_ORDERS") else
                   f"total above MOUSER_MAX_ORDER_EUR ({_max_order_eur():.2f})")
            self.s.call("set_order_lines_status", {"keys": keys, "status": "pending",
                                                   "supplier_order_id": "", "detail": "preview"})
            # Stays in `ordering`: previewed, not submitted. A human decides what happens next.
            self._status(order_id, "ordering", checkout_id,
                         f"preview only: {why}; Mouser total {result.total:.2f} {result.currency}")
        log.info("order %s: %s", order_id, "submitted" if result.submitted else "previewed")

    def _status(self, order_id: str, status: str, checkout_id, detail: str) -> None:
        self.s.call("set_order_status", {"id": order_id, "status": status,
                                         "checkout_id": checkout_id or "", "detail": detail[:500]})


def enabled() -> bool:
    """SOURCER_ORDERS=on turns the loop on. Off by default: while web/app/api/webhooks/creem still
    orders at Mouser itself, both running would order the same cart twice."""
    return os.environ.get("SOURCER_ORDERS", "").strip().lower() in ("1", "on", "true", "yes")


def start(stdb: Stdb, poll_interval: float, stop: threading.Event) -> threading.Thread | None:
    """Run the order loop in a daemon thread next to the run queue (only with SOURCER_ORDERS=on)."""
    if not enabled():
        log.info("order loop off (set SOURCER_ORDERS=on once the web Mouser path is removed)")
        return None
    loop = OrderLoop(stdb, poll_interval)
    thread = threading.Thread(target=loop.run_forever, args=(stop,), name="orders", daemon=True)
    thread.start()
    return thread
