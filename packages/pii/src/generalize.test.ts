import { describe, expect, it } from "vitest";
import { generalize } from "./generalize.js";
import { cities } from "./index.js";

describe("generalize", () => {
  it("AGE", () => {
    expect(generalize("AGE", "47 years old", "standard")).toBe("[AGE: 40-49]");
    expect(generalize("AGE", "47 years old", "strict")).toBe("[AGE: adult]");
    expect(generalize("AGE", "aged 12", "strict")).toBe("[AGE: minor]");
    expect(generalize("AGE", "9", "standard")).toBe("[AGE: 0-9]");
    expect(generalize("AGE", "middle-aged", "standard")).toBe("[AGE]");
  });
  it("LOCATION city", () => {
    expect(generalize("LOCATION", "living in Rome", "standard")).toBe("[CITY in Italy]");
    expect(generalize("LOCATION", "Roma", "strict")).toBe("[CITY in Europe]");
    expect(generalize("LOCATION", "vivo a Firenze", "standard")).toBe("[CITY in Italy]");
    expect(generalize("LOCATION", "in Zürich", "standard")).toBe("[CITY in Switzerland]");
    expect(generalize("LOCATION", "MILANO", "standard")).toBe("[CITY in Italy]");
    expect(generalize("LOCATION", "a Torino", "standard")).toBe("[CITY in Italy]");
  });
  it("LOCATION country and miss", () => {
    expect(generalize("LOCATION", "Italy", "standard")).toBe("Italy");
    expect(generalize("LOCATION", "Germania", "standard")).toBe("Germania");
    expect(generalize("LOCATION", "in France", "strict")).toBe("[COUNTRY in Europe]");
    expect(generalize("LOCATION", "Zzyzx Flats", "standard")).toBe("[LOCATION]");
  });
  it("ambiguous names resolve to the most populous city", () => {
    expect(generalize("LOCATION", "London", "standard")).toBe("[CITY in United Kingdom]");
    expect(generalize("LOCATION", "Paris", "standard")).toBe("[CITY in France]");
  });
  it("other quasi and special types", () => {
    expect(generalize("JOB_TITLE", "surgeon", "standard")).toBe("[JOB_TITLE]");
    expect(generalize("EMPLOYER", "Acme", "strict")).toBe("[EMPLOYER]");
    expect(generalize("NATIONALITY", "Italian", "standard")).toBe("[NATIONALITY]");
    expect(generalize("HEALTH", "diabetes", "standard")).toBe("[HEALTH_INFO]");
    expect(generalize("RELIGION", "x", "standard")).toBe("[RELIGION_INFO]");
    expect(generalize("SEXUAL_ORIENTATION", "x", "strict")).toBe("[SEXUAL_ORIENTATION_INFO]");
    expect(generalize("BIOMETRIC", "x", "standard")).toBe("[BIOMETRIC_INFO]");
  });
  it("direct types never reach generalize", () => {
    expect(() => generalize("PERSON", "Marco", "standard")).toThrow();
  });
});

describe("cities data", () => {
  it("is exported with the City shape and Italian/English exonyms", () => {
    expect(cities.length).toBeGreaterThan(300);
    const rome = cities.find((c) => c.name === "Rome");
    expect(rome).toEqual({ name: "Rome", aliases: ["Roma"], country: "Italy", continent: "Europe" });
    for (const c of cities) expect(c.aliases.length).toBeLessThanOrEqual(6);
  });
});
