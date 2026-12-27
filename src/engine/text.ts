/** Small, dependency-free text helpers. Deterministic and shared by browser + tests. */

export const STOPWORDS = new Set(
  `a about above after again against all also am an and any anything are aren't as at be because been
  before being below between both but by can can't cannot could couldn't did didn't do does doesn't doing
  don't down during each either else even ever every few for from further get gets got had hadn't has hasn't
  have haven't having he her here hers herself him himself his how however i if in into is isn't it it's its
  itself just least less let like likely many may me might more most much must mustn't my myself near need
  neither never no nor not nothing now of off often on once one only or other others ought our ours
  ourselves out over own per perhaps quite rather really same say says she should shouldn't since so some
  something sometimes still such than that that's the their theirs them themselves then there there's
  therefore these they this those though through thus to too toward towards under unless until up upon us
  use used using very via was wasn't way we well were weren't what whatever when where whether which while
  who whom why will with within without won't would wouldn't yet you your yours yourself yourselves
  lot lots kind sort actually basically simply thing things stuff going goes go went make makes made
  making take takes took give gives gave given come comes came see sees saw look looks looked know knows
  knew think thinks thought tell tells told want wants wanted try tries tried also get gets getting
  another each every either one two three first second next last new old good bad big small
  etc ie eg maybe probably usually generally often always almost enough quite just really
  someone something anyone everything anything someone somebody everybody everyone people person
  called call calls known name example examples instance case cases please thanks thank hi hello dear`
    .split(/\s+/)
    .filter(Boolean),
);

const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\be\.g\./gi, "eg\u0000"],
  [/\bi\.e\./gi, "ie\u0000"],
  [/\bvs\./gi, "vs\u0000"],
  [/\betc\./gi, "etc\u0000"],
  [/\bDr\./g, "Dr\u0000"],
  [/\bMr\./g, "Mr\u0000"],
  [/\bMrs\./g, "Mrs\u0000"],
  [/\bMs\./g, "Ms\u0000"],
  [/\bSt\./g, "St\u0000"],
];

function protect(text: string): { text: string; restore: (s: string) => string } {
  const saved: string[] = [];
  let out = text;
  for (const [re] of ABBREVIATIONS) {
    out = out.replace(re, (match) => {
      saved.push(match);
      return `\u0000${saved.length - 1}\u0002`;
    });
  }
  return {
    text: out,
    restore: (s) => s.replace(/\u0000(\d+)\u0002/g, (_m, i: string) => saved[Number(i)] ?? ""),
  };
}

/** Split prose into sentences, keeping abbreviations and decimals intact. */
export function splitSentences(text: string): string[] {
  const cleanRaw = text.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (!cleanRaw) return [];
  const { text: clean, restore } = protect(cleanRaw);
  const out: string[] = [];
  for (const paragraph of clean.split(/\n+/)) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    // Protect decimals (e.g. $19.99) before splitting on periods.
    const pieces = trimmed.replace(/(\d)\.(\d)/g, "$1\u0001$2").split(/(?<=[.!?])["')\]]*\s+/);
    for (const piece of pieces) {
      const sentence = restore(piece.replace(/\u0001/g, ".")).trim();
      if (sentence) out.push(sentence);
    }
  }
  return out;
}

/** Lowercase word tokens, keeping internal apostrophes and hyphens. */
export function words(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
  return normalized.match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) ?? [];
}

/** Lowercase alphanumeric-only normalization for phrase matching. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9']+/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Very light stemmer: enough to match plurals and common verb endings. */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) w = w.slice(0, -1);
  if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  return w;
}

export function contentWords(text: string): string[] {
  return words(text).filter((w) => !STOPWORDS.has(w) && !/^\d+$/.test(w) && w.length >= 2);
}

/** True when a keyword (word or phrase) appears in a normalized text. */
export function keywordFound(keyword: string, normalizedText: string): boolean {
  const kw = normalize(keyword).replace(/\s*\*\s*$/, "");
  if (!kw) return false;
  if (keyword.trim().endsWith("*")) {
    if (kw.includes(" ")) return ` ${normalizedText} `.includes(` ${kw}`);
    return normalizedText.split(" ").some((t) => t.startsWith(kw));
  }
  if (kw.includes(" ")) return ` ${normalizedText} `.includes(` ${kw} `);
  const target = stem(kw);
  const tokens = normalizedText.split(" ").filter(Boolean);
  return tokens.some((t) => t === kw || stem(t) === target);
}

/** True when any keyword is present. */
export function hasAny(text: string, keywords: string[]): boolean {
  const norm = normalize(text);
  return keywords.some((kw) => keywordFound(kw, norm));
}

export function truncate(text: string, max = 170): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[,;:.\s]+$/, "") + "\u2026";
}

/** Format integer cents as $1,234.56 */
export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  return `${sign}$${(abs / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Whole days between two ISO dates (b - a), floored. */
export function daysBetween(a: string, b: string): number {
  const ms = new Date(b).getTime() - new Date(a).getTime();
  return Math.floor(ms / 86_400_000);
}

/** Add days to an ISO date string. */
export function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * 86_400_000).toISOString();
}

/** Human date like "21 Dec 2026". */
export function prettyDate(iso: string | undefined): string {
  if (!iso) return "\u2014";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
