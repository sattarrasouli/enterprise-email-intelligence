import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { loadApiConfig } from "./config.js";

const env = {
  DATABASE_URL: "postgres://u:p@db/eei", VAULT_MASTER_KEY: randomBytes(32).toString("base64"),
  GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "client-secret", WEB_URL: "https://mail.acme.example/some/path",
};

it("reads the environment and names what is wrong without its value", () => {
  expect(loadApiConfig(env)).toMatchObject({ webOrigin: "https://mail.acme.example", host: "127.0.0.1", port: 4000, gmailActions: false });
  expect(() => loadApiConfig({ ...env, DATABASE_URL: "mysql://secret", GOOGLE_CLIENT_ID: "" })).toThrow(
    expect.objectContaining({ keys: expect.arrayContaining(["DATABASE_URL", "GOOGLE_CLIENT_ID"]), message: expect.not.stringContaining("secret") }),
  );
});
