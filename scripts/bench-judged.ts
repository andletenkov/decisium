// Benchmark for ADR 0001 step 1: if --judged covered every kind of check (not only fuzzy), how often would Jev's own
// verdict (`satisfied`, p >= 0.8, as check.ts judges a fuzzy check) be right, and how often confidently wrong?
// Cases, from the latest run of each check in runs/*/trace.jsonl under --at (default examples/), on the page code read:
//   holds:     a check code PASSED in that run (label: satisfied);
//   near miss: the same check with its quoted value changed a little (label: not satisfied): a digit swapped, a word
//              prefixed ("Scheduled" -> "Rescheduled"), a count off by one. The page is unchanged, so it cannot hold.
// Quoted variant (ADR 0001 decision): the verdict counts only with evidence code verifies. The evidence is the element
// Jev picks as the check's subject (p >= 0.8); code reads that element's own text (so the quote is on the page) and
// requires it to contain the check's quoted value with the comparison code uses today. No evidence: unsure.
// Cost: the verdict is one more question in the assess request; measured as assess with it minus assess without it,
// against the median live Step of runs/ (`jevCalls > 0`).
// Usage: node --env-file=.env scripts/bench-judged.ts [--at examples/] [--limit 0] [--concurrency 4]
// Answers are cached in runs/bench-judged/cache.json (delete it to re-measure).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JevDecider, jevUsage, MODEL } from "../src/jev.ts";
import { containsValue } from "../src/check.ts";
import { assertableText, parseSnapshot } from "../src/observation.ts";

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const AT = arg("at", "examples/");
const LIMIT = Number(arg("limit", "0"));
const CONCURRENCY = Number(arg("concurrency", "4"));
const OUT = "runs/bench-judged";
const CACHE = join(OUT, "cache.json");
const THRESHOLD = 0.8; // check.ts JUDGED_THRESHOLD

/** A near miss of `v`, or undefined when none is meaningful. */
function nearMiss(v: string): string | undefined {
  const digits = v.match(/\d\d/);
  if (digits?.index !== undefined && digits[0][0] !== digits[0][1])
    return v.slice(0, digits.index) + digits[0][1] + digits[0][0] + v.slice(digits.index + 2); // $2,397 -> $2,937
  const n = v.match(/^\d+$/);
  if (n) return String(Number(v) - 1 || 2); // 15 rows -> 14
  if (/^[A-Za-z]/.test(v)) return `Re${v[0].toLowerCase()}${v.slice(1)}`; // Scheduled -> Rescheduled
  return undefined;
}
console.assert(
  nearMiss("$2,397") === "$2,937" && nearMiss("15") === "51" && nearMiss("7") === "6" && nearMiss("1") === "2",
);
console.assert(nearMiss("Scheduled") === "Rescheduled" && nearMiss("11") === "10" && nearMiss("—") === undefined);

interface Case {
  at: string;
  step: string;
  ui: string;
  holds: boolean;
  negated: boolean;
  set: "holds" | "near miss";
}
// Latest reading of each check: the last observe before its passing step event, per feature line.
const latest = new Map<string, { step: string; ui: string }>();
const negated = new Set<string>(); // Steps code read as negated in any run (older traces lack some assess events)
for (const r of readdirSync("runs").sort()) {
  const p = join("runs", r, "trace.jsonl");
  if (!existsSync(p)) continue;
  let ui: string | undefined;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line) continue;
    const e = JSON.parse(line);
    if (e.type === "observe") ui = e.ui;
    if (e.type === "scenario") ui = undefined;
    if (e.type === "assess" && e.answer?.negated?.choice === "yes") negated.add(e.step);
    if (e.type === "step" && e.kind === "assertion" && e.outcome === "PASSED" && e.at?.startsWith(AT) && ui)
      latest.set(e.at, { step: e.step, ui });
  }
}
const cases: Case[] = [];
for (const [at, { step, ui }] of latest) {
  cases.push({ at, step, ui, holds: true, negated: negated.has(step), set: "holds" });
  const quoted = step.match(/"([^"]+)"/);
  const miss = quoted && nearMiss(quoted[1]);
  // A near miss the page shows anyway is no near miss ("Re..." may exist): skip it rather than mislabel.
  // A negated check's near miss still holds ("Rebuy milk" should not appear): no near miss there, as code read it.
  if (miss && !negated.has(step) && !ui.includes(miss))
    cases.push({
      at,
      step: step.replace(`"${quoted[1]}"`, `"${miss}"`),
      ui,
      holds: false,
      negated: false,
      set: "near miss",
    });
}
const todo = LIMIT ? cases.slice(0, LIMIT) : cases;

