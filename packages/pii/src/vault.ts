import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ThreadTokens } from "./tokens.js";

const VERSION = 1;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DATAKEY_AAD = "eei:datakey:v1";

/** Deliberately detail-free: never carries plaintext, keys or the underlying crypto error. */
export class VaultError extends Error {
  constructor(message: "decrypt failed" | "invalid key") {
    super(message);
    this.name = "VaultError";
  }
}

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new VaultError("invalid key");
}

function seal(plaintext: Buffer, key: Buffer, aad: string): string {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]).toString("base64");
}

function open(sealed: string, key: Buffer, aad: string): Buffer {
  assertKey(key);
  try {
    if (typeof sealed !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(sealed)) throw new Error();
    const buf = Buffer.from(sealed, "base64");
    if (buf.length < 1 + IV_BYTES + TAG_BYTES || buf[0] !== VERSION) throw new Error();
    const iv = buf.subarray(1, 1 + IV_BYTES);
    const tag = buf.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const ct = buf.subarray(1 + IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new VaultError("decrypt failed");
  }
}

export function generateDataKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

export function wrapDataKey(dataKey: Buffer, masterKey: Buffer): string {
  assertKey(dataKey);
  return seal(dataKey, masterKey, DATAKEY_AAD);
}

export function unwrapDataKey(wrapped: string, masterKey: Buffer): Buffer {
  const key = open(wrapped, masterKey, DATAKEY_AAD);
  if (key.length !== KEY_BYTES) throw new VaultError("decrypt failed");
  return key;
}

/** `aad` names what the secret belongs to; opening with a different one fails. */
export function sealSecret(plain: string, dataKey: Buffer, aad: string): string {
  return seal(Buffer.from(plain, "utf8"), dataKey, aad);
}

export function openSecret(sealed: string, dataKey: Buffer, aad: string): string {
  return open(sealed, dataKey, aad).toString("utf8");
}

export function sealTokens(t: ThreadTokens, dataKey: Buffer, threadId: string): string {
  return seal(Buffer.from(JSON.stringify(t.toJSON()), "utf8"), dataKey, threadId);
}

export function openTokens(sealed: string, dataKey: Buffer, threadId: string): ThreadTokens {
  const plain = open(sealed, dataKey, threadId);
  try {
    return ThreadTokens.fromJSON(JSON.parse(plain.toString("utf8")));
  } catch {
    throw new VaultError("decrypt failed");
  }
}
