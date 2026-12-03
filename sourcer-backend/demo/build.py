#!/usr/bin/env python3
"""Builds demo/3486_ci_main_pcb_v2.json from demo/3486_ci_main_pcb_v2.bom.csv (python3 demo/build.py).

Semi-synthetic: part facts (maker, description, lifecycle, factory lead time, reference price) of the known parts
were read from DigiKey product pages on 2026-12-03, the replacement parts for the obsolete and unobtainable ones
were checked there too (all active). Everything else (stock, price breaks, sellers, dates, risk scores) is made
up with a seeded random generator, so the file is the same on every build. Dates are offsets from the day of upload.
"""
import csv, json, os, random, re, sys, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = "3486_ci_main_pcb_v2"
BUILD_QTY, DEST = 1, "FI"
USD_EUR = 0.92

# ---- sellers: key -> (domain, class, ships_from, dispatch_days, transit_days, currency, in_eu)
SELLERS = {
    "DigiKey": ("digikey.fi", "standard", "US", 1, 3, "EUR"),
    "Mouser": ("mouser.fi", "standard", "US", 1, 3, "EUR"),
    "Farnell": ("de.farnell.com", "standard", "DE", 1, 2, "EUR"),
    "TME": ("tme.eu", "standard", "PL", 1, 2, "EUR"),
    "RS": ("de.rs-online.com", "standard", "DE", 1, 2, "EUR"),
    "Rutronik": ("rutronik24.com", "standard", "DE", 1, 2, "EUR"),
    "LCSC": ("lcsc.com", "standard_via_aggregator", "CN", 2, 7, "USD"),
    "Lisleapex": ("lisleapex.com", "broker", "HK", 3, 6, "USD"),
    "HS Electronic": ("hs-electronic.com", "broker", "HK", 3, 6, "USD"),
    "Micro-Semiconductor.com": ("micro-semiconductor.com", "broker", "HK", 3, 7, "USD"),
    "Win Source": ("win-source.net", "broker", "HK", 3, 7, "USD"),
}
STANDARD = ["DigiKey", "Mouser", "Farnell", "TME", "RS", "Rutronik"]
BROKERS = ["Lisleapex", "HS Electronic", "Micro-Semiconductor.com", "Win Source"]
EU = {"DE", "PL", "NL", "FR", "IT", "ES", "FI", "SE"}

