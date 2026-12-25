// Builds src/data/cities.json from GeoNames cities15000.txt (CC BY 4.0).
// Usage: node scripts/build-cities.ts <path-to-cities15000.txt>
import { readFileSync, writeFileSync } from "node:fs";
import { COUNTRIES } from "../src/data/countries.ts";

const MIN_POP = 100_000;
const MIN_POP_IT = 50_000;
const MAX_ALIASES = 6;

// GeoNames alternate names carry no language tags, so EN/IT exonyms are curated here.
const IT_EXONYMS: Record<string, string[]> = {
  Rome: ["Roma"], Milan: ["Milano"], Florence: ["Firenze"], Naples: ["Napoli"], Turin: ["Torino"],
  Venice: ["Venezia"], Genoa: ["Genova"], Padua: ["Padova"], Mantua: ["Mantova"], Syracuse: ["Siracusa"],
  London: ["Londra"], Paris: ["Parigi"], Munich: ["Monaco di Baviera", "Muenchen", "München"],
  Berlin: ["Berlino"], Brussels: ["Bruxelles"], Prague: ["Praga"], Warsaw: ["Varsavia"],
  Lisbon: ["Lisbona"], Moscow: ["Mosca"], Athens: ["Atene"], Cologne: ["Colonia"], Geneva: ["Ginevra"],
  Zurich: ["Zurigo"], Seville: ["Siviglia"], Copenhagen: ["Copenaghen"], Edinburgh: ["Edimburgo"],
  Cairo: ["Il Cairo"], Beijing: ["Pechino"], Basel: ["Basilea"], Marseille: ["Marsiglia"],
  Nuremberg: ["Norimberga"], Bucharest: ["Bucarest"], Belgrade: ["Belgrado"], Krakow: ["Cracovia"],
  "Saint Petersburg": ["San Pietroburgo"], Jerusalem: ["Gerusalemme"], Damascus: ["Damasco"],
  Havana: ["L'Avana"], Vienna: ["Vienna"], Turku: ["Turku"], Gothenburg: ["Goteborg", "Göteborg"],
  Luxembourg: ["Lussemburgo"], Rotterdam: ["Rotterdam"], Algiers: ["Algeri"], Tunis: ["Tunisi"],
  Tehran: ["Teheran"], Baghdad: ["Baghdad"], Kiev: ["Kiev"], Kyiv: ["Kiev", "Kyiv"], Mecca: ["La Mecca"],
};
const EN_EXONYMS: Record<string, string[]> = {
  Roma: ["Rome"], Milano: ["Milan"], Firenze: ["Florence"], Napoli: ["Naples"], Torino: ["Turin"],
  Venezia: ["Venice"], Genova: ["Genoa"], Padova: ["Padua"], Mantova: ["Mantua"], Livorno: ["Leghorn"],
};

const key = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const isLatin = (s: string) => /^[\p{Script=Latin}\s'.-]+$/u.test(s);

const continentOf = new Map(COUNTRIES.map((c) => [c.code, c]));
type Row = { name: string; aliases: string[]; country: string; continent: string; pop: number };

const path = process.argv[2];
if (!path) throw new Error("usage: build-cities.ts <cities15000.txt>");
const rows: Row[] = [];
for (const line of readFileSync(path, "utf8").split("\n")) {
  const f = line.split("\t");
  if (f.length < 15) continue;
  const [, name = "", ascii = "", , , , , , cc = ""] = f;
  const pop = Number(f[14]);
  if (!(pop >= MIN_POP || (cc === "IT" && pop >= MIN_POP_IT))) continue;
  const country = continentOf.get(cc);
  if (!country || !isLatin(name)) continue;
  const aliases = [ascii, ...(IT_EXONYMS[name] ?? []), ...(EN_EXONYMS[name] ?? [])]
    .filter((a) => a && isLatin(a) && a !== name);
  rows.push({ name, aliases: [...new Set(aliases)].slice(0, MAX_ALIASES), country: country.name, continent: country.continent, pop });
}

// Ambiguity-safe: each normalized name is owned by the most populous city; others lose it.
rows.sort((a, b) => b.pop - a.pop);
const owner = new Set<string>();
const out: { name: string; aliases: string[]; country: string; continent: string }[] = [];
for (const r of rows) {
  if (owner.has(key(r.name))) continue;
  owner.add(key(r.name));
  const aliases: string[] = [];
  for (const a of r.aliases) {
    if (owner.has(key(a))) continue;
    owner.add(key(a));
    aliases.push(a);
  }
  out.push({ name: r.name, aliases, country: r.country, continent: r.continent });
}
writeFileSync(new URL("../src/data/cities.json", import.meta.url), "[\n" + out.map((c) => JSON.stringify(c)).join(",\n") + "\n]\n");
console.log(`wrote ${out.length} cities`);
