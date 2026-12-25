import { describe, it, expect } from "vitest";
import { RawEmailSchema } from "./email.js";
import { classOf, ENTITY_TYPES } from "./pii.js";
import { markSanitized } from "./internal.js";

const validRaw = {
  mailboxId: "mb1",
  messageId: "m1",
  threadId: "t1",
  from: { name: "Ada", email: "ada@example.com" },
  to: [{ email: "bob@example.com" }],
  cc: [],
  subject: "Hello",
  text: "Body",
  receivedAt: "2026-01-01T00:00:00Z",
  labels: ["INBOX"],
};

describe("RawEmailSchema", () => {
  it("accepts a valid RawEmail", () => {
    expect(RawEmailSchema.safeParse(validRaw).success).toBe(true);
  });
  it("accepts receivedAt with a timezone offset", () => {
    expect(
      RawEmailSchema.safeParse({ ...validRaw, receivedAt: "2026-01-01T10:00:00+01:00" }).success,
    ).toBe(true);
  });
  it("rejects a RawEmail without messageId", () => {
    expect(RawEmailSchema.safeParse({ ...validRaw, messageId: undefined }).success).toBe(false);
  });
});

describe("classOf", () => {
  it("maps types to classes", () => {
    expect(classOf("PERSON")).toBe("direct");
    expect(classOf("DATE_OF_BIRTH")).toBe("direct");
    expect(classOf("AGE")).toBe("quasi");
    expect(classOf("HEALTH")).toBe("special");
    expect(classOf("BIOMETRIC")).toBe("special");
    expect(classOf("ORG")).toBeNull();
  });
  it("classifies every entity type", () => {
    for (const t of ENTITY_TYPES) {
      expect(() => classOf(t)).not.toThrow();
      expect(classOf(t)).not.toBeUndefined();
    }
  });
});

describe("markSanitized", () => {
  it("returns the same string at runtime", () => {
    expect(markSanitized("x")).toBe("x");
  });
});