# ---- known parts: term -> (maker, description, package, lifecycle, ref usd, factory lead weeks, product url)
DK = "https://www.digikey.fi/en/products/result?keywords="
P = {
 "63849-1": ("TE Connectivity AMP", "Quick-connect tab 0.250 solder", "Tab 6.35mm", "ACTIVE", 0.20, 12),
 "VOL618A-2T": ("Vishay", "Optocoupler 5 kV, 1 channel, transistor output", "SOP-4", "ACTIVE", 0.69, 28),
 "2N7002 TR": ("Central Semiconductor", "MOSFET N-CH 60 V 115 mA", "SOT-23", "ACTIVE", 0.20, 12),
 "MM3Z3V3T1G": ("onsemi", "Zener diode 3.3 V 300 mW", "SOD-323", "ACTIVE", 0.16, 14),
 "215307-6": ("TE Connectivity AMP", "Receptacle 12 pos 2.54 mm, gold, PCB", "2x6 2.54mm", "ACTIVE", 1.84, 16),
 "SN74LVC1G97": ("Texas Instruments", "Configurable multiple-function gate", "SC-70-6", "ACTIVE", 0.35, 12),
 "SL0902A090SM": ("Littelfuse", "Gas discharge tube 90 V 5 kA, 2 pole", "SMD", "ACTIVE", 2.74, 18),
 "502443-0470": ("Molex", "CLIK-Mate receptacle 4 pos 2.0 mm", "SMD", "ACTIVE", 0.61, 11),
 "39-28-1043": ("Molex", "Mini-Fit Jr. header 4 pos 4.2 mm", "TH 4.2mm", "ACTIVE", 0.51, 14),
 "IRLL2705PBF": ("Infineon (International Rectifier)", "HEXFET power MOSFET, N-CH 55 V 3.8 A", "SOT-223", "OBSOLETE", 0.62, 0),
 "MCP2562-E/SN": ("Microchip", "High-speed CAN transceiver", "SOIC-8", "ACTIVE", 1.21, 52),
 "53398-0571": ("Molex", "PicoBlade header 5 pos 1.25 mm", "SMD", "ACTIVE", 0.62, 22),
 "CG2800LS": ("Littelfuse", "Gas discharge tube 800 V 10 kA, 2 pole", "SMD", "ACTIVE", 2.07, 17),
 "ST485EBDR": ("STMicroelectronics", "RS-485 transceiver, 5 V", "SOIC-8", "ACTIVE", 1.10, 14),
 "TPS73733QDRBRQ1": ("Texas Instruments", "Linear regulator 3.3 V 1 A, automotive", "8-SON 3x3", "ACTIVE", 1.94, 26),
 "503154-0890": ("Molex", "CLIK-Mate receptacle 8 pos 1.5 mm", "SMD", "ACTIVE", 1.45, 16),
 "25630801RP2": ("NorComp", "Receptacle 8 pos 2.0 mm, gold", "TH 2.0mm", "ACTIVE", 1.41, 16),
 "53398-0871": ("Molex", "PicoBlade header 8 pos 1.25 mm", "SMD", "ACTIVE", 0.90, 22),
 "74990101210": ("Würth Elektronik", "RJ45 jack 1 port 10/100, AutoMDIX", "TH", "ACTIVE", 7.75, 16),
 "BSS84": ("onsemi", "MOSFET P-CH 50 V 130 mA", "SOT-23", "ACTIVE", 0.40, 12),
 "39-28-1063": ("Molex", "Mini-Fit Jr. header 6 pos 4.2 mm", "TH 4.2mm", "ACTIVE", 0.43, 11),
 "AMIS-42770": ("onsemi", "Dual high-speed CAN transceiver", "SOIC-20W", "OBSOLETE", 2.40, 0),
 "53398-1071": ("Molex", "PicoBlade header 10 pos 1.25 mm", "SMD", "ACTIVE", 1.20, 22),
 "6368150-1": ("TE Connectivity AMP", "Modular jack 8P8C vertical, shielded", "TH", "ACTIVE", 2.10, 20),
 "AQV252GA": ("Panasonic", "PhotoMOS relay SPST-NO 2.5 A 60 V", "SMDIP-6", "ACTIVE", 5.74, 16),
 "742792642": ("Würth Elektronik", "Ferrite bead 470 ohm 0603", "0603", "ACTIVE", 0.10, 10),
 "D2510-6V0C-AR-WD": ("3M", "Header 10 pos 2.54 mm, SMD", "2x5 SMD", "ACTIVE", 1.10, 8),
 "2-1437565-8": ("TE Connectivity ALCOSWITCH", "Tactile switch SPST-NO, SMD", "SMD", "ACTIVE", 0.50, 10),
 "G-TWI3-100EE": ("Elmo Motion Control", "Gold Twitter servo drive 100 V", "Module", "ACTIVE", 619.0, 8),
 "CSTCE8M00G15C99-R0": ("Murata", "CERALOCK ceramic resonator 8 MHz, 33 pF", "3-SMD 3.0x1.1", "OBSOLETE", 0.30, 0),
 "39-28-1103": ("Molex", "Mini-Fit Jr. header 10 pos 4.2 mm", "TH 4.2mm", "ACTIVE", 0.65, 9),
 "M50-3600542": ("Harwin", "Archer header 10 pos 1.27 mm, SMD", "2x5 SMD", "ACTIVE", 1.41, 12),
 "503154-1690": ("Molex", "CLIK-Mate receptacle 16 pos 1.5 mm", "SMD", "ACTIVE", 2.34, 8),
 "598-8170-107F green": ("Dialight", "LED green 566 nm indication", "0805", "ACTIVE", 0.22, 26),
 "STM32F302RCT6": ("STMicroelectronics", "MCU 32-bit Arm Cortex-M4 256 KB flash", "LQFP-64", "ACTIVE", 9.36, 22),
 "VOR1142M4": ("Vishay", "Solid-state relay SPST-NO 140 mA 400 V", "SOP-4", "ACTIVE", 2.55, 20),
 "DRV8701ERGER": ("Texas Instruments", "Brushed DC motor gate driver, 24 V", "VQFN-24", "ACTIVE", 2.90, 26),
 "SS2PH10-M3": ("Vishay", "Schottky rectifier 100 V 2 A", "SMP DO-220AA", "ACTIVE", 0.40, 14),
 "LMR16006YDDCR": ("Texas Instruments", "Buck regulator 600 mA, 60 V", "SOT-23-6", "ACTIVE", 1.05, 26),
 "53398-0371": ("Molex", "PicoBlade header 3 pos 1.25 mm", "SMD", "ACTIVE", 0.55, 30),
 "TMP112": ("Texas Instruments", "Digital temperature sensor, +-0.5 C", "SOT-563", "ACTIVE", 1.20, 12),
 "172299-1108": ("Molex", "Header 8 pos 3.5 mm, TH", "TH 3.5mm", "ACTIVE", 2.10, 9),
}
ORDERABLE = {"TMP112": "TMP112AIDRLR", "SN74LVC1G97": "SN74LVC1G97DCKR", "2N7002 TR": "2N7002 TR PBFREE"}
# no stock at the standard sellers: ordered from the factory, brokers have some (long lead, obsolete)
FACTORY_ONLY = {"MCP2562-E/SN", "53398-1071", "39-28-1103"}
# only the sellers named here carry it
ONLY = {"G-TWI3-100EE": ["Rutronik"]}

