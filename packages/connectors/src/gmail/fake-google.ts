import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  body: string;
}
/** `hang` never answers, `drop` cuts the connection. A string body is sent as HTML. */
export type FakeReply = { status?: number; body: unknown } | "hang" | "drop";
export type FakeRoutes = Record<string, (r: FakeRequest) => FakeReply>;

/** Test helper: a local stand-in for Google's token and Gmail endpoints, keyed by path. */
export async function startFakeGoogle(routes: FakeRoutes) {
  const requests: FakeRequest[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(`http://127.0.0.1${req.url}`);
    const request: FakeRequest = {
      method: req.method ?? "",
      path: url.pathname,
      query: url.searchParams,
      headers: req.headers,
      body: await text(req),
    };
    requests.push(request);
    const reply = routes[url.pathname]?.(request) ?? { status: 418, body: "no such fake route" };
    if (reply === "hang") return;
    if (reply === "drop") return void req.socket.destroy();
    const html = typeof reply.body === "string";
    res.writeHead(reply.status ?? 200, { "content-type": html ? "text/html" : "application/json" });
    res.end(html ? reply.body : JSON.stringify(reply.body));
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    requests,
    to: (path: string) => requests.filter((r) => r.path === path),
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
