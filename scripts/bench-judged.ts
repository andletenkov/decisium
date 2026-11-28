// Benchmark for ADR 0001: may Jev judge any check, if code verifies the evidence it gives?
// One rule for every check (judged(), below):
//   Jev's verdict `satisfied` (p >= 0.8 yes / no, else AMBIGUOUS), plus one request with two questions over the same
//   elements: "which elements show what decides `check`" (evidence: the smallest set of top answers holding p >= 0.8)
//   and "which element shows that `check` does NOT hold" (a confident counterexample contradicts a yes: AMBIGUOUS).
//   A yes passes only if code verifies the evidence: for a state check, an evidence element is in the state (the
//   flags code reads today); for a check quoting a value, an evidence element contains it (none does, if negated).
// Cases, from the latest passing run of each check in runs/*/trace.jsonl under --at (default examples/). Every label is
// known by construction; a case that fails is made by changing the check's wording or the page snapshot, never both:
//   holds / near miss:     the check as written; its quoted value nudged ("Publications" -> "Republications")
//   negated holds / shown: "X should not appear" as written; the page with X written into the area the check names
//   state holds / flipped: a state check as written; the page with its subject's state flag flipped
//   every / every but one, none / none but one: a table column made uniform (or made free of a value) in the snapshot,
//                          then one row (the last, the one a skimming reader misses) changed back
// Also: the bare verdict without evidence, for comparison; and the time each request adds against the median live Step.
// Usage: node --env-file=.env scripts/bench-judged.ts [--at examples/] [--concurrency 4]
// Answers are cached in runs/bench-judged/cache.json (delete it to re-measure).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { containsValue, STATE_FLAG } from "../src/check.ts";
import type { STATES } from "../src/decision.ts";
import { choice } from "../src/decision-provider.ts";
import { JevDecider, jevUsage, MODEL, narrow, reduceUi } from "../src/jev.ts";
import { assertableText, type Element, parseSnapshot, withPage } from "../src/observation.ts";
import { createProvider } from "../src/providers.ts";

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const AT = arg("at", "examples/");
const CONCURRENCY = Number(arg("concurrency", "4"));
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
const provider = createProvider();
const jev = new JevDecider();
type Pick = { choice: string; probabilities: Record<string, number> };
/** The evidence request: the elements that decide `check`, and one that shows it does not hold. */
async function evidence(check: string, ui: string) {
  const o = page(ui);
  let tokens = 0;
  const ask = async (state: Record<string, string>, questions: Record<string, ReturnType<typeof choice>>) => {
    const r = await provider.decide({ state, questions }, { timeoutMs: 30000 });
    tokens += (r.usage?.inputTokens ?? 0) + (r.usage?.outputTokens ?? 0);
    return r.answers as Record<string, Pick>;
  };
  const reduced = await reduceUi(
    ui,
    async (sections) =>
      (
        await ask(
          { check, ...sections },
          {
            pick: choice(
              "Which of these sections of the page holds what `check` needs?",
              Object.fromEntries(Object.keys(sections).map((k) => [k, `section \`${k}\``])),
            ),
          },
        )
      ).pick,
  );
  const state = { check, ui: reduced };
  const EVIDENCE =
    "Which element in `ui` shows the text, value or state that decides whether `check` holds, regardless of whether it does?";
  const COUNTER = "Which element in `ui` shows that `check` does NOT hold?";
  const options = await narrow(
    Object.fromEntries(o.readable.map((e) => [e.ref, e.line])),
    { none: "No element in `ui` shows it." },
    async (c) => (await ask(state, { pick: choice(EVIDENCE, c) })).pick,
  );
  const a = await ask(state, { evidence: choice(EVIDENCE, options), counter: choice(COUNTER, options) });
  return { evidence: a.evidence, counter: a.counter, tokens };
}