# ---- generic lines (value + package): chosen part numbers with price, all offered by LCSC
RES = {"1k": "1K", "390R": "390R", "10k": "10K", "3k3": "3K3", "120R": "120R", "47k": "47K", "10R": "10R", "2k7": "2K7",
       "5k6": "5K6", "24k": "24K", "4k7": "4K7", "8k2": "8K2", "1k8": "1K8", "4k3": "4K3", "249k": "249K", "15k": "15K",
       "330R": "330R", "150R": "150R"}
GEN = {
 "100pF C_0603_1608Metric": [("CL10C101JB8NNNC", "Samsung", 0.0045), ("CC0603JRNPO9BN101", "Yageo", 0.0040)],
 "100nF C_0603_1608Metric": [("CL10B104KB8NNNC", "Samsung", 0.0050), ("CC0603KRX7R9BB104", "Yageo", 0.0045)],
 "1uF C_0603_1608Metric": [("CL10A105KB8NNNC", "Samsung", 0.0080), ("CC0603KRX5R7BB105", "Yageo", 0.0075)],
 "742792651 L_0603_1608Metric": [("MH1608-601Y", "Bourns", 0.10), ("GZ1608D601TF", "Sunlord", 0.008), ("742792651", "Würth Elektronik", 0.10)],
 "742792514 L_1812_4532Metric": [("BLM41PG600SN1L", "Murata", 0.30), ("742792514", "Würth Elektronik", 1.37)],
 "330uF CP_Elec_18x17.5": [("EEH-ZA1H331P", "Panasonic", 1.60), ("UVY1H331MHD", "Nichicon", 1.10)],
 "47uF C_1206_3216Metric": [("CL31A476MQHNNNE", "Samsung", 0.12), ("GRM31CR60J476ME19L", "Murata", 0.20)],
 "47uF CP_Elec_8x10": [("EEE-FK1V470P", "Panasonic", 0.35), ("UWT1V470MCL1GB", "Nichicon", 0.30)],
 "SRN6045-680M L_Bourns_SRN6045TA": [("SRN6045-680M", "Bourns", 0.55), ("SRN6045TA-680M", "Bourns", 0.58)],
 "0R18 R_1206_3216Metric": [("RL1206FR-070R18L", "Yageo", 0.10), ("ERJ-8BWFR180V", "Panasonic", 0.16)],
 "4.7uF C_1210_3225Metric": [("CL32B475KBUYNNE", "Samsung", 0.20), ("GRM32ER71H475KA88L", "Murata", 0.28)],
 "1uF C_1206_3216Metric": [("CL31B105KBHNNNE", "Samsung", 0.06), ("GRM31MR71H105KA88L", "Murata", 0.10)],
 "2.2uF C_1206_3216Metric": [("CL31B225KBHNNNE", "Samsung", 0.08), ("GRM31CR71H225KA88L", "Murata", 0.12)],
}
for v, code in RES.items():
    GEN[f"{v} R_0603_1608Metric"] = [(f"RC0603FR-07{code}L", "Yageo", 0.0030), (f"0603WAF{code}T5E", "UniOhm", 0.0020)]

