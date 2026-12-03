# Sourcing run document

`sourcing-run.schema.json` (JSON Schema, draft 2020-12) describes the result of one BOM
sourcing run. `example.json` is a small valid document.

Per BOM line the document holds:

- `kind`: `mpn`, or `generic` when the BOM line has no manufacturer part number and `mpn` holds a spec such as "100nF 0402".
- `identity`: the part number as distributors list it, manufacturer, package, lifecycle.
- `offers`: one entry per seller and page, with the seller's own part number (`supplier_pn`, the order code or SKU to put on an order; null when the page shows none), stock, price breaks, a delivery estimate,
  links for a follow-up ordering agent, and the quotes the numbers were read from.
  Standard distributors and brokers are told apart by `seller_class`.
- `verdict`: `OK`, `UNAVAILABLE`, `PRICE_CRAZY`, `NO_PRICE` or `NO_DATA` at the needed
  quantity, with the earliest arrival from a standard distributor and overall.
- `alternatives`: replacement candidates, each tagged `drop_in`, `drop_in_check`,
  `not_drop_in` or `unverified`, with their own offers and verdict once priced.

Things a consumer should know:

- Uncertain rows are kept, not dropped. Filter on `seller_class` and `flags`.
- Prices stay in the offer's own currency (`currency`); nothing is converted.
- Delivery dates are estimates of time only. No customs delay, duty or VAT is modelled,
  and one transit profile is used for every EU destination.
- `drop_in` means a packing variant of the same part. Every other tag needs an
  engineer's check before a board is built with the part.
- Objects may gain properties. Ignore what you do not know.

Validate a document:

```bash
python3 -c "import json, jsonschema; jsonschema.validate(json.load(open('example.json')), json.load(open('sourcing-run.schema.json')), format_checker=jsonschema.FormatChecker())"
```
