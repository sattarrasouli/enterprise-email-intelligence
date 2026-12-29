import { describe, expect, it } from "vitest";
import { MailboxSettingsSchema, OrgSettingsSchema } from "./settings.js";

describe("settings", () => {
  it("fills in defaults", () => {
    expect(OrgSettingsSchema.parse({})).toEqual({ labels: true, labelPrefix: "EEI", drafts: true, vaultRetentionDays: 30, categories: [], models: { analyze: null, draft: null } });
  });

  it("keeps an org's own categories apart from each other and from the built-in ones", () => {
    const valid = (...categories: object[]) => OrgSettingsSchema.safeParse({ categories }).success;
    const visits = { id: "x_visits", name: "Site visits", description: "Technicians at a customer" };
    expect(valid(visits, { id: "x_b", name: "Tenders" })).toBe(true);
    expect(valid(visits, { id: "x_b", name: "site visits" })).toBe(false);
    expect(valid(visits, { ...visits, name: "Tenders" })).toBe(false);
    for (const name of ["Billing", "Needs reply", "a/b", "", "a\nb"]) expect(valid({ ...visits, name })).toBe(false);
    expect(valid({ ...visits, id: "billing" })).toBe(false);
    expect(MailboxSettingsSchema.parse({ digestTime: "06:15" })).toMatchObject({ digest: true, digestTime: "06:15" });
  });
  it.each([{ digestTime: "24:00" }, { timeZone: "Mars/Base" }, { language: "xx" }])("rejects %j", (value) => {
    expect(MailboxSettingsSchema.safeParse(value).success).toBe(false);
  });
  it("rejects a prefix that would nest labels", () => {
    expect(OrgSettingsSchema.safeParse({ labelPrefix: "a/b" }).success).toBe(false);
  });
});