type Cached = {
  a: Pick & { judged?: number; negated: Pick; kind: Pick; state: Pick };
  evidence: Pick;
  counter: Pick;
  assessMs: number;
  plainMs: number;
  evidenceMs: number;
  evidenceTokens: number;
  /** The evidence questions asked inside the assess request (one request), timed against assess today, paired. */
  inline?: Cached["a"] & { evidence: Pick; counter: Pick };
  inlineMs?: number;
  inlineTokens?: number;
  pairedPlainMs?: number;
  pairedPlainTokens?: number;
};
const cache: Record<string, Cached> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const results: (Case & Cached)[] = [];
let next = 0;
const ms = async <R>(f: () => Promise<R>): Promise<[R, number]> => {
  const t0 = performance.now();
  return [await f(), performance.now() - t0];
};
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < cases.length) {
      const c = cases[next++];
      const key = `${MODEL}|${c.at}|${c.step}|${c.ui.length}|${c.set}`;
      if (cache[key] && !cache[key].inline)
        try {
          // Paired, in alternating order (a warm cache favours the second call); tokens exact at --concurrency 1.
          const run = async (evidence: boolean) => {
            const before = { ...jevUsage };
            const [a, t] = await ms(() => jev.assess(c.step, page(c.ui), evidence, evidence));
            return {
              a,
              t,
              tokens: jevUsage.inputTokens + jevUsage.outputTokens - before.inputTokens - before.outputTokens,
            };
          };
          const first = next % 2 === 0;
          const x = await run(first);
          const y = await run(!first);
          const [inl, plain] = first ? [x, y] : [y, x];
          Object.assign(cache[key], {
            inline: { ...(inl.a as unknown as Cached["a"]), judged: inl.a.judged },
            inlineMs: inl.t,
            inlineTokens: inl.tokens,
            pairedPlainMs: plain.t,
            pairedPlainTokens: plain.tokens,
          });
        } catch (err) {
          console.error(`skip inline ${c.at} "${c.step}": ${(err as Error).message}`);
        }
      if (!cache[key])
        try {
          const [a, assessMs] = await ms(() => jev.assess(c.step, page(c.ui), true));
          const [, plainMs] = await ms(() => jev.assess(c.step, page(c.ui), false));
          const [ev, evidenceMs] = await ms(() => evidence(c.step, c.ui));
          cache[key] = {
            a: { ...(a as unknown as Cached["a"]), judged: a.judged },
            evidence: ev.evidence,
            counter: ev.counter,
            assessMs,
            plainMs,
            evidenceMs,
            evidenceTokens: ev.tokens,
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

type Outcome = "pass" | "fail" | "ambiguous";
const sure = (p: Pick | undefined) => (p && (p.probabilities[p.choice] ?? 0) >= T ? p.choice : undefined);
function bare(r: Case & Cached): Outcome {
  const p = r.a.judged ?? 0.5;
  return p >= T ? "pass" : 1 - p >= T ? "fail" : "ambiguous";
}
/** A case read from the one-request answers. */
const inline = (r: Case & Cached): Case & Cached =>
  r.inline ? { ...r, a: r.inline, evidence: r.inline.evidence, counter: r.inline.counter } : r;
/** The rule under test. Returns the outcome and why. */
function judged(r: Case & Cached): [Outcome, string] {
  const verdict = bare(r);
  const v = quoted(r.step);
  const kind = sure(r.a.kind);
  const verifiable = !!v && kind !== "state" && kind !== "fuzzy";
  // Every claim that something is shown is verified: a pass, and the fail of a negated check ("X is there"). A fail
  // that says a value is missing cannot be (evidence of absence is the page unread), so it stands as a fail.
  const claimsShown = verdict === "pass" || (verifiable && sure(r.a.negated) === "yes");
  if (verdict === "ambiguous" || !claimsShown) return [verdict, `p=${r.a.judged?.toFixed(2)}`];
  const counter = sure(r.counter);
  if (verdict === "pass" && counter && counter !== "none") return ["ambiguous", `counterexample ${counter}`];
  const ranked = Object.entries(r.evidence.probabilities).sort((x, y) => y[1] - x[1]);
  const refs: string[] = [];
  let mass = 0;
  for (const [ref, p] of ranked) {
    if (mass >= T) break;
    refs.push(ref);
    mass += p;
  }
  const o = page(r.ui);
  const els = refs.map((ref) => o.readable.find((e) => e.ref === ref)).filter((e): e is Element => !!e);
  if (mass < T || !els.length) return ["ambiguous", "no evidence"];
  const shown = els.map((e) => e.line).join(" | ");
  if (kind === "state") {
    const state = sure(r.a.state) as keyof typeof STATES | undefined;
    if (!state) return ["ambiguous", "state unsure"];
    const [flag, on] = STATE_FLAG[state];
    // As check.ts stateOf: a navigation link is "selected" via aria-current.
    const ok = els.some(
      (e) => e.state.split(/\s+/).includes(`[${flag === "selected" && e.role === "link" ? "current" : flag}]`) === on,
    );
    return [ok ? "pass" : "fail", shown];
  }
  if (!verifiable) return ["pass", shown];
  const negated = sure(r.a.negated);
  if (!negated) return ["ambiguous", "negation unsure"];
  // The evidence of "X should not appear" is where X would be: the elements the check names.
  const hit = els.some((e) => containsValue(`${assertableText(e) ?? ""} ${e.text} ${e.line}`, v));
  const outcome = hit === (negated === "yes") ? "fail" : "pass";
  // Code's reading of the evidence decides; a verdict it contradicts is not trusted either way.
  return [outcome === verdict ? outcome : "ambiguous", shown];
}

function pct(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : Number.NaN;
}
const lines = [
  `# Judged checks with verified evidence (${MODEL}, ${new Date().toISOString()})`,
  "",
  `Checks from \`runs/*/trace.jsonl\` under \`${AT}\`. Right: pass when it holds, fail when not. Wrong: the opposite.`,
  "",
  "| set | n | bare: right / ambiguous / wrong | separate request: right / ambiguous / wrong | inside assess: right / ambiguous / wrong |",
  "|---|---|---|---|---|",
];
const misses: string[] = [];
for (const set of SETS) {
  const rs = results.filter((r) => r.set === set);
  if (!rs.length) continue;
  const score = (o: Outcome, holds: boolean) =>
    o === "ambiguous" ? "ambiguous" : (o === "pass") === holds ? "right" : "wrong";
  const pc = (k: number) => `${Math.round((100 * k) / rs.length)}%`;
  const count = (f: (r: Case & Cached) => Outcome, s: string) =>
    pc(rs.filter((r) => score(f(r), r.holds) === s).length);
  const ev = (r: Case & Cached) => judged(r)[0];
  const inl = (r: Case & Cached) => judged(inline(r))[0];
  const three = (f: (r: Case & Cached) => Outcome) =>
    ["right", "ambiguous", "wrong"].map((x) => count(f, x)).join(" / ");
  lines.push(`| ${set} | ${rs.length} | ${three(bare)} | ${three(ev)} | ${three(inl)} |`);
  for (const r of rs) {
    const [o, why] = judged(inline(r));
    if (score(o, r.holds) !== "right")
      misses.push(`- ${set}, ${score(o, r.holds)}: ${r.at} "${r.step}" (${why.slice(0, 160)})`);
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
const col = (f: (r: Cached) => number) => results.map(f);
const added = col((r) => r.assessMs - r.plainMs + r.evidenceMs);
const step = pct(live, 50) * 1000;
const paired = results.filter((r) => r.inlineMs !== undefined);
const inlineAdded = paired.map((r) => r.inlineMs! - r.pairedPlainMs!);
lines.push(
  "",
  `Not right, evidence inside assess (${misses.length}):`,
  "",
  ...misses,
  "",
  "## Time (per check Step, n = " + results.length + ")",
  "",
  "| request | p50 | p90 |",
  "|---|---|---|",
  `| assess today | ${s(
    pct(
      col((r) => r.plainMs),
      50,
    ),
  )} | ${s(
    pct(
      col((r) => r.plainMs),
      90,
    ),
  )} |`,
  `| assess + verdict | ${s(
    pct(
      col((r) => r.assessMs),
      50,
    ),
  )} | ${s(
    pct(
      col((r) => r.assessMs),
      90,
    ),
  )} |`,
  `| evidence request | ${s(
    pct(
      col((r) => r.evidenceMs),
      50,
    ),
  )} | ${s(
    pct(
      col((r) => r.evidenceMs),
      90,
    ),
  )} |`,
  `| added in total | ${s(pct(added, 50))} | ${s(pct(added, 90))} |`,
  "",
  `Evidence inside the assess request, paired with assess today on the same case (n = ${paired.length}):`,
  "",
  "| | p50 | p90 |",
  "|---|---|---|",
  `| assess today | ${s(
    pct(
      paired.map((r) => r.pairedPlainMs!),
      50,
    ),
  )} | ${s(
    pct(
      paired.map((r) => r.pairedPlainMs!),
      90,
    ),
  )} |`,
  `| assess + verdict + evidence | ${s(
    pct(
      paired.map((r) => r.inlineMs!),
      50,
    ),
  )} | ${s(
    pct(
      paired.map((r) => r.inlineMs!),
      90,
    ),
  )} |`,
  `| added (paired difference) | ${s(pct(inlineAdded, 50))} | ${s(pct(inlineAdded, 90))} |`,
  `| tokens today -> with evidence | ${pct(
    paired.map((r) => r.pairedPlainTokens!),
    50,
  )} -> ${pct(
    paired.map((r) => r.inlineTokens!),
    50,
  )} | ${pct(
    paired.map((r) => r.pairedPlainTokens!),
    90,
  )} -> ${pct(
    paired.map((r) => r.inlineTokens!),
    90,
  )} |`,
  `| added / median live check Step | +${Math.round((100 * pct(inlineAdded, 50)) / step)}% | +${Math.round((100 * pct(inlineAdded, 90)) / step)}% |`,
  "",
  `- Median live check Step (${live.length} from runs/): ${s(step)}; added at p50: +${Math.round((100 * pct(added, 50)) / step)}%, at p90: +${Math.round((100 * pct(added, 90)) / step)}%`,
  `- Evidence request tokens: p50 ${pct(
    col((r) => r.evidenceTokens),
    50,
  )}, p90 ${pct(
    col((r) => r.evidenceTokens),
    90,
  )}`,
  "- The evidence request can run in parallel with assess (it does not read its answers): then only max(), not the sum, is added.",
  "- Replay: verdicts are never stored, so a judged check asks on every run, cassette or not.",
);
writeFileSync(join(OUT, "report.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