# ---- alternatives of the obsolete and unobtainable lines: (mpn, maker, drop_in, usd, lead_w, package, diffs, evidence)
ALTS = {
 "IRLL2705PBF": [
  ("IRLL024NTRPBF", "Infineon", "drop_in_check", 0.86, 18, "SOT-223", "Same package and pinout. 55 V, 3.1 A instead of 3.8 A; Rds(on) 65 mOhm instead of 40 mOhm.", "Infineon cross-reference: IRLL024N is the successor family of IRLL2705."),
  ("NTF3055L108T1G", "onsemi", "drop_in_check", 1.45, 43, "SOT-223", "Same package and pinout. 60 V, 3 A, logic-level gate; Rds(on) 120 mOhm.", "onsemi lists it as the logic-level SOT-223 NFET for IRLL2705 sockets."),
  ("ZXMN6A09GTA", "Diodes Inc.", "not_drop_in", 1.71, 48, "SOT-223", "60 V, 5.4 A, Rds(on) 45 mOhm. Gate threshold differs (check drive at 3.3 V).", "Diodes Inc. datasheet, SOT-223 pinout G-D-S."),
 ],
 "AMIS-42770": [
  ("NCV7342D13R2G", "onsemi", "not_drop_in", 0.76, 36, "SOIC-8", "Single channel in SOIC-8: two parts and a new footprint replace the dual SOIC-20W.", "onsemi product page: NCV7342 is the CAN transceiver recommended after AMIS-42770 end of life."),
  ("TCAN1042HGVDRQ1", "Texas Instruments", "not_drop_in", 2.59, 26, "SOIC-8", "Single channel CAN FD transceiver in SOIC-8, 5 V. Two parts and a new footprint.", "TI datasheet SLLSEV7."),
 ],
 "CSTCE8M00G15C99-R0": [
  ("CSTNE8M00G55A000R0", "Murata", "drop_in", 0.30, 17, "3-SMD 3.0x1.1", "Same 3.0x1.1 mm 3-pin footprint, 8 MHz, 33 pF built in.", "Murata CERALOCK CSTNE series replaces CSTCE."),
  ("CSTNE8M00GH5C000R0", "Murata", "drop_in", 0.28, 17, "3-SMD 3.0x1.1", "Same footprint and values; tighter frequency tolerance.", "Murata CERALOCK CSTNE series."),
 ],
 "MCP2562-E/SN": [
  ("TCAN1042HGVDRQ1", "Texas Instruments", "drop_in_check", 2.59, 26, "SOIC-8", "Same SOIC-8 pinout as MCP2562 (TXD, GND, VCC, RXD, Vio/NC, CANL, CANH, STB). Check the Vio pin.", "TI TCAN1042 datasheet pin table."),
  ("NCV7342D13R2G", "onsemi", "drop_in_check", 0.76, 36, "SOIC-8", "SOIC-8, standby pin in place of Vio; 5 V.", "onsemi NCV7342 datasheet."),
 ],
 "53398-1071": [
  ("125SH-B-10-TS-SMT-T/R", "Adam Tech", "drop_in_check", 1.29, 12, "SMD 1.25mm 10 pos", "1.25 mm pitch, 10 positions, mates with PicoBlade housings; check the mounting-lug footprint.", "Adam Tech datasheet, listed by DigiKey as a similar substitute."),
  ("50273-0107N-002", "Aces", "not_drop_in", 0.14, 10, "SMD 1.25mm 10 pos", "Different lock and lug geometry; only the contact pitch matches.", "Aces datasheet."),
 ],
 "39-28-1103": [
  ("0039288100", "Molex", "drop_in", 0.47, 9, "TH 4.2mm 10 pos", "Same Mini-Fit Jr. 10 position vertical header (older ordering code).", "DigiKey lists it as a direct substitute."),
  ("CP-01310110", "Cvilux", "drop_in_check", 0.28, 8, "TH 4.2mm 10 pos", "4.2 mm pitch 10 pos header, check the polarization key.", "DigiKey lists it as a similar substitute."),
 ],
}

