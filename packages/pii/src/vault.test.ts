import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ThreadTokens } from "./tokens.js";
import {
  generateDataKey,
  openSecret,
  openTokens,
  sealSecret,
  sealTokens,
  unwrapDataKey,
  VaultError,
  wrapDataKey,
} from "./vault.js";

function sample(): ThreadTokens {
  const t = new ThreadTokens();
  t.tokenFor("PERSON", "Marco Rossi");
  t.tokenFor("EMAIL", "marco@example.com");
  return t;
}

describe("vault", () => {
  it("generates 32-byte data keys", () => {
    expect(generateDataKey()).toHaveLength(32);
  });

  it("round-trips tokens", () => {
    const key = generateDataKey();
    const opened = openTokens(sealTokens(sample(), key, "thread-1"), key, "thread-1");
    expect(opened.entries()).toEqual(sample().entries());
  });

  it("produces different ciphertexts for the same input (random IV)", () => {
    const key = generateDataKey();
    expect(sealTokens(sample(), key, "t")).not.toBe(sealTokens(sample(), key, "t"));
  });

  it("rejects a different threadId", () => {
    const key = generateDataKey();
    const sealed = sealTokens(sample(), key, "thread-1");
    expect(() => openTokens(sealed, key, "thread-2")).toThrow(VaultError);
  });

  it("rejects a flipped ciphertext byte", () => {
    const key = generateDataKey();
    const buf = Buffer.from(sealTokens(sample(), key, "t"), "base64");
    buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 1;
    expect(() => openTokens(buf.toString("base64"), key, "t")).toThrow(VaultError);
  });

  it("rejects a wrong key, short input, bad version and non-base64", () => {
    const key = generateDataKey();
    const sealed = sealTokens(sample(), key, "t");
    expect(() => openTokens(sealed, generateDataKey(), "t")).toThrow("decrypt failed");
    expect(() => openTokens("AAAA", key, "t")).toThrow("decrypt failed");
    const bad = Buffer.from(sealed, "base64");
    bad[0] = 2;
    expect(() => openTokens(bad.toString("base64"), key, "t")).toThrow("decrypt failed");
    expect(() => openTokens("!!!not base64!!!", key, "t")).toThrow("decrypt failed");
  });

  it("rejects keys that are not 32 bytes", () => {
    expect(() => sealTokens(sample(), randomBytes(16), "t")).toThrow("invalid key");
    expect(() => wrapDataKey(generateDataKey(), randomBytes(31))).toThrow("invalid key");
    expect(() => openTokens("AAAA", randomBytes(16), "t")).toThrow("invalid key");
  });

  it("wraps and unwraps a data key; wrong master key throws", () => {
    const master = randomBytes(32);
    const dk = generateDataKey();
    const wrapped = wrapDataKey(dk, master);
    expect(unwrapDataKey(wrapped, master).equals(dk)).toBe(true);
    expect(() => unwrapDataKey(wrapped, randomBytes(32))).toThrow(VaultError);
  });

  it("round-trips a secret bound to its key and context", () => {
    const key = generateDataKey();
    const sealed = sealSecret("refresh-tökèn", key, "mailbox:a@example.com");
    expect(Buffer.from(sealed, "base64").toString("utf8")).not.toContain("refresh");
    expect(openSecret(sealed, key, "mailbox:a@example.com")).toBe("refresh-tökèn");
    expect(() => openSecret(sealed, key, "mailbox:b@example.com")).toThrow(VaultError);
    expect(() => openSecret(sealed, generateDataKey(), "mailbox:a@example.com")).toThrow(VaultError);
  });

  it("does not leak plaintext in errors", () => {
    const key = generateDataKey();
    const sealed = sealTokens(sample(), key, "t");
    try {
      openTokens(sealed, key, "other");
    } catch (e) {
      expect(String(e)).not.toContain("Marco");
      expect((e as Error).cause).toBeUndefined();
    }
  });

  it("fails when decrypted content is not valid ThreadTokens state", () => {
    const key = generateDataKey();
    const fake = { toJSON: () => ({ nope: 1 }) } as unknown as ThreadTokens;
    expect(() => openTokens(sealTokens(fake, key, "t"), key, "t")).toThrow("decrypt failed");
  });
});
