import { describe, expect, it } from "vitest";
import { MailboxSettingsSchema, OrgSettingsSchema } from "./settings.js";

describe("settings", () => {
  it("fills in defaults", () => {
    expect(OrgSettingsSchema.parse({})).toEqual({ labels: true, labelPrefix: "EEI", drafts: true, vaultRetentionDays: 30 });
    expect(MailboxSettingsSchema.parse({ digestTime: "06:15" })).toMatchObject({ digest: true, digestTime: "06:15" });
  });
  it.each([{ digestTime: "24:00" }, { timeZone: "Mars/Base" }, { language: "xx" }])("rejects %j", (value) => {
    expect(MailboxSettingsSchema.safeParse(value).success).toBe(false);
  });
  it("rejects a prefix that would nest labels", () => {
    expect(OrgSettingsSchema.safeParse({ labelPrefix: "a/b" }).success).toBe(false);
  });
});
