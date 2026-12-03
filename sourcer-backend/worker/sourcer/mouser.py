"""Mouser Cart, Search and Order API client (https://api.mouser.com/api/docs/ui/index).

Python stdlib only. Ported from web/lib/mouser.ts, which it replaces.

Environment (see CONTRACT.md, "Environment"):
  MOUSER_ORDER_API_KEY   Cart and Order API key. Without it carts are mocks priced with the
                         prices the caller passes, and nothing is sent to Mouser.
  MOUSER_SEARCH_API_KEY  Search API key, only for finding the Mouser number of an exact MPN.
  MOUSER_COUNTRY_CODE    shipping country for prices, default CH
  MOUSER_CURRENCY_CODE   default EUR (Creem charges in EUR)
  MOUSER_CARD_LAST4      pick the stored card with these last four digits
  MOUSER_SHIPPING_CODE   shipping method code; default is the cheapest offered

Keys are never logged and never part of an error message.
"""
from __future__ import annotations

import json
import logging
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field

log = logging.getLogger("sourcer.mouser")

BASE = "https://api.mouser.com/api/v1"
MOCK_PREFIX = "mock:"
TIMEOUT_S = 30
# Mouser order numbers look like "595-DRV8353SRTAT": a 2-4 digit prefix, a dash, no spaces.
MOUSER_PN = re.compile(r"^\d{2,4}-\S{1,56}$")


class MouserError(Exception):
    pass


@dataclass
class CartLine:
    mouser_pn: str
    mpn: str
    quantity: int
    unit_price: float
    extended_price: float
    errors: list[str] = field(default_factory=list)


@dataclass
class Cart:
    cart_key: str
    currency: str
    total: float
    lines: list[CartLine]

    @property
    def total_cents(self) -> int:
        return round(self.total * 100)


@dataclass
class OrderResult:
    submitted: bool
    order_id: str | None
    total: float
    currency: str
    shipping: str
    payment: str
    mock: bool


def country() -> str:
    return os.environ.get("MOUSER_COUNTRY_CODE", "").strip() or "CH"


def currency() -> str:
    return os.environ.get("MOUSER_CURRENCY_CODE", "").strip() or "EUR"


def is_mouser_pn(value: str | None) -> bool:
    return bool(value) and bool(MOUSER_PN.match(value.strip()))


def mpn_key(mpn: str) -> str:
    return re.sub(r"[\s-]", "", mpn.upper())


# ---------------------------------------------------------------- HTTP

def _call(path: str, key: str, method: str = "POST", query: dict | None = None, body=None) -> dict:
    params = {"apiKey": key, **(query or {})}
    url = f"{BASE}{path}?{urllib.parse.urlencode(params)}"
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as res:
            status, raw = res.status, res.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise MouserError(f"Mouser {path}: {type(e).__name__}") from None
    try:
        payload = json.loads(raw or b"null")
    except json.JSONDecodeError:
        payload = None
    errors = [e.get("Message") or e.get("Code") or "unknown"
              for e in (payload or {}).get("Errors") or [] if isinstance(e, dict)] if isinstance(payload, dict) else []
    if status >= 400 or not isinstance(payload, dict) or errors:
        detail = "; ".join(errors) or (payload or {}).get("Message", "") if isinstance(payload, dict) else ""
        raise MouserError(f"Mouser {path} failed ({status}): {detail or 'no body'}")
    return payload


# ---------------------------------------------------------------- lookup

def find_by_mpns(wanted: list[tuple[str, int]]) -> dict[str, dict]:
    """Mouser numbers for exact MPNs with at least the wanted quantity in stock.

    `wanted` is [(mpn, quantity)]. Returns {mpn_key(mpn): {"mouser_pn", "mpn", "in_stock"}}.
    Never returns a different or similar part. Asks for 10 MPNs per request (Mouser's maximum)
    to stay under its rate limit. Empty without MOUSER_SEARCH_API_KEY.
    """
    key = os.environ.get("MOUSER_SEARCH_API_KEY", "").strip()
    items = [(m.strip(), q) for m, q in wanted if m and 3 <= len(m.strip()) <= 40 and "|" not in m]
    found: dict[str, dict] = {}
    if not key or not items:
        return found
    need = {mpn_key(m): q for m, q in items}
    for i in range(0, len(items), 10):
        batch = [m for m, _ in items[i:i + 10]]
        data = _call("/search/partnumber", key, body={
            "SearchByPartRequest": {"mouserPartNumber": "|".join(batch), "partSearchOptions": "Exact"}})
        for p in (data.get("SearchResults") or {}).get("Parts") or []:
            k = mpn_key(p.get("ManufacturerPartNumber") or "")
            stock = int(re.sub(r"\D", "", p.get("AvailabilityInStock") or "") or 0)
            if not p.get("MouserPartNumber") or k not in need or stock < need[k]:
                continue
            if k not in found or stock > found[k]["in_stock"]:
                found[k] = {"mouser_pn": p["MouserPartNumber"], "mpn": p.get("ManufacturerPartNumber"),
                            "in_stock": stock}
    return found


