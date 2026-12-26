import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { openSubscription, parseNotification, subscriptionErrorCode } from "./pubsub.js";

const parse = (value: unknown) => parseNotification(Buffer.from(JSON.stringify(value)));

describe("parseNotification", () => {
  it("reads the address and history ID", () => {
    expect(parse({ emailAddress: "owner@acme.example", historyId: "9876543210" })).toEqual({
      emailAddress: "owner@acme.example",
      historyId: "9876543210",
    });
  });

  it("accepts a history ID sent as a number", () => {
    expect(parse({ emailAddress: "owner@acme.example", historyId: 9876543210 })?.historyId).toBe("9876543210");
  });

  it.each([
    ["no address", { historyId: "1" }],
    ["an empty address", { emailAddress: "", historyId: "1" }],
    ["an address that is not text", { emailAddress: ["owner@acme.example"], historyId: "1" }],
    ["no history ID", { emailAddress: "owner@acme.example" }],
    ["a history ID that is not a number", { emailAddress: "owner@acme.example", historyId: "0x10" }],
    ["a negative history ID", { emailAddress: "owner@acme.example", historyId: -1 }],
    ["null", null],
    ["a list", []],
  ])("returns null for %s", (_case, value) => {
    expect(parse(value)).toBeNull();
  });

  it("returns null for data that is not JSON", () => {
    expect(parseNotification(Buffer.from("owner@acme.example"))).toBeNull();
    expect(parseNotification(Buffer.alloc(0))).toBeNull();
    expect(parseNotification(Buffer.from([0xff, 0xfe, 0x00]))).toBeNull();
  });
});

describe("subscriptionErrorCode", () => {
  it.each([
    [5, "not_found"],
    [7, "permission_denied"],
    [16, "unauthenticated"],
    [14, "pubsub_failed"],
    [undefined, "pubsub_failed"],
  ])("names gRPC status %s", (status, code) => {
    expect(subscriptionErrorCode(Object.assign(new Error("owner@acme.example"), { code: status }))).toBe(code);
  });

  it("copes with something that is not an error", () => {
    expect(subscriptionErrorCode(undefined)).toBe("pubsub_failed");
    expect(subscriptionErrorCode("owner@acme.example")).toBe("pubsub_failed");
  });
});

describe("openSubscription", () => {
  it("loads the Pub/Sub library only when called", async () => {
    // The library is CommonJS, so loading it in any way leaves it in this cache.
    const { cache } = createRequire(import.meta.url);
    const loaded = () => Object.keys(cache).some((path) => path.includes("@google-cloud/pubsub"));
    expect(loaded()).toBe(false);
    // Nothing connects before there is a message listener.
    const subscription = await openSubscription("projects/invented/subscriptions/invented");
    expect(loaded()).toBe(true);
    await subscription.close();
  });
});
