import { describe, expect, it } from "vitest";
import { buildFinders, ibanValid, luhn } from "./pii";
import { buildQuery, findInDoc, matchesInPage, rectsForRange } from "./search";
import type { PageText } from "./pdf";

function page(parts: string[]): PageText {
  // One item per part, 10pt per character, laid out on one line.
  let text = "";
  const items = parts.map((s, i) => {
    const item = { str: s, x: i * 1000, y: 700, w: s.length * 10, h: 12, start: text.length };
    text += s;
    return item;
  });
  return { page: 1, text, items };
}

describe("validators", () => {
  it("luhn accepts real card numbers and rejects look-alikes", () => {
    expect(luhn("4111111111111111")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
  });
  it("iban mod-97", () => {
    expect(ibanValid("GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(ibanValid("GB82 WEST 1234 5698 7654 33")).toBe(false);
  });
});

describe("PII presets", () => {
  const run = (preset: Parameters<typeof buildFinders>[0], text: string) => matchesInPage(page([text]), buildFinders(preset)).map((m) => m.text);

  it("finds emails", () => {
    expect(run({ presets: ["email"] }, "write to anna.k@example.org or bob@x.io today")).toEqual(["anna.k@example.org", "bob@x.io"]);
  });
  it("only flags cards that pass the Luhn check", () => {
    expect(run({ presets: ["creditCard"] }, "card 4111 1111 1111 1111, order 1234 5678 9012 3456")).toEqual(["4111 1111 1111 1111"]);
  });
  it("finds IBANs and ignores invalid ones", () => {
    expect(run({ presets: ["iban"] }, "pay GB82 WEST 1234 5698 7654 32 not GB00 AAAA 0000 0000 0000 00")).toEqual(["GB82 WEST 1234 5698 7654 32"]);
  });
  it("rejects IPs with octets over 255", () => {
    expect(run({ presets: ["ipAddress"] }, "10.0.0.1 and 999.1.1.1")).toEqual(["10.0.0.1"]);
  });
  it("custom phrases are matched literally", () => {
    expect(run({ phrases: ["a.b (c)"] }, "x a.b (c) y aXb (c)")).toEqual(["a.b (c)"]);
  });
  it("reports a bad pattern in plain words", () => {
    expect(() => buildFinders({ patterns: ["(unclosed"] })).toThrow(/not a valid regular expression/);
  });
});

describe("rectsForRange", () => {
  it("places a match proportionally inside one item", () => {
    const pt = page(["hello world"]);
    const [r] = rectsForRange(pt, 6, 11); // "world"
    expect(r[0]).toBeCloseTo(60);
    expect(r[2]).toBeCloseTo(110);
  });
  it("spans several items and skips the ones it does not touch", () => {
    const pt = page(["abc", "def", "ghi"]);
    const rects = rectsForRange(pt, 2, 7); // c | def | g
    expect(rects).toHaveLength(3);
    expect(rects[1][0]).toBeCloseTo(1000);
  });
  it("pads", () => {
    const [a] = rectsForRange(page(["abc"]), 0, 3, 0);
    const [b] = rectsForRange(page(["abc"]), 0, 3, 2);
    expect(b[0]).toBe(a[0] - 2);
    expect(b[3]).toBe(a[3] + 2);
  });
});

describe("buildQuery", () => {
  it("escapes plain text and honours case", () => {
    const pt = page(["Total: $5.00 (USD)"]);
    expect(matchesInPage(pt, [buildQuery("$5.00 (usd)", {})])).toHaveLength(1);
    expect(matchesInPage(pt, [buildQuery("$5.00 (usd)", { caseSensitive: true })])).toHaveLength(0);
  });
  it("supports regex", () => {
    expect(matchesInPage(page(["a1 b22 c333"]), [buildQuery("\\d{2,}", { regex: true })]).map((m) => m.text)).toEqual(["22", "333"]);
  });
});

describe("cancelling a search", () => {
  // A document of 100 pages that each hold the word "needle".
  const fakeDoc = (onPage?: (n: number) => void) => ({
    numPages: 100,
    getPage: async (n: number) => {
      onPage?.(n);
      return { getTextContent: async () => ({ items: [{ str: "needle", transform: [1, 0, 0, 1, 10, 10], width: 30, height: 10, hasEOL: false }] }), cleanup() {} };
    },
  }) as never;
  const finders = () => [buildQuery("needle", {})];

  it("stops where it is and returns what was found so far", async () => {
    const signal = { cancelled: false };
    const got = await findInDoc(fakeDoc(), finders(), { signal, onProgress: (p) => { if (p === 5) signal.cancelled = true; } });
    expect(got.map((m) => m.page)).toEqual([1, 2, 3, 4, 5]);
  });

  it("reads every page when not cancelled", async () => {
    expect(await findInDoc(fakeDoc(), finders(), { limit: 1000 })).toHaveLength(100);
  });
});
