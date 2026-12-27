import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { EntityType } from "@eei/core";
import { createPatternDetector, detectDirectPatterns } from "./patterns.js";

const detector = createPatternDetector({ defaultPhoneCountry: "IT" });
const sig = () => new AbortController().signal;

async function spans(text: string, type: EntityType): Promise<string[]> {
  const ds = await detector.detect(text, sig());
  return ds.filter((d) => d.type === type).map((d) => text.slice(d.start, d.end));
}

describe("pattern detector", () => {
  it("detects EMAIL", async () => {
    expect(await spans("mail marco.rossi@example.it now", "EMAIL")).toEqual(["marco.rossi@example.it"]);
  });
  it("detects EMAIL with a percent-encoded @", async () => {
    expect(await spans("a marco.rossi%40example.it, b marco%2540example.it.", "EMAIL")).toEqual([
      "marco.rossi%40example.it",
      "marco%2540example.it",
    ]);
  });
  it("detects a URL that holds an address, plain or encoded, as one URL", async () => {
    const address = "marco.rossi@example.it";
    const base64 = Buffer.from(`{"e":"${address}","n":"?>~"}`).toString("base64");
    const urls = [
      `https://n.example/u/${address}/stop`,
      "https://n.example/u/marco.rossi%40example.it",
      "https://n.example/u/marco.rossi%2540example.it/%zz%",
      `https://n.example/u/${encodeURIComponent(base64)}`,
      `https://n.example/u/${Buffer.from(address).toString("hex").toUpperCase()}/stop`,
      `www.n.example/${Buffer.from(encodeURIComponent(address)).toString("base64url")}`,
    ];
    for (const url of urls) expect(await spans(`see ${url}, ok`, "URL")).toEqual([url]);
  });
  it("detects encoded addresses outside URLs", async () => {
    const base64 = Buffer.from("marco.rossi@example.it").toString("base64url");
    expect(await spans(`ref ${base64}.`, "EMAIL")).toEqual([base64]);
  });
  it("leaves long slugs, UUIDs, hashes and random IDs alone", async () => {
    const paths = [
      "how-to-choose-the-right-insurance-for-your-small-business-in-2026",
      "Come_Scegliere_La_Migliore_Assicurazione_Per_La_Tua_Azienda",
      "caff%C3%A8-e-citt%C3%A0-100%25-italiano",
      "InternationalizationAndLocalizationQuarterlyAtlas",
    ];
    for (let i = 0; i < 3000; i++) {
      const hash = createHash("sha256").update(String(i));
      const hex = hash.copy().digest("hex");
      paths.push(hex.slice(0, 40), hash.digest("base64url"));
      paths.push(hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, "$1-$2-$3-$4-$5"));
    }
    const t = paths.map((path) => `https://acme.example/docs/${path}/view www.acme.example/${path}`).join("\n");
    const found = (await detector.detect(t, sig())).filter((d) => d.type === "URL" || d.type === "EMAIL");
    expect(found.map((d) => t.slice(d.start, d.end))).toEqual([]);
  });
  it("detects PHONE", async () => {
    expect(await spans("call +39 347 123 4567", "PHONE")).toEqual(["+39 347 123 4567"]);
  });
  it("detects UK and US national-format phones when the default country is IT", async () => {
    expect(await spans("text me on 07400 123456 or 07400123456", "PHONE")).toEqual(["07400 123456", "07400123456"]);
    expect(await spans("call (201) 555-0123 or 2015550123.", "PHONE")).toEqual(["(201) 555-0123", "2015550123"]);
  });
  it("does not read order, invoice or SKU numbers as fallback-country phones", async () => {
    const t = "Order #48213907, SKU 7790-4412-0098, invoice 20241103-0042, release 2024.11.03";
    expect(await spans(t, "PHONE")).toEqual([]);
  });
  it("detects prefixed account and customer IDs", async () => {
    expect(await spans("lock the account ACC-36550882 now", "ACCOUNT")).toEqual(["ACC-36550882"]);
    expect(await spans("Riferimento: CUST-0012345.", "ACCOUNT")).toEqual(["CUST-0012345"]);
  });
  it("detects account numbers written in groups after an account keyword", async () => {
    expect(await spans("My account number is member no. 6478 4128 and", "ACCOUNT")).toEqual(["6478 4128"]);
    expect(await spans("l'account conto n. 0487 2777 1234.", "ACCOUNT")).toEqual(["0487 2777 1234"]);
    expect(await spans("customer 12 34 56, account 24 7 support", "ACCOUNT")).toEqual([]);
  });
  it("detects medical record numbers", async () => {
    expect(await spans("Paziente di 71 anni, cartella n. 948187.", "ACCOUNT")).toEqual(["948187"]);
    expect(await spans("medical record number 0149718", "ACCOUNT")).toEqual(["0149718"]);
  });
  it("detects bare account numbers after an account keyword", async () => {
    expect(await spans("My account number is 12345678.", "ACCOUNT")).toEqual(["12345678"]);
    expect(await spans("customer no. 0044-1923-77 please", "ACCOUNT")).toEqual(["0044-1923-77"]);
    expect(await spans("il numero di conto 98765432 e il codice cliente: 5550123", "ACCOUNT")).toEqual(["98765432", "5550123"]);
  });
  it("leaves tickets, orders, SKUs and short references alone", async () => {
    const t = "Ticket INC-20931, Order #48213907, SKU 7790-4412-0098, build 4.2.17, account since 2019";
    expect(await spans(t, "ACCOUNT")).toEqual([]);
  });
  it("detects IBAN", async () => {
    expect(await spans("IBAN IT60 X054 2811 1010 0000 0123 456", "IBAN")).toEqual(["IT60 X054 2811 1010 0000 0123 456"]);
  });
  it("shrinks an IBAN candidate that swallowed trailing text", async () => {
    expect(await spans("IT60 X054 2811 1010 0000 0123 456 AB12 CD34", "IBAN")).toEqual(["IT60 X054 2811 1010 0000 0123 456"]);
  });
  it("shrinks an IBAN candidate that swallowed 1-3 trailing characters", async () => {
    expect(await spans("IT60 X054 2811 1010 0000 0123 456 AB", "IBAN")).toEqual(["IT60 X054 2811 1010 0000 0123 456"]);
  });
  it("detects a lowercase IBAN", async () => {
    expect(await spans("iban it60x0542811101000000123456 ok", "IBAN")).toEqual(["it60x0542811101000000123456"]);
  });
  it("detects a card followed by extra digits", async () => {
    expect(await spans("card 4111 1111 1111 1111 123", "CARD")).toEqual(["4111 1111 1111 1111"]);
  });
  it("detects hyphenated ages", async () => {
    expect(await spans("a 47-year-old engineer", "AGE")).toEqual(["47-year-old"]);
  });
  it("throws on an unsupported phone country", () => {
    expect(() => createPatternDetector({ defaultPhoneCountry: "ZZ" })).toThrow();
    expect(() => detectDirectPatterns("x", "ZZ")).toThrow();
  });
  it.each([
    ["no @", "a"],
    ["encoded @", "%40"],
    ["encoded @ with domains", "a%40a."],
    ["re-encoded percent signs", "%25"],
    ["percent signs", "%"],
    ["dots after an encoded @", "a.", "a%40"],
    ["bounce addresses", "a=a."],
    ["dots after =", "a.", "a="],
    ["entities", "&#64;"],
    ["base64", "QGEu"],
    ["base64 in a URL", "QGEu", "https://x.example/"],
    ["percent signs in a URL", "%25", "https://x.example/"],
    ["= in a URL", "a=", "https://x.example/"],
    ["dots after = in a URL", "a.", "https://x.example/a="],
    ["punctuation in a URL", ")", "https://x.example/", "x"],
    ["www", "www."],
  ])("scales linearly on a long run: %s", (_name, unit, before = "", after = "") => {
    const time = (t: string) => {
      const start = performance.now();
      detectDirectPatterns(t, "IT");
      return performance.now() - start;
    };
    const run = (length: number) => before + unit.repeat(length / unit.length) + after;
    const small = run(5_000);
    const large = run(20_000);
    time(large); // warm-up
    let fastestSmall = Infinity;
    let fastestLarge = Infinity;
    // The fastest of several alternating runs filters out machine load.
    for (let i = 0; i < 7; i++) {
      fastestSmall = Math.min(fastestSmall, time(small));
      fastestLarge = Math.min(fastestLarge, time(large));
    }
    // 4x the input costs about 4x when linear and 16x when backtracking is quadratic.
    expect(fastestLarge / fastestSmall).toBeLessThan(10);
  });
  it("detects CARD only when Luhn passes", async () => {
    expect(await spans("card 4111 1111 1111 1111", "CARD")).toEqual(["4111 1111 1111 1111"]);
    expect(await spans("order 4111 1111 1111 1112", "CARD")).toEqual([]);
  });
  it("detects AGE phrases", async () => {
    expect(await spans("I'm 47 years old living in Rome", "AGE")).toEqual(["47 years old"]);
    expect(await spans("ho 47 anni", "AGE")).toEqual(["ho 47 anni"]);
    expect(await spans("for 3 years", "AGE")).toEqual([]);
  });
  it("detects GOV_ID", async () => {
    expect(await spans("RSSMRC80A01H501U", "GOV_ID")).toEqual(["RSSMRC80A01H501U"]);
    expect(await spans("ssn 123-45-6789", "GOV_ID")).toEqual(["123-45-6789"]);
  });
  it("detects a codice fiscale written in groups", async () => {
    expect(await spans("CF: RSSMRC 80A01 H501U.", "GOV_ID")).toEqual(["RSSMRC 80A01 H501U"]);
    expect(await spans("codice fiscale rss mrc 80a01 h501u", "GOV_ID")).toEqual(["rss mrc 80a01 h501u"]);
  });
  it("detects English street addresses", async () => {
    const t = "Collect it at 47 Quarry Road? Or 116 Foxglove Close, 221B Baker Street and 10 Downing St.";
    expect(await spans(t, "ADDRESS")).toEqual(["47 Quarry Road", "116 Foxglove Close", "221B Baker Street", "10 Downing St"]);
  });
  it("detects Italian street addresses", async () => {
    const t = "Sono in Via dei Tigli 12? Poi Corso dei Frutteti 111, Baku e Piazza San Marco, 3 e Viale Monza 25/B e Vicolo dell'Orto 4.";
    expect(await spans(t, "ADDRESS")).toEqual([
      "Via dei Tigli 12",
      "Corso dei Frutteti 111",
      "Piazza San Marco, 3",
      "Viale Monza 25/B",
      "Vicolo dell'Orto 4",
    ]);
  });
  it("leaves counts, rooms and street names without a number alone", async () => {
    const t = "12 of 340 tests in room 4B; via email 12 times; Via email, 3 people; on Quarry Road; 3 big road trips";
    expect(await spans(t, "ADDRESS")).toEqual([]);
  });
  it("detects English birth dates near a birth keyword", async () => {
    const t = [
      "I am referring Dahlia, born 28 September 1987, for assessment.",
      "She was born on March 3, 1985 and he was born in 1990, which is odd.",
      "Date of birth: 1985-03-12. DOB 03/12/1985. D.O.B.: 4th of July 1976.",
      "My date of birth is wrong in the system. It should read 11 December 1977, not the payslip date.",
    ].join("\n");
    expect(await spans(t, "DATE_OF_BIRTH")).toEqual([
      "28 September 1987", "March 3, 1985", "1990", "1985-03-12", "03/12/1985", "4th of July 1976", "11 December 1977",
    ]);
  });
  it("detects Italian birth dates near a birth keyword", async () => {
    const t = [
      "Mario, nato a Roma il 3 marzo 1985, e Giulia, nata nel 1993.",
      "La mia data di nascita nel sistema è errata. Deve essere 27/08/1982, non quella in busta paga.",
    ].join("\n");
    expect(await spans(t, "DATE_OF_BIRTH")).toEqual(["3 marzo 1985", "1993", "27/08/1982"]);
  });
  it("leaves dates without a birth keyword on the same line alone", async () => {
    const t = "The review moves to 14 September 2025.\nDate of birth\nThe kickoff is on 3 March 2026. Natale 25/12/2025. Release 2024.11.03";
    expect(await spans(t, "DATE_OF_BIRTH")).toEqual([]);
  });
  it("detects IP", async () => {
    expect(await spans("from 192.168.1.10 and 2001:db8::1 ok", "IP")).toEqual(["192.168.1.10", "2001:db8::1"]);
  });
  it("detects URLs with a query string, not plain company pages", async () => {
    expect(await spans("https://acme.com/pricing", "URL")).toEqual([]);
    expect(await spans("see https://x.com/r?token=abc.", "URL")).toEqual(["https://x.com/r?token=abc"]);
  });
  it("detects personal profile and booking URLs without a query string", async () => {
    const t = [
      "https://www.linkedin.com/in/mario-rossi-123/",
      "https://medium.com/@anna.b",
      "https://portal.acme.example/u/anna.bianchi.",
      "https://site.example/members/jsmith13",
      "https://outlook.example/book/AnnaBianchi",
      "https://uni.example/~mrossi/cv.html",
    ].join(" ");
    expect(await spans(t, "URL")).toEqual([
      "https://www.linkedin.com/in/mario-rossi-123/",
      "https://medium.com/@anna.b",
      "https://portal.acme.example/u/anna.bianchi",
      "https://site.example/members/jsmith13",
      "https://outlook.example/book/AnnaBianchi",
      "https://uni.example/~mrossi/cv.html",
    ]);
  });
  it("leaves company pages and bare profile sections alone", async () => {
    const t = "https://acme.example/products/users https://acme.example/members https://acme.example/user/ https://acme.example/blog/in";
    expect(await spans(t, "URL")).toEqual([]);
  });
  it("rejects with AbortError when already aborted", async () => {
    const c = new AbortController();
    c.abort();
    await expect(detector.detect("x", c.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("does not throw or flag bracket tokens; direct-only excludes AGE", () => {
    const t = "[PERSON_1] wrote to [EMAIL_2], is [AGE: 40-49] in [CITY in Italy] ho 47 anni";
    expect(detectDirectPatterns(t, "IT")).toEqual([]);
  });
});