# ---- risk: discrete scores, mostly high; obsolete and unobtainable are red (>= 70)
SCORES = (25, 45, 65, 80, 95)


def rng_for(*key):
    return random.Random(" ".join(str(k) for k in key))


def price_breaks(base, mult=1.0):
    return [{"q": q, "p": round(base * mult * f, 5)} for q, f in ((1, 1.0), (10, 0.9), (100, 0.74), (1000, 0.6))]


def price_at(breaks, qty):
    p = breaks[0]["p"]
    for b in breaks:
        if b["q"] <= qty:
            p = b["p"]
    return p


def offer(line_id, role, cand, seller, r, *, need, base_usd, stock, lead_weeks=None, incoming=None, moq=1, stage_flags=(), src="search", cond=None):
    domain, cls, ships, disp, trans, cur = SELLERS[seller]
    mult = {"broker": r.uniform(2.5, 5.0), "standard_via_aggregator": r.uniform(0.9, 1.1)}.get(cls, r.uniform(0.95, 1.3))
    rate = USD_EUR if cur == "EUR" else 1.0
    breaks = price_breaks(base_usd * rate, mult)
    order_qty = max(need, moq)
    unit = price_at(breaks, order_qty)
    if stock >= need:
        basis, eta = "in_stock", disp + trans
    elif incoming is not None:
        basis, eta = "incoming_stock", incoming + trans
    elif lead_weeks:
        basis, eta = "factory_lead_time", int(lead_weeks * 7) + disp + trans
    else:
        basis, eta = "unknown", None
    url = f"https://www.{domain}/en/products/detail/{cand}"
    row = {
        "line_id": line_id, "search_mpn": cand, "role": role, "src": "broker_search" if cls == "broker" else src,
        "url": url, "domain": domain, "distributor": seller, "dist_key": seller, "seller_class": cls,
        "offered_mpn": cand, "supplier_pn": f"{seller[:3].upper()}-{zlib.crc32(f'{cand}|{seller}'.encode()) % 10_000_000:07d}" if cls != "broker" else None,
        "stock": f"{stock:,} in stock" if stock else "0", "stock_n": stock, "moq": moq, "price_breaks": ";".join(f"{b['q']}={b['p']}" for b in breaks),
        "breaks": breaks, "currency": cur, "need_qty": need, "order_qty": order_qty, "unit_price_at_need": unit,
        "packaging": "Cut tape" if moq == 1 else "Reel", "dispatch_days": disp, "dispatch_days_used": disp, "transit_days_used": trans,
        "factory_lead_weeks": lead_weeks, "lead_weeks": lead_weeks, "ships_from": ships, "outside_eu": ships not in EU,
        "eta_basis": basis, "shipping_basis": f"{seller} dispatch {disp} d + transit {trans} d (Germany profile)",
        "flags": list(stage_flags) + (["broker_unverified"] if cls == "broker" else []) + (["non_usd"] if cur not in ("USD", "EUR") else []),
        "stock_evidence": [f"{seller}: {stock:,} pcs" if stock else f"{seller}: out of stock"],
        "price_breaks_evidence": [f"1+: {breaks[0]['p']} {cur}", f"100+: {breaks[2]['p']} {cur}"],
        "condition": "new" if cls != "broker" else "new, unverified", "buy_url": url,
    }
    if eta is not None:
        row["eta_earliest_in_days"] = eta
        row["eta_latest_in_days"] = eta + 2
    if incoming is not None and stock < need:
        row["next_incoming_date_in_days"] = incoming
        row["next_incoming_qty"] = need * 20
    return row


