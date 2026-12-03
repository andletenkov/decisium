// Benchmark for the Turn's `last` answer (issue #184): before acting, is acting on the chosen target the Step's last
// action? Asked in the Turn request itself (model-decider.ts turn()), so its cost is the Turn's growth.
// Cases: every Turn that acted in an Action step that ended DONE in a passed Scenario of a live run in runs/ (latest run
// per feature under --at). Label: the Step's last acted Turn is its last action, earlier ones are not (a run that
// over-acted labels its extra action last: the misses list shows them). A confident false `last` ends a Step early, so
// "confidently wrong" counts a Turn the runner would end on (last >= LAST_THRESHOLD, the action opened nothing) that is
// not the last. Also asked again: the Turns that ended the Step when recorded (does the bigger request still end them?).
// Usage: node --env-file=.env scripts/bench-last.ts [--at examples/] [--until <run id>] [--concurrency 4]
// Also runs on code without the question (no `last`): then it reports the Turn's cost only, the baseline to compare.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { opened } from "../src/change.ts";
import { confidence, DONE_THRESHOLD, GATE_TARGET_MARGIN, gate, LAST_THRESHOLD } from "../src/decision.ts";
import { JevDecider, jevUsage } from "../src/jev.ts";
import { parseSnapshot } from "../src/observation.ts";
import { readStep, stepKind } from "../src/step.ts";

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const AT = arg("at", "examples/");
const CONCURRENCY = Number(arg("concurrency", "4"));
// Runs up to this id (ids are ISO times, compared as strings; "9" sorts after all): runs made with `last` end Steps on
// it, so the labels come from runs made before it.
const UNTIL = arg("until", "9");
type Ev = any;

const latest = new Map<string, string>();
for (const r of readdirSync("runs").sort()) {
  if (r > UNTIL) continue;
  let t: string;
  try {
    t = readFileSync(`runs/${r}/trace.jsonl`, "utf8");
    statSync(`runs/${r}/log.txt`);
  } catch {
    continue;
  }
  for (const m of t.matchAll(/"at":"([^"]+?):\d+"/g)) if (m[1].startsWith(AT)) latest.set(m[1], r);
}
const runs = [...new Set(latest.values())];

