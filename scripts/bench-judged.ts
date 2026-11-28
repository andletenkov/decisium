// Benchmark for ADR 0001 (--judge-all): Jev judges every check, and code verifies the evidence it names
// (check.ts judgedCheck). The evidence question replaces the subject question, so the judged request is the size of a
// normal one; as shipped it is a second request, made only for a check code cannot decide.
// Per case, outcomes from the real check.ts verdict():
//   today:          assess as today, code compares (no --judged);
//   bare verdict:   Jev's verdict alone (p >= 0.8 pass / fail, else AMBIGUOUS);
//   Jev judges all: assess(..., "all") on every check, verdict() with the evidence check;
//   --judge-all:    as shipped (runner.ts): code first, Jev judges only what code leaves AMBIGUOUS/UNVERIFIABLE.
// Cases, from the latest passing run of each check in runs/*/trace.jsonl under --at (default examples/). Every label is
// known by construction; a case that fails is made by changing the check's wording or the page snapshot, never both:
//   holds / near miss:     the check as written; its quoted value nudged ("Publications" -> "Republications")
//   negated holds / shown: "X should not appear": a value the page lacks / one it shows (or written into its area)
//   state holds / flipped: a state check as written; the page with its subject's state flag flipped
//   every / every but one, none / none but one: a table column made uniform (or made free of a value) in the snapshot,
//                          then one row (the last, the one a skimming reader misses) changed back
// Cost as shipped: the second request (time, tokens) on the cases that fall back, how often they do here, and how often
// a check Step of a real run (runs/*/trace.jsonl) ends where code cannot decide (AMBIGUOUS, UNVERIFIABLE): the rate at
// which a run would ask it.
// Usage: node --env-file=.env scripts/bench-judged.ts [--at examples/] [--concurrency 1]
// Answers are cached in runs/bench-judged/cache.json (delete it to re-measure). Tokens are exact at --concurrency 1.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Expectation, STATE_FLAG, verdict } from "../src/check.ts";
import type { Assessment, Judged, STATES } from "../src/decision.ts";
import { JevDecider, jevUsage, MODEL } from "../src/jev.ts";
import { parseSnapshot, withPage } from "../src/observation.ts";
import { readStep } from "../src/step.ts";

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const AT = arg("at", "examples/");
const CONCURRENCY = Number(arg("concurrency", "1"));
const OUT = "runs/bench-judged";
const CACHE = join(OUT, "cache.json");
const T = 0.8; // check.ts JUDGED_THRESHOLD and the confidence gate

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
console.assert(nearMiss("$2,397") === "$2,937" && nearMiss("15") === "51" && nearMiss("7") === "6");
console.assert(nearMiss("Scheduled") === "Rescheduled" && nearMiss("11") === "10" && nearMiss("—") === undefined);

const SETS = [
  "holds",
  "near miss",
  "negated holds",
  "negated shown",
  "state holds",
  "state flipped",
  "every",
  "every but one",
  "none",
  "none but one",
] as const;
interface Case {
  at: string;
  step: string;
  ui: string;
  holds: boolean;
  set: (typeof SETS)[number];
}
const quoted = (step: string) => step.match(/"([^"]+)"/)?.[1];
const lineRef = (l: string) => l.match(/\[ref=(\w+)\]/)?.[1];
const indent = (l: string) => /^\s*/.exec(l)![0].length;

// Latest reading of each passing check: its page, and how code read it (kind, negation, area, subject).
type Recorded = { step: string; ui: string; a: Record<string, { choice: string }> };
const latest = new Map<string, Recorded>();
const pages = new Map<string, string[]>(); // every page observed, per feature file
let seen: string[] = [];
for (const r of readdirSync("runs").sort()) {
  const p = join("runs", r, "trace.jsonl");
  if (!existsSync(p)) continue;
  seen = [];
  let ui: string | undefined;
  let assess: { step: string; answer: Recorded["a"] } | undefined;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line) continue;
    const e = JSON.parse(line);
    if (e.type === "observe") {
      ui = e.ui;
      seen.push(e.ui);
    }
    if (e.type === "step" && e.at?.startsWith(AT)) {
      const f = e.at.split(":")[0];
      pages.set(f, [...(pages.get(f) ?? []), ...seen]);
      seen = [];
    }
    if (e.type === "scenario") ui = assess = undefined;
    if (e.type === "assess") assess = e;
    if (e.type === "step" && e.kind === "assertion" && e.outcome === "PASSED" && e.at?.startsWith(AT) && ui)
      if (assess && assess.step === e.step && assess.answer.negated)
        latest.set(e.at, { step: e.step, ui, a: assess.answer });
  }
}

