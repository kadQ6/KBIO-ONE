/** Faux serveur local de l'API Messages (aucun appel réel, aucun coût) pour tester le client SDK de bout en bout. */
import http from "node:http";
import type { AddressInfo } from "node:net";

export type FakeMessage = { content: unknown[]; stop_reason?: string; usage?: Record<string, number> };
export type FakeReply = FakeMessage | ((body: Record<string, unknown>) => FakeMessage);
export interface FakeAnthropic { url: string; requests: { headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[]; queue: FakeReply[]; close(): Promise<void> }

export async function startFakeAnthropic(port = 0): Promise<FakeAnthropic> {
  const state: Omit<FakeAnthropic, "url" | "close"> = { requests: [], queue: [] };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.startsWith("/v1/messages")) { res.writeHead(404).end(); return; }
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      state.requests.push({ headers: req.headers, body });
      const q = state.queue.shift();
      const r = typeof q === "function" ? q(body) : q;
      if (!r) { res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "api_error", message: "file vide" } })); return; }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: `msg_fake_${state.requests.length}`, type: "message", role: "assistant", model: body.model, content: r.content,
        stop_reason: r.stop_reason ?? "end_turn", stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...r.usage },
      }));
    });
  });
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  const { port: p } = server.address() as AddressInfo;
  return Object.assign(state, { url: `http://127.0.0.1:${p}`, close: () => new Promise<void>((ok) => server.close(() => ok())) });
}