# ---------------------------------------------------------------- cart

def _to_cart(c: dict) -> Cart:
    lines = [CartLine(mouser_pn=i.get("MouserPartNumber", ""), mpn=i.get("MfrPartNumber", ""),
                      quantity=int(i.get("Quantity") or 0), unit_price=float(i.get("UnitPrice") or 0),
                      extended_price=float(i.get("ExtendedPrice") or 0),
                      errors=[e.get("Message") or e.get("Code") or "unknown" for e in i.get("Errors") or []])
             for i in c.get("CartItems") or []]
    return Cart(cart_key=c.get("CartKey", ""), currency=c.get("CurrencyCode") or currency(),
                total=float(c.get("MerchandiseTotal") or 0), lines=lines)


def create_cart(items: list[tuple[str, int, float]], mock_key: str) -> Cart:
    """New cart with items [(mouser_pn, quantity, unit_price_eur)]. Duplicate parts are merged.

    Without MOUSER_ORDER_API_KEY a mock cart priced with the given unit prices is returned;
    its key is `mock:<mock_key>`.
    """
    merged: dict[str, list] = {}
    for pn, qty, price in items:
        if pn in merged:
            merged[pn][0] += qty
        else:
            merged[pn] = [qty, price]
    key = os.environ.get("MOUSER_ORDER_API_KEY", "").strip()
    if not key:
        lines = [CartLine(pn, "", q, p, round(p * q, 2)) for pn, (q, p) in merged.items()]
        return Cart(MOCK_PREFIX + mock_key, currency(), round(sum(l.extended_price for l in lines), 2), lines)
    data = _call("/cart/items/insert", key, query={"countryCode": country(), "currencyCode": currency()},
                 body={"CartItems": [{"MouserPartNumber": pn, "Quantity": q} for pn, (q, _) in merged.items()]})
    return _to_cart(data)


def get_cart(cart_key: str) -> Cart | None:
    """Current cart with Mouser's prices; None for a mock cart (nothing to re-read)."""
    if cart_key.startswith(MOCK_PREFIX):
        return None
    key = os.environ.get("MOUSER_ORDER_API_KEY", "").strip()
    if not key:
        raise MouserError("MOUSER_ORDER_API_KEY is not set, cannot read a Mouser cart")
    return _to_cart(_call("/cart", key, method="GET",
                          query={"cartKey": cart_key, "countryCode": country(), "currencyCode": currency()}))


# ---------------------------------------------------------------- order

def place_order(cart_key: str, submit: bool, mock_total: float) -> OrderResult:
    """Preview (submit=False: Mouser returns a summary, nothing is ordered) or submit the order
    for `cart_key`. Ships to the address and bills the payment method of the Mouser account."""
    key = os.environ.get("MOUSER_ORDER_API_KEY", "").strip()
    if not key or cart_key.startswith(MOCK_PREFIX):
        return OrderResult(False, None, mock_total, currency(), "mock", "mock", True)

    init = _call("/order/options/query", key,
                 body={"OrderInitialize": {"CartKey": cart_key, "CurrencyCode": currency()}}).get("OrderInitialize") or {}
    if init.get("Errors"):
        raise MouserError("Mouser order options: " + "; ".join(e.get("Message", "") for e in init["Errors"]))
    methods = sorted((init.get("Shipping") or {}).get("Methods") or [], key=lambda m: m.get("Rate") or 0)
    wanted = os.environ.get("MOUSER_SHIPPING_CODE", "").strip()
    shipping = next((m for m in methods if wanted and str(m.get("Code")) == wanted), methods[0] if methods else None)
    cards = (init.get("Payment") or {}).get("PaymentTypes") or []
    last4 = os.environ.get("MOUSER_CARD_LAST4", "").strip()
    payment = next((p for p in cards if last4 and p.get("CreditCardLastFourDigits") == last4), cards[0] if cards else None)
    if not shipping or not payment:
        raise MouserError("Mouser offered no shipping or payment method for this cart")

    pay = {"Method": payment["Method"]}
    if payment.get("CreditCardLastFourDigits"):
        pay["CreditCardLastFourDigits"] = payment["CreditCardLastFourDigits"]
    order = (_call("/order", key, body={"Order": {
        "CartKey": cart_key, "CurrencyCode": currency(), "OrderType": "Unspecified",
        "PrimaryShipping": {"Code": shipping["Code"]}, "Payment": pay, "SubmitOrder": submit,
    }}).get("Order") or {})
    if order.get("Errors"):
        raise MouserError("Mouser order: " + "; ".join(e.get("Message", "") for e in order["Errors"]))
    return OrderResult(submit, order.get("OrderID"), float(order.get("OrderTotal") or 0),
                       order.get("CurrencyCode") or currency(), f"{shipping.get('Method')} ({shipping.get('Rate')})",
                       payment.get("Name", ""), False)
