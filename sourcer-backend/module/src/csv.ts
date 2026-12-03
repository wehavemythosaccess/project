// Pure BOM CSV parser (no SpacetimeDB imports). Used by the upload_bom_csv reducer.

export class CsvError extends Error {}

export interface ParsedLine {
  lineId: number;
  mpn: string;
  qtyPerBoard: number;
  description: string | undefined;
  refPriceUsd: number | undefined;
  kind: 'mpn' | 'generic'; // generic: no manufacturer part number, `mpn` holds a spec such as "100nF 0402"
}
export interface ParsedBom {
  lines: ParsedLine[];
  csvRows: number; // data rows read (non-blank rows after the header)
}

export const MAX_CSV_CHARS = 1_000_000;
export const MAX_CSV_LINES = 500;

const MPN_COLS = ['mpn', 'partnumber', 'partno', 'manufacturerpartnumber', 'mfrpartnumber', 'mfgpartnumber', 'mfrpn', 'mpnpartno', 'part'];
const QTY_COLS = ['qty', 'quantity', 'qtyperboard', 'count', 'amount'];
const DESC_COLS = ['description', 'desc', 'value', 'comment'];
const PRICE_COLS = ['refprice', 'refpriceusd', 'unitprice', 'price', 'targetprice'];
const KIND_COLS = ['kind', 'type'];
const REF_COLS = ['refs', 'references', 'designator', 'designators', 'refdes', 'reference'];

const normHeader = (h: string) => h.toLowerCase().replace(/[\s_.\-]/g, '');

function pickDelimiter(text: string): string {
  const nl = text.search(/\r|\n/);
  let first = nl < 0 ? text : text.slice(0, nl);
  // the header line may be preceded by blank lines
  if (first.trim() === '') {
    const m = /[^\r\n]+/.exec(text);
    first = m ? m[0] : '';
  }
  let best = ',';
  let bestN = -1;
  for (const d of [',', ';', '\t']) {
    const c = first.split(d).length - 1;
    if (c > bestN) {
      best = d;
      bestN = c;
    }
  }
  return best;
}

function parseRows(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let touched = false; // anything seen in the current row
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    touched = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      touched = true;
    } else if (ch === delim) {
      endField();
      touched = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (touched || field !== '') endRow();
    } else {
      field += ch;
      touched = true;
    }
  }
  if (touched || field !== '') endRow();
  return rows;
}

const VALUE_TOKEN = /^(?:\d+(?:[.,]\d+)?\s*(?:[pnuµm]?[fh]|[kmg]?ohm|ω|[rkmgpnuµ])|\d+[rkmgpnuµ]\d*)$/i;
const QUALIFIER_TOKEN = /^(?:(?:0201|0402|0603|0805|1005|1206|1210|1812|2010|2512)[a-z]*|±?\d+(?:\.\d+)?%|\d+v|x7r|x5r|x7s|np0|c0g|y5v|smd|smt)$/i;
const PASSIVE_WORDS = /resistor|capacitor|inductor|\bled\b|ferrite/i;

// Guess whether a part number cell is a spec of a passive part instead of a manufacturer part number.
export function guessKind(term: string, description: string | undefined): 'mpn' | 'generic' {
  const tokens = term.trim().replace(/(\d)\s+(?=[a-zµΩω])/gi, '$1').split(/\s+/).filter((x) => x); // "22 uF" -> "22uF"
  if (tokens.length > 0 && VALUE_TOKEN.test(tokens[0]) && tokens.slice(1).every((x) => QUALIFIER_TOKEN.test(x)))
    return 'generic';
  const hasPartToken = term.split(/[^A-Za-z0-9]+/).some((x) => x.length >= 6 && /[A-Za-z]/.test(x) && /[0-9]/.test(x));
  if (description && PASSIVE_WORDS.test(description) && !hasPartToken) return 'generic';
  return 'mpn';
}

function parsePrice(raw: string): number | undefined {
  let s = raw.replace(/[^0-9.,\-]/g, '');
  if (!s) return undefined;
  if (s.includes(',') && !s.includes('.')) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const v = Number(s);
  return Number.isFinite(v) ? v : undefined;
}

export function parseBomCsv(input: string): ParsedBom {
  if (input.length > MAX_CSV_CHARS) throw new CsvError(`CSV is too large (${input.length} characters, limit ${MAX_CSV_CHARS})`);
  const text = input.replace(/^﻿/, '');
  const delim = pickDelimiter(text);
  const rows = parseRows(text, delim).filter((r) => r.some((c) => c.trim() !== ''));
  if (rows.length === 0) throw new CsvError('CSV is empty');
  const header = rows[0].map((h) => h.trim());
  const norm = header.map(normHeader);
  const find = (names: string[]) => {
    for (const n of names) {
      const i = norm.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const iMpn = find(MPN_COLS);
  if (iMpn < 0) throw new CsvError(`no part number column found; headers: ${header.map((h) => `"${h}"`).join(', ')}`);
  const iQty = find(QTY_COLS);
  const iDesc = find(DESC_COLS);
  const iPrice = find(PRICE_COLS);
  const iRefs = find(REF_COLS);
  const iKind = find(KIND_COLS);

  const data = rows.slice(1);
  const byMpn = new Map<string, ParsedLine>();
  const lines: ParsedLine[] = [];
  for (const r of data) {
    const cell = (i: number) => (i >= 0 && i < r.length ? r[i].trim() : '');
    const mpn = cell(iMpn);
    if (!mpn) continue;
    let qty = 1;
    if (iQty >= 0) {
      const q = cell(iQty);
      if (/^\d+$/.test(q) && Number(q) > 0) qty = Number(q);
    } else if (iRefs >= 0) {
      const n = cell(iRefs).split(/[,\s;]+/).filter((x) => x).length;
      if (n > 0) qty = n;
    }
    const desc = cell(iDesc) || undefined;
    const price = iPrice >= 0 ? parsePrice(cell(iPrice)) : undefined;
    const kindCell = cell(iKind).toLowerCase();
    const kind: 'mpn' | 'generic' = kindCell === 'generic' || kindCell === 'mpn' ? kindCell : guessKind(mpn, desc);
    const key = mpn.toLowerCase();
    const prev = byMpn.get(key);
    if (prev) {
      prev.qtyPerBoard += qty;
      if (prev.description === undefined) prev.description = desc;
      if (prev.refPriceUsd === undefined) prev.refPriceUsd = price;
    } else {
      const line: ParsedLine = { lineId: lines.length + 1, mpn, qtyPerBoard: qty, description: desc, refPriceUsd: price, kind };
      byMpn.set(key, line);
      lines.push(line);
    }
  }
  if (lines.length === 0) throw new CsvError('no usable rows in CSV (every part number is empty)');
  if (lines.length > MAX_CSV_LINES) throw new CsvError(`too many lines: ${lines.length}, limit ${MAX_CSV_LINES}`);
  return { lines, csvRows: data.length };
}