type Cached = {
  p?: number;
  quote?: string | null;
  judgedMs: number;
  plainMs: number;
  inT: number;
  outT: number;
  plainInT: number;
};
const cache: Record<string, Cached> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const jev = new JevDecider();
const results: (Case & Cached)[] = [];
let next = 0;
const obs = (ui: string) => parseSnapshot(ui).readable;
async function timed(step: string, ui: string, judged: boolean) {
  const before = { ...jevUsage },
    t0 = performance.now();
  const a = await jev.assess(step, parseSnapshot(ui), judged);
  // Concurrent calls share jevUsage: tokens are approximate under concurrency > 1.
  return {
    a,
    ms: performance.now() - t0,
    inT: jevUsage.inputTokens - before.inputTokens,
    outT: jevUsage.outputTokens - before.outputTokens,
  };
}
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < todo.length) {
      const c = todo[next++];
      const key = `${MODEL}|${c.at}|${c.step}`;
      if (!cache[key] || !("quote" in cache[key]))
        try {
          const j = await timed(c.step, c.ui, true);
          const plain = await timed(c.step, c.ui, false);
          const s = j.a.subject;
          const el =
            (s.probabilities[s.choice] ?? 0) >= THRESHOLD ? obs(c.ui).find((e) => e.ref === s.choice) : undefined;
          cache[key] = {
            p: j.a.judged,
            quote: el ? (assertableText(el) ?? el.line) : null,
            judgedMs: j.ms,
            plainMs: plain.ms,
            inT: j.inT,
            outT: j.outT,
            plainInT: plain.inT,
          };
        } catch (err) {
          console.error(`skip ${c.at} "${c.step}": ${(err as Error).message}`);
          continue;
        }
      results.push({ ...c, ...cache[key] });
    }
  }),
);
mkdirSync(OUT, { recursive: true });
writeFileSync(CACHE, JSON.stringify(cache, null, 1));

function pct(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : Number.NaN;
}
type Verdict = "right" | "unsure" | "wrong";
const verdict = (r: Case & Cached): Verdict => {
  const p = r.p ?? 0.5;
  const yes = p >= THRESHOLD,
    no = 1 - p >= THRESHOLD;
  return !yes && !no ? "unsure" : yes === r.holds ? "right" : "wrong";
};
const quotedVerdict = (r: Case & Cached): Verdict => {
  const v = r.step.match(/"([^"]+)"/)?.[1];
  if (!v || r.negated || (r.p ?? 0.5) < THRESHOLD) return verdict(r);
  if (!r.quote) return "unsure";
  return containsValue(r.quote, v) === r.holds ? "right" : "wrong";
};
const lines = [
  `# Judged-every-kind benchmark (${MODEL}, ${new Date().toISOString()})`,
  "",
  `Checks from \`runs/*/trace.jsonl\` under \`${AT}\`; verdict: Jev's \`satisfied\` at p >= ${THRESHOLD}.`,
  "",
  "| variant | set | n | right | unsure (AMBIGUOUS) | confidently wrong |",
  "|---|---|---|---|---|---|",
];
const wrong: string[] = [];
for (const [name, f] of [
  ["verdict", verdict],
  ["quoted", quotedVerdict],
] as const)
  for (const set of ["holds", "near miss"] as const) {
    const rs = results.filter((r) => r.set === set);
    const n = (v: Verdict) => rs.filter((r) => f(r) === v).length;
    const pc = (k: number) => `${k} (${rs.length ? Math.round((100 * k) / rs.length) : 0}%)`;
    lines.push(`| ${name} | ${set} | ${rs.length} | ${pc(n("right"))} | ${pc(n("unsure"))} | ${pc(n("wrong"))} |`);
    for (const r of rs.filter((x) => f(x) !== "right"))
      wrong.push(
        `- ${name} ${f(r)}, ${set}: ${r.at} "${r.step}" p=${r.p?.toFixed(2)} quote=${JSON.stringify(r.quote)}`,
      );
  }
const fresh = results.filter((r) => r.judgedMs > 0);
const added = fresh.map((r) => r.judgedMs - r.plainMs);
const live: number[] = [];
for (const r of readdirSync("runs")) {
  const p = join("runs", r, "trace.jsonl");
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split("\n"))
    if (line.includes('"type":"step"')) {
      const e = JSON.parse(line);
      if (e.jevCalls > 0 && e.seconds) live.push(e.seconds);
    }
}
const stepS = pct(live, 50);
lines.push(
  "",
  `Not right (${wrong.length}):`,
  "",
  ...wrong,
  "",
  "## Cost",
  "",
  `- assess with the verdict: p50 ${(
    pct(
      fresh.map((r) => r.judgedMs),
      50,
    ) / 1000
  ).toFixed(2)} s, p90 ${(
    pct(
      fresh.map((r) => r.judgedMs),
      90,
    ) / 1000
  ).toFixed(2)} s; without: p50 ${(
    pct(
      fresh.map((r) => r.plainMs),
      50,
    ) / 1000
  ).toFixed(2)} s, p90 ${(
    pct(
      fresh.map((r) => r.plainMs),
      90,
    ) / 1000
  ).toFixed(2)} s`,
  `- added by the verdict: p50 ${(pct(added, 50) / 1000).toFixed(2)} s, p90 ${(pct(added, 90) / 1000).toFixed(2)} s; tokens in ~${pct(
    fresh.map((r) => r.inT - r.plainInT),
    50,
  )}, out ~${pct(
    fresh.map((r) => r.outT),
    50,
  )} per assess with it (n=${fresh.length})`,
  `- median live Step (${live.length} from runs/): ${stepS.toFixed(2)} s; asked on every check Step with --judged, also on replay (verdicts are never stored)`,
);
writeFileSync(join(OUT, "report.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
