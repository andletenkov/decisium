// Latency of a pointer action through Browser.execute (issue #152): p50/p90 of CLICK, HOVER, DBLCLICK on a plain page.
// Usage: node scripts/bench-pointer.ts [runs=30]
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Browser } from "../src/browser.ts";

const PAGE = `<!doctype html><body><button onclick="this.textContent=+this.textContent+1">0</button><a href="#" title="t">Link</a></body>`;
const server = createServer((_, res) => res.end(PAGE)).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const runs = Number(process.argv[2] ?? 30);
const b = await Browser.open(url);
try {
  for (const verb of ["CLICK", "HOVER", "DBLCLICK"] as const) {
    const ms: number[] = [];
    for (let i = 0; i < runs; i++) {
      const ref = (await b.observe()).elements.find((e) => e.role === "link")!.ref;
      const t = performance.now();
      await b.execute({ verb, ref });
      ms.push(performance.now() - t);
    }
    ms.sort((x, y) => x - y);
    const q = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))].toFixed(1);
    console.log(`${verb}: p50 ${q(0.5)} ms, p90 ${q(0.9)} ms`);
  }
} finally {
  await b.close();
  server.close();
}