/** `ui` with the first named element inside `ref` (or the page's main content) renamed to `text`. */
function writeInto(ui: string, ref: string | undefined, text: string): string | undefined {
  const lines = ui.split("\n");
  let start = lines.findIndex((l) => ref && lineRef(l) === ref);
  if (start < 0) start = lines.findIndex((l) => /- main\b/.test(l));
  if (start < 0) return undefined;
  for (let i = start + 1; i < lines.length && indent(lines[i]) > indent(lines[start]); i++)
    if (/- (listitem|cell|row|link|paragraph|generic|heading)\b/.test(lines[i]) && /"[^"]+"|: \S/.test(lines[i])) {
      lines[i] = lines[i].replace(/"[^"]+"/, JSON.stringify(text)).replace(/: \S.*$/, `: ${text}`);
      return lines.join("\n");
    }
  return undefined;
}
/** `ui` with the state flag of `ref` flipped (the attribute removed, or added). */
function flip(ui: string, ref: string, state: keyof typeof STATES): string | undefined {
  const lines = ui.split("\n");
  const i = lines.findIndex((l) => lineRef(l) === ref);
  if (i < 0) return undefined;
  // As check.ts stateOf: a navigation link is "selected" via aria-current.
  const flag = STATE_FLAG[state][0] === "selected" && /- link\b/.test(lines[i]) ? "current" : STATE_FLAG[state][0];
  const l = lines[i];
  lines[i] = l.includes(`[${flag}]`)
    ? l.replace(` [${flag}]`, "")
    : l.replace(` [ref=${ref}]`, ` [${flag}] [ref=${ref}]`);
  return lines[i] === l ? undefined : lines.join("\n");
}
/** A table in `ui` with >= 3 data rows and a column every row names: the column's header and its cell lines. */
function column(ui: string): { header: string; cells: number[] } | undefined {
  const lines = ui.split("\n");
  const headers: string[] = [];
  const rows: number[][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/- row\b/.test(lines[i])) continue;
    const cells: number[] = [];
    for (let j = i + 1; j < lines.length && indent(lines[j]) > indent(lines[i]); j++)
      if (indent(lines[j]) === indent(lines[i]) + 2) {
        const h = lines[j].match(/- columnheader "([^"]+)"/);
        if (h) headers.push(h[1]);
        if (/- (cell|gridcell)\b/.test(lines[j])) cells.push(j);
      }
    if (cells.length) rows.push(cells);
  }
  const width = headers.length;
  const data = rows.filter((r) => r.length === width);
  if (width < 2 || data.length < 3) return undefined;
  for (let k = 0; k < width; k++) {
    const cells = data.map((r) => r[k]);
    if (cells.every((c) => /"[^"]+"/.test(lines[c]))) return { header: headers[k], cells };
  }
  return undefined;
}
const rename = (ui: string, at: number[], text: string) =>
  ui
    .split("\n")
    .map((l, i) => (at.includes(i) ? l.replace(/"[^"]+"/, JSON.stringify(text)) : l))
    .join("\n");

const cases: Case[] = [];
for (const [at, { step, ui, a }] of latest) {
  const v = quoted(step);
  const kind = a.kind?.choice;
  const negated = a.negated?.choice === "yes";
  if (kind === "state") {
    cases.push({ at, step, ui, holds: true, set: "state holds" });
    const flipped = a.subject && flip(ui, a.subject.choice, a.state.choice as keyof typeof STATES);
    if (flipped) cases.push({ at, step, ui: flipped, holds: false, set: "state flipped" });
  } else if (negated) {
    cases.push({ at, step, ui, holds: true, set: "negated holds" });
    const shown = v && writeInto(ui, a.area?.choice, v);
    if (shown) cases.push({ at, step, ui: shown, holds: false, set: "negated shown" });
  } else {
    cases.push({ at, step, ui, holds: true, set: "holds" });
    const miss = v && nearMiss(v);
    // The same page, the wording negated: the value it showed must not appear (fails); a value it lacks (holds).
    if (v && kind === "presence") {
      cases.push({ at, step: `"${v}" should not appear`, ui, holds: false, set: "negated shown" });
      if (miss && !ui.includes(miss))
        cases.push({ at, step: `"${miss}" should not appear`, ui, holds: true, set: "negated holds" });
    }
    // A near miss the page shows anyway is no near miss ("Re..." may exist): skip it rather than mislabel.
    if (miss && !ui.includes(miss))
      cases.push({ at, step: step.replace(`"${v}"`, `"${miss}"`), ui, holds: false, set: "near miss" });
  }
}
// Synthetic cases from every page observed, a few per feature (cases need a page that has them).
const PER_FEATURE = 3;
const STATEFUL =
  /- (checkbox|radio|switch|tab|button|link|option|treeitem|menuitemcheckbox) "([^"]+)"(.*)\[ref=(\w+)\]/;
