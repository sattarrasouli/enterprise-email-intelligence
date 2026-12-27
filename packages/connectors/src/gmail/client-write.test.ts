import { afterEach, describe, expect, it } from "vitest";
import { createGmailClient } from "./client.js";
import { type FakeRoutes, startFakeGoogle } from "./fake-google.js";

const ME = "/gmail/v1/users/me";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
});

async function setup(routes: FakeRoutes) {
  const google = await startFakeGoogle({
    "/token": () => ({ body: { access_token: "a", expires_in: 3600, token_type: "Bearer" } }),
    ...routes,
  });
  cleanups.push(google.close);
  const client = createGmailClient({
    clientId: "c", clientSecret: "s", refreshToken: "r", rootUrl: google.url, oauthRootUrl: google.url,
  });
  return { google, client };
}

describe("Gmail write calls", () => {
  it("finds labels ignoring case, creates the missing ones and keeps the order", async () => {
    const { google, client } = await setup({
      [`${ME}/labels`]: ({ method, body }) =>
        method === "GET"
          ? { body: { labels: [{ id: "L1", name: "eei/billing" }] } }
          : { body: { id: "L2", name: (JSON.parse(body) as { name: string }).name } },
    });
    expect(await client.ensureLabels(["EEI/New", "EEI/Billing", "EEI/New"])).toEqual(["L2", "L1", "L2"]);
    expect(google.to(`${ME}/labels`).map((r) => r.method)).toEqual(["GET", "POST"]);
  });

  it("adds labels, and says when the message is gone", async () => {
    const { google, client } = await setup({
      [`${ME}/messages/m1/modify`]: () => ({ body: { id: "m1" } }),
      [`${ME}/messages/m2/modify`]: () => ({ status: 404, body: {} }),
    });
    await client.addLabels("m1", ["L1"]);
    expect(JSON.parse(google.to(`${ME}/messages/m1/modify`)[0]!.body)).toEqual({ addLabelIds: ["L1"] });
    await expect(client.addLabels("m2", ["L1"])).rejects.toMatchObject({ code: "not_found" });
  });

  it.each([
    [[{ name: "From", value: "Ada <ada@b.example>" }], false],
    [[{ name: "From", value: "Shop <no-reply@b.example>" }], true],
    [[{ name: "from", value: "a@b.example" }, { name: "List-Unsubscribe", value: "<x>" }], true],
    [[{ name: "From", value: "a@b.example" }, { name: "Auto-Submitted", value: "auto-replied" }], true],
    [[{ name: "From", value: "a@b.example" }, { name: "Auto-Submitted", value: "no" }], false],
  ])("reads reply headers %j", async (headers, isAutomatic) => {
    const { client } = await setup({ [`${ME}/messages/m1`]: () => ({ body: { payload: { headers } } }) });
    expect(await client.getReplyHeaders("m1")).toEqual({ from: headers[0]!.value, isAutomatic });
  });

  it("creates a draft in the thread and inserts a message", async () => {
    const { google, client } = await setup({
      [`${ME}/drafts`]: () => ({ body: { id: "d1" } }),
      [`${ME}/messages`]: () => ({ body: { id: "m9" } }),
    });
    expect(await client.createDraft("t1", "cmF3")).toEqual({ draftId: "d1" });
    expect(JSON.parse(google.to(`${ME}/drafts`)[0]!.body)).toEqual({ message: { threadId: "t1", raw: "cmF3" } });
    expect(await client.insertMessage("cmF3", ["INBOX"])).toEqual({ messageId: "m9" });
    expect(google.to(`${ME}/messages`)[0]!.method).toBe("POST");
    expect(google.requests.map((r) => r.path).join()).not.toContain("send");
  });
});
