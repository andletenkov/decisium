// Hard-case pages ported from manul-browser's real-browser suite (Apache-2.0, see LICENSE and NOTICE here; issue #129).
// Serves site/ on 127.0.0.1:<port> and on 127.0.0.1:<port+1>, which is another origin; localhost:<port+1> is another
// site (Chrome runs its frames in a process of their own). @CROSS@ and @XSITE@ in a page become those origins.
// Usage: node test/fixtures/manul/server.ts [port]   (default 4791, the port the cassettes were recorded on)
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname } from "node:path";

const ROOT = new URL("./site/", import.meta.url);
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

export async function start(port = 4791): Promise<Server[]> {
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    // What the browser asked for (locale.html): a page cannot read its own request's Accept-Language.
    if (path === "/echo-lang") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(req.headers["accept-language"] ?? "");
    }
    let body: string;
    try {
      body = readFileSync(new URL(`.${path}`, ROOT), "utf8");
    } catch {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
    res.end(
      body.replaceAll("@CROSS@", `http://127.0.0.1:${port + 1}`).replaceAll("@XSITE@", `http://localhost:${port + 1}`),
    );
  };
  const listen = (p: number, host?: string) =>
    new Promise<Server>((ok, fail) => {
      const s = createServer(handler).once("error", fail);
      s.listen(p, host, () => ok(s));
    });
  // port + 1 on every address: both 127.0.0.1 and localhost (::1 or 127.0.0.1) reach it.
  return Promise.all([listen(port, "127.0.0.1"), listen(port + 1)]);
}

if (import.meta.main) await start(Number(process.argv[2] ?? 4791));