for (const [feature, uis] of pages) {
  const at = `${feature} (synthetic)`;
  const done = new Set<string>();
  let tables = 0;
  let states = 0;
  for (const ui of uis) {
    // A column made uniform: every row / no row, and the same with the last row changed.
    const col = tables < PER_FEATURE ? column(ui) : undefined;
    if (col && !done.has(`col ${col.header}`)) {
      done.add(`col ${col.header}`);
      tables++;
      const lines = ui.split("\n");
      const values = col.cells.map((c) => lines[c].match(/"([^"]+)"/)![1]);
      const x = values[0];
      const y = values.find((s) => s !== x && !s.includes(x) && !x.includes(s));
      const last = col.cells.slice(-1);
      const uniform = rename(ui, col.cells, x);
      const every = `every row should show "${x}" in the ${col.header} column`;
      cases.push({ at, step: every, ui: uniform, holds: true, set: "every" });
      if (y && !uniform.includes(y)) {
        cases.push({ at, step: every, ui: rename(uniform, last, y), holds: false, set: "every but one" });
        const none = `no row should show "${y}" in the ${col.header} column`;
        cases.push({ at, step: none, ui: uniform, holds: true, set: "none" });
        cases.push({ at, step: none, ui: rename(uniform, last, y), holds: false, set: "none but one" });
      }
    }
    // A control's state as the page shows it (holds), and the page with that flag flipped (fails).
    for (const line of ui.split("\n")) {
      if (states >= PER_FEATURE) break;
      const m = line.match(STATEFUL);
      if (!m || done.has(`state ${m[2]}`)) continue;
      const found = Object.entries(STATE_FLAG).find(([, [flag, on]]) => on && m[3].includes(`[${flag}]`));
      if (!found) continue;
      const [state, [flag]] = found;
      done.add(`state ${m[2]}`);
      states++;
      const step = `the "${m[2]}" ${m[1]} should be ${state}`;
      cases.push({ at, step, ui, holds: true, set: "state holds" });
      cases.push({
        at,
        step,
        ui: ui.replace(line, line.replace(` [${flag}]`, "")),
        holds: false,
        set: "state flipped",
      });
    }
  }
}

