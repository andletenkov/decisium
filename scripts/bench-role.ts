// Benchmark for Decider.role: does Jev read the kind of element a check names as showing its text (`the "Winter Sale"
// heading should not appear`), and at what cost? Cases in scripts/role-cases.json, labelled by hand:
//   paraphrase: checks written to name a kind, or only a place, or nothing;
//   repo: the repo's own checks (a wording that names a field or a meaning, not an element, is left out).
// Confidently wrong is split by harm: a kind the check does not name narrows a presence check to the wrong elements (an
// absence that passes wrongly); "none" for a named kind reads the text anywhere, as before the question.
// Also: how often a run asks it (only when the quoted text is shown, check.ts kindMatters), estimated from the checks in
// runs/*/log.txt, and its latency and tokens against the median live Step (runs/*/trace.jsonl).
// Usage: node --env-file=.env scripts/bench-role.ts [--concurrency 1]
// Answers are cached in runs/bench-role/cache.json (delete it to re-measure latency).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gate, type Pick } from "../src/decision.ts";
import { JevDecider, jevUsage, MODEL } from "../src/jev.ts";

interface Case {
  text: string;
  role: string;
  set: "paraphrase" | "repo";
}
type Cached = { pick: Pick; ms: number; inputTokens: number; outputTokens: number };

const i = process.argv.indexOf("--concurrency");
const CONCURRENCY = i > 0 ? Number(process.argv[i + 1]) : 1;
const OUT = "runs/bench-role";
const CACHE = join(OUT, "cache.json");
const cases: Case[] = JSON.parse(readFileSync("scripts/role-cases.json", "utf8"));
const cache: Record<string, Cached> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};

const jev = new JevDecider();
const results: (Case & Cached)[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < cases.length) {
      const c = cases[next++];
      const key = `${MODEL}|${c.text}`;
      if (!cache[key]) {
        const before = { ...jevUsage };
        const t0 = performance.now();
        try {
          const pick = await jev.role(c.text);
          // Concurrent calls share jevUsage: tokens are approximate under concurrency > 1.
          cache[key] = {
            pick,
            ms: performance.now() - t0,
            inputTokens: jevUsage.inputTokens - before.inputTokens,
            outputTokens: jevUsage.outputTokens - before.outputTokens,
          };
        } catch (err) {
          console.error(`skip "${c.text}": ${(err as Error).message}`);
          continue;
        }
      }
      results.push({ ...c, ...cache[key] });
    }
  }),
);
mkdirSync(OUT, { recursive: true });
writeFileSync(CACHE, JSON.stringify(cache, null, 1));

/** What the runner uses: the gated choice, else none (the text anywhere). */
const shipped = (p: Pick) => (gate(p) && p.choice !== "none" ? p.choice : "none");
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : Number.NaN;
};
const share = (n: number, of: number) => `${n} (${of ? Math.round((100 * n) / of) : 0}%)`;

const lines = [`# Element-kind benchmark (${MODEL}, ${new Date().toISOString()})`, ""];
lines.push(
  "| set | n | right | wrong: a kind not named (narrows) | wrong: none for a named kind (text anywhere) | wrong: another kind |",
  "|---|---|---|---|---|---|",
);
const misses: string[] = [];
for (const set of ["paraphrase", "repo"] as const) {
  const rs = results.filter((r) => r.set === set);
  const t = { ok: 0, narrows: 0, anywhere: 0, other: 0 };
  for (const r of rs) {
    const got = shipped(r.pick);
    if (got === r.role) t.ok++;
    else {
      t[r.role === "none" ? "narrows" : got === "none" ? "anywhere" : "other"]++;
      misses.push(`- ${set}: "${r.text}" expected ${r.role}, shipped ${got}`);
    }
  }
  lines.push(
    `| ${set} | ${rs.length} | ${share(t.ok, rs.length)} | ${share(t.narrows, rs.length)} | ${share(t.anywhere, rs.length)} | ${share(t.other, rs.length)} |`,
  );
}
lines.push("", `Misses (${misses.length}):`, "", ...misses, "");

// How often it is asked: a check read as presence (any plausible share) whose text is shown, i.e. a presence check that
// passed or an absence that failed. Logs hold live and replayed checks alike.
let checks = 0;
let asked = 0;
let steps = 0;
const secs: number[] = [];
for (const d of existsSync("runs") ? readdirSync("runs") : []) {
  const log = join("runs", d, "log.txt");
  if (existsSync(log)) {
    const text = readFileSync(log, "utf8");
    steps += (text.match(/^(Step|Attempt|Assert): /gm) ?? []).length;
    for (const block of text.split(/^Assert: /m).slice(1)) {
      checks++;
      const kind = /Kind: (.*?) {2}Negated: (\w+)/.exec(block);
      const outcome = /=> (\w+)/.exec(block)?.[1];
      if (!kind || !/presence=(?!0\.0)/.test(kind[1])) continue;
      if (kind[2] === "no" ? outcome === "PASSED" : outcome === "ASSERTION_FAILED") asked++;
    }
  }
  const trace = join("runs", d, "trace.jsonl");
  if (!existsSync(trace)) continue;
  for (const line of readFileSync(trace, "utf8").split("\n")) {
    if (!line.includes('"step"')) continue;
    try {
      const e = JSON.parse(line);
      if (e.type === "step" && e.jevCalls > 0 && e.seconds) secs.push(e.seconds);
    } catch {}
  }
}
const fresh = results.filter((r) => r.ms > 0);
const p50 = pct(
  fresh.map((r) => r.ms),
  50,
);
const stepS = pct(secs, 50);
lines.push(
  "## Cost",
  "",
  `- Request: p50 ${(p50 / 1000).toFixed(2)} s, p90 ${(
    pct(
      fresh.map((r) => r.ms),
      90,
    ) / 1000
  ).toFixed(2)} s; tokens in ~${Math.round(
    pct(
      fresh.map((r) => r.inputTokens),
      50,
    ),
  )}, out ~${Math.round(
    pct(
      fresh.map((r) => r.outputTokens),
      50,
    ),
  )} (n=${fresh.length})`,
  `- Asked at most once per check, live only: on ${share(asked, checks)} of ${checks} checks in runs/*/log.txt (${share(asked, steps)} of ${steps} Steps)`,
  `- Live Step today (${secs.length} Steps from runs/): median ${stepS.toFixed(2)} s; a check that asks it adds +${((100 * p50) / 1000 / stepS).toFixed(0)}% at p50`,
  "- Replay (`--record none`): +0, the answer is stored in the cassette",
);
writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 1));
writeFileSync(join(OUT, "report.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