def verdict(line_id, role, cand, offers, need, ref_usd):
    std = [o for o in offers if o["seller_class"] != "broker"]
    br = [o for o in offers if o["seller_class"] == "broker"]
    ok = [o for o in std if o["stock_n"] >= need]
    best = min(ok, key=lambda o: o["unit_price_at_need"] * o["order_qty"]) if ok else None
    rate = lambda o: (1 / USD_EUR) if o["currency"] == "EUR" else 1.0
    v = {"line_id": line_id, "role": role, "mpn": cand, "verdict": "OK" if ok else ("UNAVAILABLE" if offers else "NO_DATA"),
         "need_qty": need, "total_auth_stock": sum(o["stock_n"] for o in std), "ref_price": ref_usd, "n_offers": len(offers),
         "max_broker_stock": max((o["stock_n"] for o in br), default=None),
         "min_broker_usd": min((o["unit_price_at_need"] * rate(o) for o in br), default=None)}
    leads = [o["factory_lead_weeks"] for o in std if o.get("factory_lead_weeks")]
    if leads:
        v["auth_lead_weeks_min"] = min(leads)
    etas = [o["eta_earliest_in_days"] for o in std if "eta_earliest_in_days" in o]
    if etas:
        v["eta_standard_earliest_in_days"] = min(etas)
        v["eta_standard_url"] = next(o["url"] for o in std if o.get("eta_earliest_in_days") == min(etas))
    alle = [o["eta_earliest_in_days"] for o in offers if "eta_earliest_in_days" in o]
    if alle:
        v["eta_overall_earliest_in_days"] = min(alle)
        v["eta_overall_url"] = next(o["url"] for o in offers if o.get("eta_earliest_in_days") == min(alle))
    if best:
        u = best["unit_price_at_need"] * rate(best)
        v.update(best_auth_dist=best["distributor"], best_auth_mpn=cand, best_auth_unit_usd=round(u, 5),
                 best_auth_ext_usd=round(u * best["order_qty"], 4), best_auth_url=best["url"],
                 price_ratio=round(u / ref_usd, 3) if ref_usd else None)
    return v


def standard_offers(line_id, role, cand, r, need, base, *, factory_only=False, lead=None, pool=None, n=None):
    pool = pool or STANDARD
    sellers = r.sample(pool, min(len(pool), n or r.randint(3, 5)))
    out = []
    for s in sellers:
        if factory_only:
            out.append(offer(line_id, role, cand, s, r, need=need, base_usd=base, stock=0, lead_weeks=lead or 20,
                             incoming=r.choice([None, None, 60, 90])))
        else:
            stock = int(need * r.choice([2, 5, 20, 60, 250, 900]) + r.randint(0, 40))
            out.append(offer(line_id, role, cand, s, r, need=need, base_usd=base, stock=stock, lead_weeks=lead))
    return out


def brokers(line_id, role, cand, r, need, base, n=2):
    return [offer(line_id, role, cand, s, r, need=need, base_usd=base, stock=int(need * r.choice([3, 8, 20])) + r.randint(0, 9))
            for s in r.sample(BROKERS, n)]


def checks(line_id, role, cand, v, offers, r):
    best = v.get("best_auth_url")
    out = []
    for o in offers:
        if o["url"] != best:
            continue
        changed = r.random() < 0.2
        out.append({"line_id": line_id, "role": role, "search_mpn": cand, "url": o["url"], "distributor": o["distributor"],
                    "check_status": "changed" if changed else "confirmed", "prev_stock_n": o["stock_n"],
                    "fresh_stock_n": int(o["stock_n"] * (0.8 if changed else 1)), "prev_unit_price": o["unit_price_at_need"],
                    "fresh_unit_price": round(o["unit_price_at_need"] * (1.04 if changed else 1), 5),
                    "fresh_evidence": [f"{o['distributor']} page re-read: {int(o['stock_n'] * (0.8 if changed else 1)):,} pcs"]})
    return out