/** The page as the runner sees it: the URL and title as readable pseudo-elements (withPage). */
function page(ui: string) {
  const o = parseSnapshot(ui);
  const url = ui.match(/^- url: (.*)$/m)?.[1];
  return url ? withPage(o, url, ui.match(/^- title: (.*)$/m)?.[1] ?? "") : o;
}
const jev = new JevDecider();
type Asked = { a: Assessment; ms: number; tokens: number };
type Cached = { today: Asked; all: Asked };
const cache: Record<string, Cached> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const results: (Case & Cached)[] = [];
let next = 0;
async function ask(c: Case, judged: Judged): Promise<Asked> {
  const before = jevUsage.inputTokens + jevUsage.outputTokens;
  const t0 = performance.now();
  const a = await jev.assess(c.step, page(c.ui), judged);
  return { a, ms: performance.now() - t0, tokens: jevUsage.inputTokens + jevUsage.outputTokens - before };
}
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      const key = `${MODEL}|${c.at}|${c.step}|${c.ui.length}|${c.set}`;
      if (!cache[key])
        try {
          // Alternating order: a warm cache favours the second call.
          if (i % 2) {
            const today = await ask(c, false);
            cache[key] = { today, all: await ask(c, "all") };
          } else {
            const all = await ask(c, "all");
            cache[key] = { all, today: await ask(c, false) };
          }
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

type Outcome = "pass" | "fail" | "ambiguous";
const expectation = (r: Case): Expectation => ({ values: readStep({ text: r.step, kind: "assertion" }).values });
const outcome = (o: string): Outcome =>
  ["PASSED", "JUDGED_PASSED"].includes(o)
    ? "pass"
    : ["ASSERTION_FAILED", "JUDGED_FAILED"].includes(o)
      ? "fail"
      : "ambiguous";
const today = (r: Case & Cached) => outcome(verdict(r.today.a, page(r.ui), expectation(r)).outcome);
const bare = (r: Case & Cached): Outcome => {
  const p = r.all.a.judged ?? 0.5;
  return p >= T ? "pass" : 1 - p >= T ? "fail" : "ambiguous";
};
const judgeAll = (r: Case & Cached) => verdict(r.all.a, page(r.ui), expectation(r));
/** Code first; --judge-all only where code cannot decide (AMBIGUOUS, UNVERIFIABLE). */
const fallback = (r: Case & Cached): Outcome => {
  const t = today(r);
  return t === "ambiguous" ? outcome(judgeAll(r).outcome) : t;
};

function pct(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : Number.NaN;
}
const lines = [
  `# --judge-all benchmark (${MODEL}, ${new Date().toISOString()})`,
  "",
  `Checks from \`runs/*/trace.jsonl\` under \`${AT}\`. Right / ambiguous / wrong: pass when it holds, fail when not.`,
  "",
  "| set | n | today (code) | bare verdict | Jev judges all | --judge-all (code, then Jev) |",
  "|---|---|---|---|---|---|",
];
const misses: string[] = [];
for (const set of SETS) {
  const rs = results.filter((r) => r.set === set);
  if (!rs.length) continue;
  const score = (o: Outcome, holds: boolean) =>
    o === "ambiguous" ? "ambiguous" : (o === "pass") === holds ? "right" : "wrong";
  const three = (f: (r: Case & Cached) => Outcome) =>
    ["right", "ambiguous", "wrong"]
      .map((x) => `${Math.round((100 * rs.filter((r) => score(f(r), r.holds) === x).length) / rs.length)}%`)
      .join(" / ");
  lines.push(
    `| ${set} | ${rs.length} | ${three(today)} | ${three(bare)} | ${three((r) => outcome(judgeAll(r).outcome))} | ${three(fallback)} |`,
  );
  for (const r of rs) {
    const sc = score(fallback(r), r.holds);
    const v = today(r) === "ambiguous" ? judgeAll(r) : verdict(r.today.a, page(r.ui), expectation(r));
    if (sc !== "right") misses.push(`- ${set}, ${sc}: ${r.at} "${r.step}" (${(v.reason ?? "").slice(0, 160)})`);
  }
}
const live: number[] = [];
for (const r of readdirSync("runs")) {
  const p = join("runs", r, "trace.jsonl");
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split("\n"))
    if (line.includes('"type":"step"')) {
      const e = JSON.parse(line);
      if (e.kind === "assertion" && e.jevCalls > 0 && e.seconds) live.push(e.seconds);
    }
}
const s = (x: number) => `${(x / 1000).toFixed(2)} s`;
const step = pct(live, 50) * 1000;
const row = (name: string, xs: number[], f = s) => `| ${name} | ${f(pct(xs, 50))} | ${f(pct(xs, 90))} |`;
// As shipped, Jev is asked the second request only where code cannot decide.
const fell = results.filter((r) => today(r) === "ambiguous");
const undecided = new Set(["AMBIGUOUS", "UNVERIFIABLE"]);
let checks = 0;
let open = 0;
for (const r of readdirSync("runs")) {
  const p = join("runs", r, "trace.jsonl");
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split("\n"))
    if (line.includes('"kind":"assertion"')) {
      const e = JSON.parse(line);
      if (e.type !== "step") continue;
      checks++;
      if (undecided.has(e.outcome)) open++;
    }
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const perStep = (open / checks) * mean(fell.map((r) => r.all.ms));
lines.push(
  "",
  `Not right with --judge-all as shipped (${misses.length}):`,
  "",
  ...misses,
  "",
  "## Cost as shipped",
  "",
  `The judged request is made only when code cannot decide: ${fell.length} of ${results.length} cases here (the near-miss and synthetic sets are built to be hard), and ${open} of ${checks} check Steps (${((100 * open) / checks).toFixed(1)}%) in real runs (runs/*/trace.jsonl).`,
  "",
  `| per check that falls back (n = ${fell.length}) | p50 | p90 |`,
  "|---|---|---|",
  row(
    "first request (assess today)",
    fell.map((r) => r.today.ms),
  ),
  row(
    "added: the judged request",
    fell.map((r) => r.all.ms),
  ),
  row(
    "tokens, first request",
    fell.map((r) => r.today.tokens),
    String,
  ),
  row(
    "tokens added",
    fell.map((r) => r.all.tokens),
    String,
  ),
  "",
  `- Median live check Step (${live.length} from runs/): ${s(step)}. A check that falls back takes +${Math.round(
    (100 *
      pct(
        fell.map((r) => r.all.ms),
        50,
      )) /
      step,
  )}% at p50; averaged over all check Steps at the real-run rate: +${s(perStep)} (+${Math.round((100 * perStep) / step)}%).`,
  "- Replay: a judged verdict is never stored, so a check that falls back asks it on every run, cassette or not.",
);
writeFileSync(join(OUT, "report.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
