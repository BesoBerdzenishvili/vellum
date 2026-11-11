// Personal-data presets for redaction. Each preset is a regex plus an optional validator that rejects
// look-alikes (an order number is not a credit card). Presets favour recall: marks are reviewed before they are applied.

export type PiiPreset = "email" | "phone" | "ssn" | "creditCard" | "iban" | "ipAddress" | "date";

interface Preset {
  label: string;
  pattern: string;
  validate?: (match: string) => boolean;
}

export function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return digits.length >= 12 && sum % 10 === 0;
}

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

export const PRESETS: Record<PiiPreset, Preset> = {
  email: { label: "Email addresses", pattern: String.raw`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}` },
  phone: {
    label: "Phone numbers",
    pattern: String.raw`(?<![\w.])(?:\+\d{1,3}[\s.\-]?)?(?:\(\d{2,4}\)[\s.\-]?)?\d{2,4}[\s.\-]\d{2,4}[\s.\-]?\d{2,4}(?:[\s.\-]?\d{2,4})?(?![\w])`,
    validate: (m) => {
      const n = m.replace(/\D/g, "").length;
      // 7–15 digits, and not a date or an ISO date.
      return n >= 7 && n <= 15 && !/^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}$/.test(m) && !/^\d{4}-\d{2}-\d{2}$/.test(m);
    },
  },
  ssn: { label: "US Social Security numbers", pattern: String.raw`\b\d{3}-\d{2}-\d{4}\b`, validate: (m) => !m.startsWith("000") && !m.startsWith("666") && !m.startsWith("9") },
  creditCard: {
    label: "Card numbers",
    pattern: String.raw`\b(?:\d[ \-]?){12,18}\d\b`,
    validate: (m) => luhn(m.replace(/[ \-]/g, "")),
  },
  iban: { label: "IBANs", pattern: String.raw`\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b`, validate: ibanValid },
  ipAddress: {
    label: "IP addresses",
    pattern: String.raw`\b(?:\d{1,3}\.){3}\d{1,3}\b`,
    validate: (m) => m.split(".").every((o) => Number(o) <= 255),
  },
  date: { label: "Dates", pattern: String.raw`\b(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{4}-\d{2}-\d{2})\b` },
};

export interface Finder {
  regex: RegExp;
  validate?: (m: string) => boolean;
}

export function buildFinders(opts: { presets?: PiiPreset[]; patterns?: string[]; phrases?: string[] }): Finder[] {
  const out: Finder[] = [];
  for (const p of opts.presets ?? []) {
    const preset = PRESETS[p];
    if (preset) out.push({ regex: new RegExp(preset.pattern, "g"), validate: preset.validate });
  }
  for (const src of opts.patterns ?? []) {
    try {
      out.push({ regex: new RegExp(src, "gi") });
    } catch {
      throw new Error(`"${src}" is not a valid regular expression.`);
    }
  }
  for (const phrase of opts.phrases ?? []) {
    if (phrase) out.push({ regex: new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") });
  }
  return out;
}