def risk(line, term, kind, r, state):
    """(category, severity, score, headline, detail, action, needs_attention) or None; state: obsolete | factory | alt | ok"""
    q = line["qty_per_board"]
    if state == "obsolete":
        return ("lifecycle", "high", 95, f"{term} is obsolete", "The manufacturer has ended production; only brokers hold stock, at several times the list price.",
                "Switch to one of the proposed replacements and re-check the footprint.", True)
    if state == "factory":
        return ("lead_time", "high", 80, f"{term}: no stock, long factory lead time", "No standard seller has stock; the earliest delivery is the factory lead time.",
                "Order early or take a drop-in alternative.", True)
    if term in ("G-TWI3-100EE",):
        return ("single_source", "high", 95, "Single source for a 600 USD drive", "Only one standard seller lists it; no second source exists for this module.",
                "Place the order early and keep a spare.", True)
    if kind == "generic":
        score = r.choice((25, 45, 45, 65))
        cat = "thin_stock" if score < 65 else "single_source"
        return (cat, "low" if score < 40 else "medium", score, f"{term}: LCSC is the only seller checked", "Generic line, priced on LCSC only (ships from China, about 9 days).",
                "Accept, or pick a part number from a EU distributor.", False)
    score = r.choice((45, 65, 65, 65, 80, 80))
    cat = {45: "thin_stock", 65: "single_source", 80: "lead_time"}[score]
    heads = {"thin_stock": "Stock covers the need but not much more", "single_source": "Few standard sellers",
             "lead_time": f"Long factory lead time"}
    return (cat, "high" if score >= 70 else "medium", score, f"{term}: {heads[cat].lower()}", f"Scored {score} of 100 on stock depth, seller count and lead time.",
            "Order with the rest of the board." if score < 70 else "Place the order early.", score >= 80)


