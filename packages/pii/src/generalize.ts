import { classOf, type EntityType } from "@eei/core";
import { cities, type City } from "./data/cities.js";
import { COUNTRIES } from "./data/countries.js";

export type GeneralizeLevel = "standard" | "strict";

const fold = (s: string): string =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();

const CITY_BY_NAME = new Map<string, City>();
for (const c of cities) {
  for (const n of [c.name, ...c.aliases]) if (!CITY_BY_NAME.has(fold(n))) CITY_BY_NAME.set(fold(n), c);
}
const COUNTRY_BY_NAME = new Map<string, { name: string; continent: string }>();
for (const c of COUNTRIES) for (const n of c.names) COUNTRY_BY_NAME.set(fold(n), c);

const LOCATION_PREFIX = /^(?:living in|vivo a|in|a)\s+/u;

const SPECIAL_LABEL: Partial<Record<EntityType, string>> = {
  HEALTH: "[HEALTH_INFO]", RELIGION: "[RELIGION_INFO]", ETHNICITY: "[ETHNICITY_INFO]",
  SEXUAL_ORIENTATION: "[SEXUAL_ORIENTATION_INFO]", POLITICAL: "[POLITICAL_INFO]",
  UNION: "[UNION_INFO]", BIOMETRIC: "[BIOMETRIC_INFO]",
};

function generalizeAge(value: string, level: GeneralizeLevel): string {
  const m = /\d+/u.exec(value);
  if (!m) return "[AGE]";
  const n = Number(m[0]);
  if (level === "strict") return n >= 18 ? "[AGE: adult]" : "[AGE: minor]";
  const low = Math.floor(n / 10) * 10;
  return `[AGE: ${low}-${low + 9}]`;
}

function generalizeLocation(value: string, level: GeneralizeLevel): string {
  const k = fold(value).replace(LOCATION_PREFIX, "");
  const country = COUNTRY_BY_NAME.get(k);
  if (country) return level === "strict" ? `[COUNTRY in ${country.continent}]` : value.replace(LOCATION_PREFIX, "").trim();
  const city = CITY_BY_NAME.get(k);
  if (city) return `[CITY in ${level === "strict" ? city.continent : city.country}]`;
  return "[LOCATION]";
}

/** Replaces a quasi/special identifier with a coarse bracketed form. Direct identifiers never reach here. */
export function generalize(type: EntityType, value: string, level: GeneralizeLevel): string {
  switch (type) {
    case "AGE": return generalizeAge(value, level);
    case "LOCATION": return generalizeLocation(value, level);
    case "JOB_TITLE": return "[JOB_TITLE]";
    case "EMPLOYER": return "[EMPLOYER]";
    case "NATIONALITY": return "[NATIONALITY]";
    default: {
      const label = SPECIAL_LABEL[type];
      if (label && classOf(type) === "special") return label;
      throw new Error(`generalize does not accept type ${type}`);
    }
  }
}
