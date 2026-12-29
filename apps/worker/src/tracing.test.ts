import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { SafeError } from "./safe-error.js";
import { startTracing, traced } from "./tracing.js";

it("sends spans with codes and counts, never the message of an error", async () => {
  const requests: { url: string | undefined; auth: string | undefined; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      requests.push({ url: request.url, auth: request.headers.authorization, body });
      response.setHeader("content-type", "application/json").end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/public/otel`);
  vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "Authorization=Bearer invented");
  try {
    const tracing = startTracing();
    await traced("analyze", { "eei.message_id": "a1" }, () => traced("model analyze", { "gen_ai.request.model": "m" }, async () => 1));
    await expect(traced("act", {}, async () => { throw new Error("Marco Rossi"); })).rejects.toThrow();
    await expect(traced("act", {}, async () => { throw new SafeError("rate_limited"); })).rejects.toThrow();
    await tracing.stop();
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
  expect(requests[0]).toMatchObject({ url: "/api/public/otel/v1/traces", auth: "Bearer invented" });
  const sent = requests.map((r) => r.body).join("");
  for (const text of ["email-intelligence-worker", "model analyze", "gen_ai.request.model", "rate_limited", "internal"]) expect(sent).toContain(text);
  expect(sent).not.toContain("Marco");
  const spans = JSON.parse(requests[0]!.body).resourceSpans[0].scopeSpans[0].spans as { name: string; spanId: string; parentSpanId?: string }[];
  expect(spans.find((s) => s.name === "model analyze")?.parentSpanId).toBe(spans.find((s) => s.name === "analyze")?.spanId);
});