def build():
    rows = list(csv.DictReader(open(os.path.join(HERE, f"{NAME}.bom.csv"), encoding="utf-8")))
    lines, findings = [], []
    for i, row in enumerate(rows, 1):
        term, qty, kind = row["mpn"], int(row["qty"]), row["kind"]
        line = {"line_id": i, "mpn": term, "qty_per_board": qty, "description": row["description"] or None, "kind": kind, "stages": {}}
        r = rng_for(NAME, term)
        need = qty * BUILD_QTY
        st = line["stages"]
        state = "ok"
        if kind == "generic":
            cands = GEN[term]
            all_offers, verdicts = [], []
            for cand, maker, usd in cands:
                lead = 50 if cand in ("742792651", "742792514") else None
                stock = 0 if lead else int(need * r.choice([40, 200, 900]) + 500)
                moq = 100 if usd < 0.05 else 1
                o = offer(i, "generic_match", cand, "LCSC", r, need=need, base_usd=usd, stock=stock, lead_weeks=lead, moq=moq)
                o["search_mpn"], o["offered_mpn"] = cand, cand
                all_offers.append(o)
            best_cand = next(o for o in all_offers if o["stock_n"] >= need)
            v = verdict(i, "generic_match", best_cand["search_mpn"], [best_cand], need, best_cand["unit_price_at_need"])
            v["mpn"] = best_cand["search_mpn"]
            st["S3"], st["S4"] = all_offers, [v]
            maker = next(m for c, m, _ in cands if c == best_cand["search_mpn"])
            st["S1"] = [{"bom_mpn": term, "orderable_mpn": best_cand["search_mpn"], "manufacturer": maker, "package": term.split()[-1],
                         "function": row["description"].lower(), "lifecycle": "ACTIVE", "n_pages": 3, "median_usd_unit_price": cands[0][2],
                         "lifecycle_sources": [{"u": best_cand["url"], "raw": "Active", "ev": "In production"}],
                         "datasheet_url": best_cand["url"], "product_url": best_cand["url"]}]
            ref = cands[0][2]
            picks = [(best_cand["search_mpn"], [best_cand], v)]
        else:
            maker, desc, pkg, life, ref, lead = P[term]
            orderable = ORDERABLE.get(term, term)
            st["S1"] = [{"bom_mpn": term, "orderable_mpn": orderable, "manufacturer": maker, "package": pkg, "function": desc,
                         "lifecycle": life, "n_pages": r.randint(3, 9), "median_usd_unit_price": ref,
                         "lifecycle_sources": [{"u": DK + term, "raw": {"OBSOLETE": "Obsolete", "ACTIVE": "Active"}[life], "ev": f"Part status: {life.title()}"}],
                         "datasheet_url": DK + term, "product_url": DK + term}]
            if life == "OBSOLETE":
                state = "obsolete"
                std = [offer(i, "original", orderable, s, r, need=need, base_usd=ref, stock=0) for s in r.sample(STANDARD, 2)]
                st["S3"] = std
                v = verdict(i, "original", orderable, std, need, ref)
                st["S4"] = [v]
                bro = brokers(i, "original", orderable, r, need, ref, 2)
                st["S3B"] = bro
                offers_for_check = std + bro
            else:
                factory = term in FACTORY_ONLY
                if factory:
                    state = "factory"
                pool = ONLY.get(term)
                offs = standard_offers(i, "original", orderable, r, need, ref, factory_only=factory, lead=lead, pool=pool,
                                       n=len(pool) if pool else None)
                st["S3"] = offs
                v = verdict(i, "original", orderable, offs, need, ref)
                st["S4"] = [v]
                offers_for_check = offs
                if factory:
                    bro = brokers(i, "original", orderable, r, need, ref, 2)
                    st["S3B"] = bro
                    offers_for_check = offs + bro
            st["S8"] = checks(i, "original", orderable, v, offers_for_check, r)
            if term in ALTS:
                alts, alt_offers, alt_verdicts = [], [], []
                for mpn, amaker, drop, usd, alead, apkg, diffs, evid in ALTS[term]:
                    alts.append({"mpn": term, "search_mpn": mpn, "alt_manufacturer": amaker, "drop_in": drop,
                                 "tag_basis": "datasheet and manufacturer cross-reference", "diff_class": "none" if drop == "drop_in" else "minor" if drop == "drop_in_check" else "major",
                                 "pkg_match": "yes" if drop != "not_drop_in" or "SOT-223" in apkg else "no", "alt_pkg": apkg, "orderable": True,
                                 "relations": "manufacturer-listed replacement", "compat": diffs.split(".")[0] + ".", "diffs": diffs,
                                 "n_pages": r.randint(3, 8), "n_hosts": r.randint(2, 4), "evidence": [evid],
                                 "urls": [DK + mpn]})
                    in_stock = alead <= 20 or r.random() < 0.5
                    offs = standard_offers(i, "alternative", mpn, r, need, usd, factory_only=not in_stock, lead=alead, n=3)
                    alt_offers += offs
                    alt_verdicts.append(verdict(i, "alternative", mpn, offs, need, usd))
                st["S5"], st["S6"], st["S6V"] = alts, alt_offers, alt_verdicts
                if state == "ok":
                    state = "alt"
        line["_state"] = state
        c = risk(line, term, kind, r, state)
        findings.append({"ref_line": i, "title": term, "category": c[0], "severity": c[1], "score": c[2], "headline": c[3],
                         "detail": c[4], "action": c[5], "needs_attention": c[6]})
        lines.append(line)
    for l in lines:
        l.pop("_state", None)
    n_red = sum(1 for f in findings if f["score"] >= 70)
    summary = (f"{len(findings)} lines scored. {n_red} are red: obsolete parts, parts with no stock at standard sellers and a single-source module. "
               "Most other lines sit at medium-high risk because stock depth and seller counts are thin.")
    return {"name": NAME, "bom_name": "board", "build_qty": BUILD_QTY, "destination": DEST,
            "note": "demo data: semi-synthetic, loaded by `python -m sourcer demo`",
            "risk": {"summary": summary, "findings": findings}, "lines": lines}


if __name__ == "__main__":
    ds = build()
    out = os.path.join(HERE, f"{NAME}.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(ds, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")
    n_alt = sum(1 for l in ds["lines"] if l["stages"].get("S5"))
    sc = {}
    for f_ in ds["risk"]["findings"]:
        sc[f_["score"]] = sc.get(f_["score"], 0) + 1
    print(f"{out}: {len(ds['lines'])} lines, {n_alt} with alternatives, risk scores {dict(sorted(sc.items()))}")
