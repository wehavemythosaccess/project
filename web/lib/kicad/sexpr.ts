// Reader for KiCad's S-expression files (.kicad_sch, .kicad_pro is JSON). A list is an array whose
// first item is usually its keyword, e.g. ["at", "10", "20", "0"]; atoms stay strings.

export type Sx = string | Sx[];

export function parseSexpr(text: string): Sx[] {
  const root: Sx[] = [];
  const stack: Sx[][] = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "(") {
      const list: Sx[] = [];
      stack[stack.length - 1].push(list);
      stack.push(list);
      i++;
    } else if (c === ")") {
      if (stack.length > 1) stack.pop();
      i++;
    } else if (c === '"') {
      let s = "";
      i++;
      while (i < n && text[i] !== '"') {
        if (text[i] === "\\" && i + 1 < n) {
          const e = text[i + 1];
          s += e === "n" ? "\n" : e === "t" ? "\t" : e;
          i += 2;
        } else s += text[i++];
      }
      i++;
      stack[stack.length - 1].push(s);
    } else if (c === " " || c === "\n" || c === "\r" || c === "\t") {
      i++;
    } else {
      let j = i;
      while (j < n && !" \n\r\t()\"".includes(text[j])) j++;
      stack[stack.length - 1].push(text.slice(i, j));
      i = j;
    }
  }
  return root;
}

export const isList = (x: Sx | undefined): x is Sx[] => Array.isArray(x);

/** Child lists of `node` with keyword `key`. */
export const all = (node: Sx[], key: string): Sx[][] =>
  node.filter((c): c is Sx[] => Array.isArray(c) && c[0] === key);

/** First child list of `node` with keyword `key`. */
export const one = (node: Sx[] | undefined, key: string): Sx[] | undefined =>
  node?.find((c): c is Sx[] => Array.isArray(c) && c[0] === key);

/** The atom at `index` of a list, as string. */
export const atom = (node: Sx[] | undefined, index = 1): string => {
  const v = node?.[index];
  return typeof v === "string" ? v : "";
};

export const num = (node: Sx[] | undefined, index = 1, fallback = 0): number => {
  const v = Number(atom(node, index));
  return Number.isFinite(v) ? v : fallback;
};

/** "(hide yes)", a bare "hide" atom (KiCad 7 and older) or "(effects ... (hide yes))". */
export function hidden(node: Sx[] | undefined): boolean {
  if (!node) return false;
  if (node.includes("hide")) return true;
  const h = one(node, "hide");
  if (h) return atom(h) !== "no";
  const effects = one(node, "effects");
  return effects ? hidden(effects) : false;
}
