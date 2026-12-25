export type Provider = "deepseek" | "ollama" | "compat";
export interface ParsedModelId {
  provider: Provider;
  name?: string;
  model: string;
}

const PROVIDERS: readonly string[] = ["deepseek", "ollama", "compat"];

export function parseModelId(id: string): ParsedModelId {
  const i = id.indexOf(":");
  const provider = id.slice(0, i);
  const rest = id.slice(i + 1);
  if (i <= 0 || rest.length === 0 || !PROVIDERS.includes(provider)) {
    throw new Error(`Invalid model id: ${id}`);
  }
  if (provider === "compat") {
    const j = rest.indexOf(":");
    if (j <= 0 || j === rest.length - 1) throw new Error(`Invalid model id: ${id}`);
    return { provider, name: rest.slice(0, j), model: rest.slice(j + 1) };
  }
  return { provider: provider as Provider, model: rest };
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Loopback, RFC 1918, fc00::/7, or a dot-less host (e.g. a docker service name). */
export function isLocalURL(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith("[") && host.endsWith("]")) {
    const v6 = host.slice(1, -1);
    return v6 === "::1" || /^f[cd][0-9a-f]{2}:/.test(v6);
  }
  const m = IPV4.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return host.length > 0 && !host.includes(".");
}
