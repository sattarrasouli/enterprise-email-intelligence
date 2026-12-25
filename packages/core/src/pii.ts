export type PiiClass = "direct" | "quasi" | "special";

export const ENTITY_TYPES = [
  "PERSON", "EMAIL", "PHONE", "ADDRESS", "IBAN", "CARD", "GOV_ID", "ACCOUNT", "IP", "URL",
  "DATE_OF_BIRTH",
  "LOCATION", "AGE", "JOB_TITLE", "EMPLOYER", "NATIONALITY",
  "HEALTH", "RELIGION", "ETHNICITY", "SEXUAL_ORIENTATION", "POLITICAL", "UNION", "BIOMETRIC",
  "ORG",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

const CLASS_BY_TYPE: Record<EntityType, PiiClass | null> = {
  PERSON: "direct", EMAIL: "direct", PHONE: "direct", ADDRESS: "direct", IBAN: "direct",
  CARD: "direct", GOV_ID: "direct", ACCOUNT: "direct", IP: "direct", URL: "direct",
  DATE_OF_BIRTH: "direct",
  LOCATION: "quasi", AGE: "quasi", JOB_TITLE: "quasi", EMPLOYER: "quasi", NATIONALITY: "quasi",
  HEALTH: "special", RELIGION: "special", ETHNICITY: "special", SEXUAL_ORIENTATION: "special",
  POLITICAL: "special", UNION: "special", BIOMETRIC: "special",
  ORG: null,
};

export function classOf(t: EntityType): PiiClass | null {
  return CLASS_BY_TYPE[t];
}

export type Detection = {
  start: number;
  end: number;
  type: EntityType;
  source: "pattern" | "ner" | "llm" | "header";
  score: number;
};