interface Case {
  id: string; // `<feature>|<step>|<turn>`
  step: string;
  ui: string;
  recent: string[];
  last: boolean;
  /** An ending Turn (the Step's last, after it acted, that ended it): does the request still end it with `last` in it? */
  ending?: boolean;
  opened: boolean; // the action opened a popup or expanded something: the runner asks again whatever `last` says
}
const cases: Case[] = [];
for (const run of runs) {
  const ev: Ev[] = readFileSync(`runs/${run}/trace.jsonl`, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const log = readFileSync(`runs/${run}/log.txt`, "utf8").split("\n");
  const executed: string[] = [];
  for (let i = 0; i < log.length; i++) {
    const m = log[i].match(/^\s+Execute: (.*)$/);
    if (m) executed.push(log[i + 1]?.match(/^\s+Effect: /) ? `${m[1]} -> ${log[i + 1].trim().slice(8)}` : m[1]);
  }
  const passed = new Set(ev.filter((e) => e.type === "result" && e.passed).map((e) => e.scenario));
  const at = new Map<string, string>();
  const done = new Set<string>();
  for (const e of ev)
    if (e.type === "step" && e.kind !== "assertion") {
      at.set(`${e.scenario}|${e.step}`, e.at?.split(":")[0] ?? "");
      if (e.outcome === "DONE") done.add(`${e.scenario}|${e.step}`);
    }
  // Turns per Step, in order; a Turn acted if an execute event follows it before the next Turn.
  type T = { step: string; ui: string; acted: boolean; recent: string[]; after?: string };
  const steps = new Map<string, T[]>();
  const did = new Map<string, string[]>(); // per Step: what it executed so far, as the runner tells Jev
  let exec = 0;
  let ui = "";
  let cur: [string, T] | undefined;
  for (const e of ev) {
    if (e.type === "observe") {
      ui = e.ui;
      if (cur?.[1].acted && cur[1].after === undefined) cur[1].after = e.ui;
    }
    if (e.type === "execute") {
      const what = executed[exec++];
      if (cur && what !== undefined) {
        cur[1].acted = true;
        did.get(cur[0])!.push(what);
      }
    }
    if (e.type !== "turn" || !e.answer?.target?.probabilities) continue;
    const k = `${e.scenario}|${e.step}`;
    if (!steps.has(k)) {
      steps.set(k, []);
      did.set(k, []);
    }
    cur = [k, { step: e.step, ui, acted: false, recent: [...did.get(k)!] }];
    steps.get(k)!.push(cur[1]);
  }
  for (const [k, turns] of steps) {
    if (!done.has(k) || !passed.has(k.split("|")[0])) continue;
    const acted = turns.map((t, i) => [t, i] as const).filter(([t]) => t.acted);
    for (const [t, i] of acted) {
      const id = `${at.get(k)}|${t.step}|${i + 1}`;
      cases.push({
        id,
        step: t.step,
        ui: t.ui,
        recent: t.recent,
        last: i === acted.at(-1)![1],
        opened: t.after !== undefined && opened(parseSnapshot(t.ui), parseSnapshot(t.after)),
      });
    }
    const end = turns.at(-1)!;
    if (!end.acted && end.recent.length)
      cases.push({
        id: `${at.get(k)}|${end.step}|${turns.length}`,
        step: end.step,
        ui: end.ui,
        recent: end.recent,
        last: false,
        ending: true,
        opened: false,
      });
  }
}

const jev = new JevDecider();
const rows: { c: Case; last?: number; ends?: boolean; gated?: boolean; ms: number; inTok: number; outTok: number }[] =
  [];
let n = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (n < cases.length) {
      const c = cases[n++];
      const keys = readStep({ text: c.step, kind: "action" }).keys;
      const before = { ...jevUsage };
      const t0 = performance.now();
      try {
        const a = await jev.turn(c.step, parseSnapshot(c.ui), c.recent, stepKind({ text: c.step }) === "attempt", keys);
        rows.push({
          c,
          last: a.last,
          // As the runner ends a Turn before acting: done, or "nothing helps" past the target gate.
          ends:
            a.done >= DONE_THRESHOLD ||
            (a.target.choice === "none" && gate(a.target, confidence(a.target).target, GATE_TARGET_MARGIN)),
          gated: a.target.choice !== "none" && gate(a.target, confidence(a.target).target, GATE_TARGET_MARGIN),
          ms: performance.now() - t0,
          // Concurrent calls share jevUsage: approximate under concurrency > 1.
          inTok: jevUsage.inputTokens - before.inputTokens,
          outTok: jevUsage.outputTokens - before.outputTokens,
        });
      } catch (err) {
        console.error(`skip ${c.id}: ${(err as Error).message.split("\n")[0]}`);
      }
    }
  }),
);

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)];
const steps = new Set(rows.filter((r) => !r.c.ending).map((r) => r.c.id.replace(/\|\d+$/, ""))).size;
console.log(`runs ${runs.length}, Steps ${steps}, acted Turns ${rows.length - rows.filter((r) => r.c.ending).length}`);
console.log(
  `Turn request: p50 ${pct(
    rows.map((r) => r.ms),
    0.5,
  ).toFixed(0)} ms, p90 ${pct(
    rows.map((r) => r.ms),
    0.9,
  ).toFixed(0)} ms; tokens in p50 ${pct(
    rows.map((r) => r.inTok),
    0.5,
  )}, out p50 ${pct(
    rows.map((r) => r.outTok),
    0.5,
  )}`,
);
const endings = rows.filter((r) => r.c.ending);
console.log(
  `ending Turns (after acting, ended the Step when recorded) that still end it before acting again: ${endings.filter((r) => r.ends).length}/${endings.length}`,
);
const acting = rows.filter((r) => !r.c.ending);
console.log(`acted Turns whose target still passes the gate: ${acting.filter((r) => r.gated).length}/${acting.length}`);
const scored = rows.filter((r) => r.last !== undefined && !r.c.ending);
if (scored.length) {
  const yes = scored.filter((r) => r.c.last);
  const no = scored.filter((r) => !r.c.last);
  const ends = (r: (typeof rows)[number], bar = LAST_THRESHOLD) => r.last! >= bar && !r.c.opened;
  const right = scored.filter((r) => ends(r) === r.c.last).length;
  console.log(`last: right ${right}/${scored.length} (${Math.round((100 * right) / scored.length)}%)`);
  console.log(
    `  last Turns ended at once (Jev not asked again): ${yes.filter((r) => ends(r)).length}/${yes.length}; confidently wrong (Step ended early): ${no.filter((r) => ends(r)).length}/${no.length}`,
  );
  for (const bar of [0.7, 0.8, 0.9, 0.95])
    console.log(
      `  at ${bar}: last Turns ended ${yes.filter((r) => ends(r, bar)).length}/${yes.length}, early ${no.filter((r) => ends(r, bar)).length}/${no.length}`,
    );
  if (process.argv.includes("--all"))
    for (const r of [...scored].sort((a, b) => b.last! - a.last!))
      console.log(`  ${r.c.last ? "last" : "    "} ${r.last!.toFixed(2)}${r.c.opened ? " opened" : ""} ${r.c.id}`);
  for (const r of scored.filter((r) => ends(r) !== r.c.last).sort((a, b) => b.last! - a.last!))
    console.log(
      `  ${r.c.last ? "MISS " : "EARLY"} last=${r.last!.toFixed(2)} ${r.c.id}\n        recent: ${r.c.recent.map((s) => s.slice(0, 70)).join(" ; ") || "none"}`,
    );
}
