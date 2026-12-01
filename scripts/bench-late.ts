// Benchmark for an action waiting for its target (issue #154): a Step whose first Turn finds nothing to act on waits
// for a new control and asks Jev again. Labelled cases, run live (--record all, scratch cassettes) on the manul pages:
//   late:  the zip field arrives 1.2 s after the click, the next Step types into it    -> expected DONE
//   never: the Step asks for a field the page never shows                              -> expected BLOCKED
// Reports accuracy and per-Step cost (seconds, Jev calls, tokens) against the median live action Step of runs/*.
// Usage: node --env-file=.env scripts/bench-late.ts [--n 5]
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { start } from "../test/fixtures/manul/server.ts";

const N = Number(process.argv[process.argv.indexOf("--n") + 1] || 5);
const URL = "http://127.0.0.1:4891/late.html";
const CASES = {
  late: { expected: "DONE", step: 'I enter "01001" as the zip code' },
  never: { expected: "BLOCKED", step: 'I enter "SAVE10" as the coupon code' },
};
const pre = 'When I click "Add to cart"'; // the products arrive 1.5 s after load: the click waits for them too
const dir = mkdtempSync(`${tmpdir()}/bench-late-`);
type Step = {
  type: string;
  step: string;
  outcome: string;
  seconds: number;
  jevCalls: number;
  inputTokens: number;
  outputTokens: number;
};

const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? 0;
const servers = await start(4891); // not 4791: the manul suite may be serving it
const rows: Record<string, Step[]> = { late: [], never: [] };
try {
  for (let i = 0; i < N; i++)
    for (const [name, c] of Object.entries(CASES)) {
      const f = `${dir}/${name}-${i}.feature`;
      writeFileSync(f, `@url:${URL}\nFeature: bench\n\n  Scenario: ${name}\n    ${pre}\n    When ${c.step}\n`);
      const out = await promisify(execFile)("node", ["src/cli.ts", "run", f, "--record", "all", "--no-agent-report"], {
        env: { ...process.env, DECISIUM_RUN_ID: undefined },
      }).then(
        (o) => o.stdout,
        (e: { stdout: string }) => e.stdout,
      );
      const run = /Run directory: (\S+)/.exec(out)?.[1];
      if (!run) throw new Error(out);
      const steps: Step[] = readFileSync(`${run}/trace.jsonl`, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const s = steps.find((e) => e.type === "step" && e.step === c.step);
      if (s) rows[name].push(s);
      process.stderr.write(`${name} #${i + 1}: ${s?.outcome} ${s?.seconds}s ${s?.jevCalls} calls\n`);
    }
} finally {
  for (const s of servers) s.close();
}

// Baseline: live action Steps of recorded runs (Jev was asked).
const base: Step[] = [];
for (const r of readdirSync("runs")) {
  let t = "";
  try {
    t = readFileSync(`runs/${r}/trace.jsonl`, "utf8");
  } catch {
    continue;
  }
  for (const l of t.trim().split("\n")) {
    const e = JSON.parse(l);
    if (e.type === "step" && e.kind === "action" && e.jevCalls > 0 && !e.at.includes("bench-late-")) base.push(e);
  }
}
const show = (label: string, xs: Step[], expected?: string) =>
  console.log(
    `${label.padEnd(8)} n=${String(xs.length).padEnd(3)}` +
      (expected ? ` right=${xs.filter((s) => s.outcome === expected).length}/${xs.length}` : "") +
      ` s p50=${pct(
        xs.map((s) => s.seconds),
        0.5,
      ).toFixed(2)} p90=${pct(
        xs.map((s) => s.seconds),
        0.9,
      ).toFixed(2)}` +
      ` calls p50=${pct(
        xs.map((s) => s.jevCalls),
        0.5,
      )} p90=${pct(
        xs.map((s) => s.jevCalls),
        0.9,
      )}` +
      ` tokens p50=${pct(
        xs.map((s) => s.inputTokens + s.outputTokens),
        0.5,
      )}`,
  );
for (const [name, c] of Object.entries(CASES)) show(name, rows[name], c.expected);
show("baseline", base);
const blocked = base.filter((s) => s.outcome === "BLOCKED").length;
console.log(`live action Steps that ended BLOCKED (the only ones that can wait): ${blocked}/${base.length}`);
