import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  approve,
  Cassette,
  describe,
  find,
  pin,
  RECORD_MODES,
  repairsOf,
  resolve,
  stableText,
  stepKey,
  UiChanged,
} from "../src/cassette.ts";
import { type Decider, fmt, gate, named, NotYet, type Pick } from "../src/decision.ts";
import { DEFAULTS } from "../src/options.ts";
import { parseSnapshot } from "../src/observation.ts";
import type { ParsedStep } from "../src/step.ts";

const tmp = () => `${mkdtempSync(`${tmpdir()}/cassette-unit-`)}/t.cassette.json`;
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const pick = (probabilities: Record<string, number>): Pick => ({
  choice: Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0],
  probabilities,
});
const sure = (choice: string) => pick({ [choice]: 1 });
const action = (text: string, kind: ParsedStep["kind"] = "action"): ParsedStep => ({ text, kind });

test("RECORD_MODES, stepKey numbers repeated labels, UiChanged carries its reason", () => {
  assert.deepEqual(RECORD_MODES, ["none", "new", "all"]);
  const labels = ["a", "b", "a", "a"];
  assert.deepEqual(
    labels.map((_, i) => stepKey("S", labels, i)),
    ["S: a", "S: b", "S: a (#2)", "S: a (#3)"],
  );
  const e = new UiChanged("gone");
  assert.equal(e.message, "UI_CHANGED: gone");
  assert.equal(e.reason, "gone");
  assert.ok(e instanceof Error);
});

test("describe: strings as is, Resolutions with name, container, near and position", () => {
  assert.equal(describe("scroll"), "scroll");
  assert.equal(describe({ role: "button", name: "", container: "" }), "button");
  assert.equal(
    describe({ role: "button", name: "Add", container: `list "Items"`, near: "Pen", nth: 1, of: 3 }),
    `button "Add" in list "Items" near "Pen" (#2 of 3 identical)`,
  );
});

test("resolve and find: unique by role, name and container; peers told apart by text, else by position", () => {
  const obs = parseSnapshot(
    [
      `- list "Cart" [ref=e1]:`,
      `  - listitem [ref=e2]:`,
      `    - text: Pen`,
      `    - button "Add" [ref=e3]`,
      `  - listitem [ref=e4]:`,
      `    - text: Ink`,
      `    - button "Add" [ref=e5]`,
      `- button "Twin" [ref=e6]`,
      `- button "Twin" [ref=e7]`,
      `- button "Solo" [ref=e8]`,
    ].join("\n"),
  );
  const all = obs.elements;
  const by = (ref: string) => all.find((e) => e.ref === ref)!;
  assert.deepEqual(resolve(by("e8"), all), { role: "button", name: "Solo", container: "" });
  const pen = resolve(by("e3"), all);
  assert.deepEqual(pen, { role: "button", name: "Add", container: `list "Cart"`, near: "Pen Add" });
  assert.deepEqual(resolve(by("e5"), all).near, "Ink Add");
  assert.deepEqual(resolve(by("e7"), all), { role: "button", name: "Twin", container: "", nth: 1, of: 2 });
  assert.equal(find(pen, all), by("e3"));
  assert.equal(find(resolve(by("e7"), all), all), by("e7"));
  assert.equal(find(resolve(by("e8"), all), all), by("e8"));
  assert.equal(
    find({ role: "button", name: "Twin", container: "" }, all),
    `button "Twin" matches 2 elements now, needs exactly 1`,
  );
  assert.equal(
    find({ role: "button", name: "Twin", container: "", nth: 0, of: 3 }, all),
    `button "Twin" (#1 of 3 identical) matches 2 elements now, needs 3`,
  );
  assert.equal(
    find({ role: "link", name: "x", container: "" }, all),
    `link "x" matches 0 elements now, needs exactly 1`,
  );
});

test("resolve: a long distinguishing text is kept as its start and a hash", () => {
  const long = (w: string) => `${w} ${"x".repeat(250)}`;
  const obs = parseSnapshot(
    `- listitem [ref=e1]:\n  - button "Go" [ref=e2]\n- listitem [ref=e3]:\n  - button "Go" [ref=e4]`,
  );
  // Both buttons share their own text "Go": what tells them apart is their listitem's long text.
  const [a, b] = obs.elements;
  a.parent = { ...a.parent!, text: long("a") };
  b.parent = { ...b.parent!, text: long("b") };
  const r = resolve(a, [a, b]);
  assert.match(r.near!, /^a x{78}… \[[0-9a-f]{8}\]$/);
  assert.notEqual(resolve(b, [a, b]).near, r.near);
  assert.equal(find(r, [a, b]), a);
});

/** A scripted live Decider that counts calls; each question answers what it is given. */
function scripted(answers: Partial<Record<keyof Decider, unknown>>) {
  const calls: string[] = [];
  const d = {} as Record<string, unknown>;
  for (const [q, a] of Object.entries(answers))
    d[q] = async () => {
      calls.push(q);
      return a;
    };
  return { live: d as unknown as Decider, calls };
}

const page = parseSnapshot(
  [
    `- textbox "Name" [active] [ref=e1]`,
    `- button "Save" [ref=e2]`,
    `- list "Items" [ref=e3]:`,
    `  - listitem "One" [ref=e4]`,
  ].join("\n"),
);

test("cassette: generated values are recorded as templates and replayed with new values", async () => {
  const path = tmp();
  const before = parseSnapshot('- button "Open Agent abc123 and abc123" [ref=e1]');
  const after = parseSnapshot('- button "Open Agent xyz789 and xyz789" [ref=e2]');
  const { live, calls } = scripted({ turn: { done: 0, target: sure("e1"), action: sure("click") } });
  const rec = new Cassette(path, "m", "new");
  const writer = rec.step("step", live, undefined, { "{{decisium.runId}}": "abc123" });
  await writer.turn("open", before, []);
  assert.equal(writer.done(true), "recorded");
  rec.save();
  assert.match(readFileSync(path, "utf8"), /Open Agent \{\{decisium\.runId\}\} and \{\{decisium\.runId\}\}/);
  const replay = new Cassette(path, "m", "none").step("step", live, undefined, { "{{decisium.runId}}": "xyz789" });
  assert.equal((await replay.turn("open", after, [])).target.choice, "e2");
  assert.equal(replay.done(true), "replayed");
  assert.deepEqual(calls, ["turn"]);
});

test("cassette: a Turn's `last` is recorded and replayed with no Jev call (issue #184)", async () => {
  const path = tmp();
  const { live, calls } = scripted({ turn: { done: 0, target: sure("e2"), action: sure("click"), last: 0.93 } });
  const rec = new Cassette(path, "m", "new");
  const writer = rec.step("S: I click Save", live);
  await writer.turn("I click Save", page, []);
  writer.done(true);
  rec.save();
  const replay = new Cassette(path, "m", "none").step("S: I click Save", live);
  assert.equal((await replay.turn("I click Save", page, [])).last, 0.93);
  assert.deepEqual(calls, ["turn"]);
});

test("cassette: a recorded Step stores every answer as Resolutions and replays them with no Jev call", async () => {
  const p = tmp();
  const turn = { done: 0.1, target: pick({ e1: 0.9, e2: 0.1 }), action: pick({ type: 0.7, click: 0.3 }) };
  const assessment = {
    kind: sure("value"),
    negated: sure("no"),
    state: sure("disabled"),
    subject: sure("e4"),
    area: sure("e3"),
    scoped: sure("yes"),
  };
  const { live, calls } = scripted({
    turn,
    value: sure("Ada"),
    drop: sure("e4"),
    dialog: sure("accept"),
    assess: assessment,
    recall: sure("Ada"),
  });
  const rec = new Cassette(p, "m", "new");
  const d = rec.step("S: x", live);
  assert.equal(await d.turn("x", page, []), turn);
  assert.deepEqual(await d.value("x", page, page.elements[0], ["Ada"]), sure("Ada"));
  assert.deepEqual(await d.drop("x", page, page.elements[0]), sure("e4"));
  assert.deepEqual(await d.dialog("x", page, ["accept", "dismiss"]), sure("accept"));
  assert.deepEqual(await d.assess("x", page, false), assessment);
  d.read?.(["subject", "area"]); // as the verdict reports it
  assert.deepEqual(await d.recall("x", { Ada: "earlier" }), sure("Ada"));
  assert.equal(d.done(true), "recorded");
  assert.equal(rec.recorded, 1);
  rec.save();
  const file = read(p);
  assert.equal(file.model, "m");
  assert.deepEqual(file.entries["S: x"], {
    confidence: DEFAULTS.confidence,
    turns: [
      {
        done: 0.1,
        target: [[{ role: "textbox", name: "Name", container: "" }, 0.9]],
        action: [["type", 0.7]], // "click" dropped: a textbox cannot be clicked as an action
        value: [["Ada", 1]],
        drop: [[{ role: "listitem", name: "One", container: `list "Items"` }, 1]],
      },
      { dialog: [["accept", 1]] },
    ],
    check: {
      kind: sure("value"),
      negated: sure("no"),
      state: sure("disabled"),
      subject: [[{ role: "listitem", name: "One", container: `list "Items"` }, 1]],
      area: [[{ role: "list", name: "Items", container: "" }, 1]],
      scoped: sure("yes"),
    },
    recall: [["Ada", 1]],
  });
  assert.deepEqual(calls, ["turn", "value", "drop", "dialog", "assess", "recall"]);

  const play = new Cassette(p, "m", "none");
  const r = play.step("S: x", live);
  const t = await r.turn("x", page, []);
  assert.equal(t.done, 0.1);
  assert.deepEqual(t.target.probabilities, { e1: 0.9 });
  assert.equal(t.target.choice, "e1");
  assert.deepEqual(t.target.recordedConfidence, DEFAULTS.confidence);
  assert.equal(t.target.confirmed, undefined);
  assert.equal(t.action?.choice, "type");
  assert.equal((await r.value("x", page, page.elements[0], ["Ada"])).choice, "Ada");
  assert.equal((await r.drop("x", page, page.elements[0])).choice, "e4");
  assert.equal((await r.dialog("x", page, ["accept", "dismiss"])).choice, "accept");
  const a = await r.assess("x", page, false);
  assert.equal(a.subject.choice, "e4");
  assert.equal(a.area.choice, "e3");
  assert.equal(a.scoped?.choice, "yes");
  // A check recorded before the question replays with the area answer alone (issue #92).
  const older = new Cassette(
    recorded({ check: { ...read(p).entries["S: x"].check, scoped: undefined } }),
    "m",
    "none",
  ).step("S: x", scripted({}).live);
  assert.equal((await older.assess("x", page, false)).scoped, undefined);
  assert.deepEqual(a.scoped?.recordedConfidence, DEFAULTS.confidence);
  assert.equal(a.kind.choice, "value");
  assert.deepEqual(a.kind.recordedConfidence, DEFAULTS.confidence);
  assert.equal((await r.recall("x", { Ada: "earlier" })).choice, "Ada");
  assert.equal(r.done(true), "replayed");
  assert.equal(play.replayed, 1);
  assert.equal(calls.length, 6);
  const before = readFileSync(p, "utf8");
  play.save();
  assert.equal(readFileSync(p, "utf8"), before);
  assert.match(before, /^\{\n {2}"model": "m",\n {2}"entries": \{\n {4}"S: x": \{.*\}\n {2}\}\n\}\n$/s);
});

test("cassette: replay-only fails a new Step with UiChanged and never writes", async () => {
  const p = tmp();
  const { live, calls } = scripted({ turn: { done: 1, target: sure("e2") } });
  const c = new Cassette(p, "m", "none");
  const d = c.step("S: new", live);
  await assert.rejects(d.turn("x", page, []), (e: unknown) => {
    assert.ok(e instanceof UiChanged);
    assert.match(e.reason, /^this step has no recorded resolution: it is new or was reworded/);
    return true;
  });
  assert.deepEqual(await d.intent!("x", false), {});
  assert.equal(d.done(true), undefined);
  c.save();
  assert.equal(calls.length, 0);
  assert.throws(() => readFileSync(p));
});

const recorded = (entry: unknown) => {
  const p = tmp();
  writeFileSync(p, JSON.stringify({ model: "m", entries: { "S: x": entry } }));
  return p;
};
const saveTarget = { role: "button", name: "Save", container: "" };

test("cassette: replay-only waits (NotYet) for a recorded element not on the page yet; other misses fail at once", async () => {
  const p = recorded({ turns: [{ done: 0, target: [[{ role: "button", name: "Gone", container: "" }, 1]] }] });
  const d = new Cassette(p, "m", "none").step("S: x", scripted({}).live);
  await assert.rejects(d.turn("x", page, []), (e: unknown) => {
    assert.ok(e instanceof NotYet);
    assert.ok(e.final instanceof UiChanged);
    assert.equal(
      e.final.reason,
      `the recorded resolution no longer holds: button "Gone" matches 0 elements now, needs exactly 1; re-record with --record new, or provide a model key so Jev resolves it again`,
    );
    return true;
  });
  const misses: [unknown, (d: ReturnType<Cassette["step"]>) => Promise<unknown>, string][] = [
    [{ turns: [] }, (d) => d.turn("x", page, []), "recorded 0 turns, this is turn 1"],
    [{}, (d) => d.turn("x", page, []), "recorded 0 turns, this is turn 1"],
    [
      { turns: [{ dialog: [["accept", 1]] }] },
      (d) => d.turn("x", page, []),
      "turn 1 answered a browser dialog when recorded",
    ],
    [
      { turns: [{ done: 0, target: [["e9", 1]] }] },
      (d) => d.turn("x", page, []),
      `recorded answer "e9" is not offered now`,
    ],
    [
      { turns: [{ done: 0, target: [[saveTarget, 1]], action: [["type", 1]] }] },
      (d) => d.turn("x", page, []),
      `recorded action "type" is not offered now`,
    ],
    [{ turns: [] }, (d) => d.dialog("x", page, ["accept"]), "turn 1 did not answer a browser dialog when recorded"],
    [
      { turns: [{ dialog: [["dismiss", 1]] }] },
      (d) => d.dialog("x", page, ["accept"]),
      `recorded dialog answer "dismiss" is not offered now`,
    ],
    [{}, (d) => d.assess("x", page, false), "no recorded check"],
    [{}, (d) => d.recall("x", {}), "no recorded recall"],
    [
      { recall: [["Bob", 1]] },
      (d) => d.recall("x", { Ada: "s" }),
      `recorded earlier value "Bob" is not in this scenario now`,
    ],
  ];
  for (const [entry, ask, why] of misses) {
    const d = new Cassette(recorded(entry), "m", "none").step("S: x", scripted({}).live);
    await assert.rejects(ask(d), (e: unknown) => {
      assert.ok(e instanceof UiChanged, why);
      assert.ok(e.reason.includes(why), e.reason);
      return true;
    });
  }
});

test("cassette: value and drop misses are reported against the recorded turn", async () => {
  const turn0 = { done: 0, target: [[saveTarget, 1]] };
  for (const [entry, ask, why] of [
    [{ turns: [turn0] }, (d) => d.value("x", page, page.elements[0], ["Ada"]), "no recorded value"],
    [
      { turns: [{ ...turn0, value: [["Bob", 1]] }] },
      (d) => d.value("x", page, page.elements[0], ["Ada"]),
      `recorded value "Bob" is not offered now`,
    ],
    [{ turns: [turn0] }, (d) => d.drop("x", page, page.elements[0]), "no recorded drop target"],
  ] as [unknown, (d: ReturnType<Cassette["step"]>) => Promise<unknown>, string][]) {
    const d = new Cassette(recorded(entry), "m", "none").step("S: x", scripted({}).live);
    await d.turn("x", page, []);
    await assert.rejects(ask(d), (e: unknown) => e instanceof UiChanged && e.reason.includes(`holds: ${why};`));
  }
  // "none" is always offered, as a value and as a recall
  const ok = new Cassette(
    recorded({ turns: [{ ...turn0, value: [["none", 1]] }], recall: [["none", 1]] }),
    "m",
    "none",
  ).step("S: x", scripted({}).live);
  await ok.turn("x", page, []);
  assert.equal((await ok.value("x", page, page.elements[0], [])).choice, "none");
  assert.equal((await ok.recall("x", {})).choice, "none");
});

test("cassette: 'none' and the page are offered targets; a pinned turn replays confirmed; an action the target can do is kept", async () => {
  const p = recorded({
    confidence: { target: 0.4, answer: 0.7 },
    turns: [
      {
        done: 0,
        target: [
          ["page", 0.6],
          ["none", 0.4],
        ],
        action: [["scroll down", 1]],
      },
      { done: 0, target: [[{ role: "textbox", name: "Name", container: "" }, 1]], action: [["enter", 1]] },
    ],
    pinned: [{ turn: 2, candidate: 1, resolution: saveTarget, original: [] }],
  });
  const d = new Cassette(p, "m", "none").step("S: x", scripted({}).live);
  const t1 = await d.turn("x", page, []);
  assert.deepEqual(t1.target.probabilities, { page: 0.6, none: 0.4 });
  assert.equal(t1.target.confirmed, undefined);
  assert.deepEqual(t1.target.recordedConfidence, { target: 0.4, answer: 0.7 });
  const t2 = await d.turn("x", page, []);
  assert.equal(t2.target.confirmed, true);
  assert.equal(t2.action?.choice, "enter");
});

test("cassette: in new mode a broken replay heals live once and proposes a repair; approve applies it (issue #135)", async () => {
  const p = recorded({ turns: [{ done: 0, target: [[{ role: "button", name: "Gone", container: "" }, 1]] }] });
  const log: string[] = [];
  const answer = { done: 0, target: sure("e2"), action: pick({ click: 0.6, type: 0.4 }) };
  const { live, calls } = scripted({ turn: answer, recall: sure("Ada") });
  const c = new Cassette(p, "m", "new");
  const d = c.step("S: x", live, (l) => log.push(l));
  assert.equal(await d.turn("x", page, []), answer);
  await d.recall("x", { Ada: "s" });
  assert.deepEqual(calls, ["turn", "recall"]);
  assert.deepEqual(log, [`  (cassette: healing, button "Gone" matches 0 elements now, needs exactly 1)`]);
  assert.equal(d.done(true), "healed");
  assert.match(log.at(-1)!, /repair proposed/);
  const was = read(p).entries["S: x"];
  assert.equal(c.save(true), 1);
  assert.equal(c.repairs, 1);
  // The recording stays as it was until the repair is approved.
  assert.deepEqual(read(p).entries["S: x"], was);
  const repair = read(repairsOf(p)).entries["S: x"];
  assert.deepEqual(repair.was, was);
  assert.match(repair.reason, /button "Gone" matches 0 elements/);
  // The action proposed is restricted to what the button can do.
  assert.deepEqual(repair.proposed.turns[0].action, [["click", 0.6]]);
  assert.deepEqual(approve(p), { applied: ["S: x"], stale: [] });
  assert.deepEqual(read(p).entries["S: x"].turns[0].target, [[saveTarget, 1]]);
  assert.equal(existsSync(repairsOf(p)), false);
});

test("cassette: a scenario that failed exports no repair (issue #135)", async () => {
  const p = recorded({ turns: [{ done: 0, target: [[{ role: "button", name: "Gone", container: "" }, 1]] }] });
  const c = new Cassette(p, "m", "new");
  const d = c.step("S: x", scripted({ turn: { done: 0, target: sure("e2"), action: sure("click") } }).live);
  await d.turn("x", page, []);
  d.done(true);
  c.save(false);
  assert.equal(existsSync(repairsOf(p)), false);
});

test("cassette: an uncertain target stores the top three, a confident one only what covers the gate", async () => {
  const p = tmp();
  const c = new Cassette(p, "m", "new");
  const wide = pick({ e1: 0.45, e2: 0.4, page: 0.1, none: 0.05 });
  const d = c.step("S: x", scripted({ turn: { done: 0, target: wide } }).live);
  await d.turn("x", page, []);
  d.done(true);
  const e = c.step("S: y", scripted({ turn: { done: 0, target: pick({ e2: 0.85, e1: 0.15 }) } }).live);
  await e.turn("x", page, []);
  e.done(true);
  c.save();
  assert.deepEqual(
    read(p).entries["S: x"].turns[0].target.map(([t]: [{ name: string } | string]) =>
      typeof t === "string" ? t : t.name,
    ),
    ["Name", "Save", "page"], // non-element answers are kept as is
  );
  assert.deepEqual(read(p).entries["S: y"].turns[0].target, [[saveTarget, 0.85]]);
});

test("cassette: a Step that errored, a judged check, or a replay-only Step asking nothing are not written", async () => {
  const p = tmp();
  const c = new Cassette(p, "m", "new");
  const { live, calls } = scripted({ recall: sure("Ada"), assess: { kind: sure("fuzzy"), judged: 0.9 } });
  const err = c.step("S: err", live);
  await err.recall("x", { Ada: "s" });
  assert.equal(err.done(false), undefined);
  const judged = c.step("S: judged", live);
  await judged.assess("x", page, true);
  assert.equal(judged.done(true), undefined);
  c.save();
  assert.throws(() => readFileSync(p));
  assert.deepEqual(calls, ["recall", "assess"]);
  // judged replays live even with a recorded check
  const q = recorded({ check: { kind: sure("value"), state: sure("x"), subject: [["none", 1]], area: [["page", 1]] } });
  const s = scripted({ assess: { kind: sure("fuzzy"), judged: 0.2 } });
  const jd = new Cassette(q, "m", "new").step("S: x", s.live);
  assert.equal((await jd.assess("x", page, true)).judged, 0.2);
  assert.equal(jd.done(true), undefined);
});

test("cassette: all mode re-records a scenario only when it passes; a failed one keeps its recordings", async () => {
  const p = recorded({ recall: [["Old", 1]] });
  const { live, calls } = scripted({ recall: sure("New"), intent: { attempt: true } });
  const c = new Cassette(p, "m2", "all", "run1");
  const d = c.step("S: x", live);
  assert.equal((await d.recall("x", { New: "s" })).choice, "New");
  assert.deepEqual(await d.intent!("x", false), { attempt: true });
  assert.equal(d.done(true), "recorded");
  assert.deepEqual(calls, ["recall", "intent"]);
  // another worker of this run saved meanwhile: its scenario stays
  writeFileSync(
    p,
    JSON.stringify({ model: "m", entries: { "S: x": { recall: [["Old", 1]] }, "T: y": { recall: [["O", 1]] } } }),
  );
  c.save(true);
  const file = read(p);
  assert.equal(file.model, "m2");
  assert.deepEqual(Object.keys(file.entries).sort(), ["S: x", "T: y"]);
  assert.equal(file.entries["S: x"].intent.attempt, true);
  assert.equal(c.replaced, 1);
  // failed: the old recording stays, whether the scenario or the app is at fault
  const q = recorded({ recall: [["Old", 1]] });
  const f = new Cassette(q, "m", "all");
  const e = f.step("S: x", scripted({ recall: sure("New") }).live);
  await e.recall("x", { New: "s" });
  e.done(true);
  f.save(false);
  assert.deepEqual(read(q).entries["S: x"].recall, [["Old", 1]]);
  // replay-only never rewrites
  const n = recorded({ recall: [["Old", 1]] });
  const before = readFileSync(n, "utf8");
  new Cassette(n, "m", "none", "run4", false).save(true);
  assert.equal(readFileSync(n, "utf8"), before);
});

test("cassette: a later save does not restore keys already written by this worker", async () => {
  const p = tmp();
  const a = new Cassette(p, "m", "all");
  const b = new Cassette(p, "m", "all");
  const save = async (c: Cassette, key: string, value: string) => {
    const step = c.step(key, scripted({ recall: sure(value) }).live);
    await step.recall(key, { [value]: "source" });
    step.done(true);
    c.save(true);
  };
  await save(a, "S: x", "First");
  await save(b, "S: x", "Second");
  await save(a, "T: y", "Other");
  assert.deepEqual(read(p).entries["S: x"].recall, [["Second", 1]]);
});

test("cassette: --approve writes a passed scenario's repairs at once; a failed one keeps the old recording", async () => {
  const gone = { turns: [{ done: 0, target: [[{ role: "button", name: "Gone", container: "" }, 1]] }] };
  const heal = async (passed: boolean) => {
    const p = recorded(gone);
    const c = new Cassette(p, "m", "new", undefined, true, { approve: true });
    const d = c.step("S: x", scripted({ turn: { done: 0, target: sure("e2"), action: sure("click") } }).live);
    await d.turn("x", page, []);
    assert.equal(d.done(true), "healed");
    assert.equal(c.save(passed), 0);
    assert.equal(existsSync(repairsOf(p)), false);
    return read(p).entries["S: x"].turns[0].target;
  };
  assert.deepEqual(await heal(true), [[saveTarget, 1]]);
  assert.deepEqual(await heal(false), gone.turns[0].target);
});

test("cassette: in new mode an intent replays only from an unbroken recorded Step; a broken one asks live", async () => {
  const p = recorded({ intent: { exact: true } });
  const { live, calls } = scripted({ intent: { attempt: true }, turn: { done: 1, target: sure("none") } });
  const d = new Cassette(p, "m", "new").step("S: x", live);
  assert.deepEqual(await d.intent!("x", false), { exact: true });
  await d.turn("x", page, []);
  assert.deepEqual(await d.intent!("x", false), { attempt: true });
  const none = new Cassette(tmp(), "m", "new").step("S: y", { ...live, intent: undefined } as Decider);
  assert.deepEqual(await none.intent!("x", false), {});
  assert.deepEqual(calls, ["turn", "intent"]);
});

test("cassette: an unreadable file says which one and how to recover", () => {
  const p = tmp();
  writeFileSync(p, "{oops");
  assert.throws(
    () => new Cassette(p, "m", "new"),
    /^Error: Cannot read cassette .*t\.cassette\.json: .+\. Delete it to record again\.$/,
  );
});

test("cassette: a recorded answer keeps the confidence it was recorded with across a heal", async () => {
  const p = tmp();
  const c = new Cassette(p, "m", "new");
  const conf = { target: 0.3, answer: 0.6 };
  const d = c.step("S: x", scripted({ recall: { ...sure("A"), recordedConfidence: conf } }).live);
  await d.recall("x", { A: "s" });
  d.done(true);
  c.save();
  assert.deepEqual(read(p).entries["S: x"].recall, [["A", 1, conf]]);
  const r = await new Cassette(p, "m", "none").step("S: x", scripted({}).live).recall("x", { A: "s" });
  assert.deepEqual(r.recordedConfidence, conf);
});

const ambiguous = (role = "textbox", extra: Record<string, unknown> = {}) =>
  recorded({
    turns: [
      {
        done: 0,
        target: [
          [{ role: "button", name: "Wrong", container: "" }, 0.47],
          [{ role, name: "Right", container: "" }, 0.4],
          ["none", 0.13],
        ],
        action: [["click", 1]],
        ...extra,
      },
    ],
  });

test("resolutions: lists an ambiguous single action's element candidates; none for other Steps", () => {
  const c = new Cassette(ambiguous(), "m", "none");
  assert.deepEqual(c.resolutions("S: x", action(`I type "Ada" into a field`)), [
    `1. button "Wrong" (47%)`,
    `2. textbox "Right" (40%)`,
  ]);
  assert.deepEqual(c.resolutions("S: x", action("I click a button and submit")), []);
  assert.deepEqual(c.resolutions("S: x", action("I click the button", "assertion")), []);
  assert.deepEqual(c.resolutions("S: missing", action("I click the button")), []);
  const sureFile = recorded({
    turns: [
      {
        done: 0,
        target: [
          [saveTarget, 0.9],
          ["none", 0.1],
        ],
      },
    ],
  });
  assert.deepEqual(new Cassette(sureFile, "m", "none").resolutions("S: x", action("I click Save")), []);
  const doneFile = recorded({
    turns: [
      {
        done: 0.9,
        target: [
          [saveTarget, 0.47],
          ["none", 0.4],
        ],
      },
    ],
  });
  assert.deepEqual(new Cassette(doneFile, "m", "none").resolutions("S: x", action("I click Save")), []);
  const dialogFile = recorded({ turns: [{ dialog: [["accept", 0.5]] }] });
  assert.deepEqual(new Cassette(dialogFile, "m", "none").resolutions("S: x", action("I click Save")), []);
});

test("singleAction grammar: which Step wordings are one explicit action", () => {
  const c = new Cassette(ambiguous(), "m", "none");
  const ok = (text: string) => c.resolutions("S: x", action(text)).length > 0;
  for (const text of [
    "I click the button",
    "click on a link",
    `I click "Save"`,
    `I click the "Save" button in the "Form" dialog`,
    `I click "Save" in "Form"`,
    "I double-click an item",
    "I right-click the option",
    `I hover over "Menu"`,
    `I type "x" into the field`,
    `I type “x” in a searchbox`,
    `I fill the field with "x"`,
    `I fill "Name"`,
    `I select "x" from the combobox`,
    `I select "x" in "Country"`,
    `I upload "f.txt" to the control`,
    `I CLICK THE BUTTON`,
    `I fill the field in "Billing"`,
  ])
    assert.ok(ok(text), text);
  for (const text of [
    "I click the button and wait",
    "I press the button",
    `I type "x"`,
    `I select "x"`,
    `I upload "f"`,
    "I hover the menu",
    "I click",
    "I clicked the button",
    `I click "a" in "b" panel`,
  ])
    assert.ok(!ok(text), text);
});

test("pin: confirms one candidate in the cassette, with the action and a quoted value", () => {
  const p = ambiguous();
  const r = pin(p, "S: x", 2, action(`I type "Ada" into a field`));
  assert.deepEqual(r, { role: "textbox", name: "Right", container: "" });
  const t = read(p).entries["S: x"];
  assert.deepEqual(t.turns[0].target, [[r, 1]]);
  assert.deepEqual(t.turns[0].action, [["type", 1]]);
  assert.deepEqual(t.turns[0].value, [["Ada", 1]]);
  assert.deepEqual(t.pinned, [
    {
      turn: 1,
      candidate: 2,
      resolution: r,
      original: [
        [{ role: "button", name: "Wrong", container: "" }, 0.47],
        [r, 0.4],
        ["none", 0.13],
      ],
    },
  ]);
  const f = ambiguous();
  pin(f, "S: x", 2, action(`I fill a field with “Bo”`));
  assert.deepEqual(read(f).entries["S: x"].turns[0].value, [["Bo", 1]]);
  const v = ambiguous("textbox", { value: [["Kept", 1]] });
  pin(v, "S: x", 2, action(`I fill a field`.replace("fill a field", `fill the field with "New"`)));
  assert.deepEqual(read(v).entries["S: x"].turns[0].value, [["Kept", 1]]);
  const b = ambiguous();
  assert.deepEqual(pin(b, "S: x", 1, action("I double-click a button")), {
    role: "button",
    name: "Wrong",
    container: "",
  });
  assert.deepEqual(read(b).entries["S: x"].turns[0].action, [["double click", 1]]);
  assert.equal(read(b).entries["S: x"].turns[0].value, undefined);
  for (const [verb, want] of [
    ["right-click", "right click"],
    ["hover over", "hover"],
  ]) {
    const h = ambiguous();
    pin(h, "S: x", 1, action(`I ${verb} a button`));
    assert.deepEqual(read(h).entries["S: x"].turns[0].action, [[want, 1]]);
  }
  assert.match(readFileSync(b, "utf8"), /^\{\n {2}"model": "m",\n {2}"entries": \{\n {4}"S: x": /);
});

test("pin: refuses a missing candidate, an unknown wording, a target that cannot act, a value with no quote", () => {
  const cases: [string, number, ParsedStep, RegExp, string?][] = [
    ["S: x", 0, action("I click a button"), /^Error: Choose an available Resolution \(1-3\)/],
    ["S: x", 3, action("I click a button"), /^Error: Choose an available Resolution/],
    ["S: x", 1.5, action("I click a button"), /^Error: Choose an available Resolution/],
    ["S: nope", 1, action("I click a button"), /^Error: Choose an available Resolution/],
    ["S: x", 1, action("I click a button and go"), /^Error: Pin requires an explicit single action/],
    [
      "S: x",
      1,
      action(`I type "a" into a field`),
      /^Error: The chosen Resolution cannot perform type\. Cassette unchanged\.$/,
    ],
    ["S: x", 2, action(`I upload "a" to a field`), /^Error: The chosen Resolution cannot perform upload/],
    [
      "S: x",
      2,
      action("I fill a field with Ada".replace("with Ada", "")),
      /^Error: This target needs an unrecorded value/,
    ],
  ];
  for (const [key, n, step, err] of cases) {
    const p = ambiguous();
    const before = readFileSync(p, "utf8");
    assert.throws(() => pin(p, key, n, step), err, step.text);
    assert.equal(readFileSync(p, "utf8"), before);
  }
  const s = ambiguous("combobox");
  assert.throws(() => pin(s, "S: x", 2, action(`I type "a" into the combobox`)), /cannot perform type/);
});

const goneTarget = { role: "button", name: "Dry run ● Running", container: "" };

test("cassette: a recorded candidate that is gone only counts through its probability; the top is still required", async () => {
  // A transient label ("Running") that was a second candidate when recorded: replay-only must not need it.
  const p = recorded({
    turns: [
      {
        done: 0.72,
        target: [
          ["none", 0.59],
          [goneTarget, 0.33],
        ],
        action: [["wait", 0.68]],
      },
    ],
  });
  const a = await new Cassette(p, "m", "none").step("S: x", scripted({}).live).turn("x", page, []);
  assert.equal(a.target.choice, "none");
  assert.deepEqual(Object.values(a.target.probabilities).sort(), [0.33, 0.59]);
  // Not leniency: the gone candidate's mass still narrows the margin exactly as when it was recorded.
  assert.equal(gate(a.target, 0.5, 0.25), true);
  assert.equal(gate(a.target, 0.5, 0.27), false);
  assert.match(fmt(a.target), /button "Dry run ● Running" \(not on the page now\)=0.33/);
  assert.match(named(a.target, page), /button "Dry run ● Running" \(not on the page now\) 33%/);
  assert.ok(!(fmt(a.target) + named(a.target, page)).includes("\u0000"));

  // A close second that is gone leaves the recorded ambiguity as it was: still under the target gate (margin 0.1).
  const close = recorded({
    turns: [
      {
        done: 0,
        target: [
          [saveTarget, 0.5],
          [goneTarget, 0.45],
        ],
      },
    ],
  });
  const b = await new Cassette(close, "m", "none").step("S: x", scripted({}).live).turn("x", page, []);
  assert.equal(b.target.choice, "e2");
  assert.equal(gate(b.target, 0.5, 0.1), false);

  // The top is acted on, so it must exist: it is waited for, then UI_CHANGED.
  const top = recorded({
    turns: [
      {
        done: 0,
        target: [
          [goneTarget, 0.9],
          [saveTarget, 0.05],
        ],
      },
    ],
  });
  await assert.rejects(new Cassette(top, "m", "none").step("S: x", scripted({}).live).turn("x", page, []), NotYet);

  // A Step recorded as done acts on no target at all.
  const done = recorded({
    turns: [
      {
        done: 0.97,
        target: [
          [goneTarget, 0.6],
          ["none", 0.3],
        ],
      },
    ],
  });
  const c = await new Cassette(done, "m", "none").step("S: x", scripted({}).live).turn("x", page, []);
  assert.equal(c.done, 0.97);
});

test("cassette: a check still needs every plausible subject; a heal writes a gone candidate back as its Resolution", async () => {
  const check = recorded({
    check: {
      kind: [["presence", 1]],
      negated: sure("no"),
      state: [["none", 1]],
      subject: [
        [saveTarget, 0.5],
        [goneTarget, 0.45],
      ],
      area: [["page", 1]],
    },
  });
  await assert.rejects(
    new Cassette(check, "m", "none").step("S: x", scripted({}).live).assess("x", page, false),
    NotYet,
  );

  const p = recorded({
    turns: [
      {
        done: 0,
        target: [
          [saveTarget, 0.5],
          [goneTarget, 0.45],
        ],
      },
    ],
  });
  const { live } = scripted({ turn: { done: 0.9, target: sure("none") } });
  const c = new Cassette(p, "m", "new");
  const d = c.step("S: x", live);
  await d.turn("x", page, []); // replayed, with the gone candidate
  await d.turn("x", page, []); // turn 2 was never recorded: live, the Step heals
  d.done(true);
  c.save();
  const written = read(p).entries["S: x"].turns[0].target;
  assert.deepEqual(
    written.map(([t]: [unknown]) => t),
    [saveTarget, goneTarget],
  );
});

test("stableText: run-dependent values are masked, content that identifies an item is not", () => {
  const masked: [string, string][] = [
    ["Run 19:40:08.445 1.4s", "Run ‹time› ‹duration›"],
    ["Updated 3 min ago", "Updated ‹time›"],
    ["just now", "‹time›"],
    ["2026-11-09T19:40:08Z done", "‹date› done"],
    ["Ran 28/10/2026", "Ran ‹date›"],
    ["Nov 9, 2026 5:30 PM", "‹date› ‹time›"],
    ["Cost $0.0042 for 1,200 tokens", "Cost ‹amount› for ‹amount›"],
    ["Progress 45%", "Progress ‹percent›"],
    ["took 250ms", "took ‹duration›"],
    ["waited 3 minutes", "waited ‹duration›"],
    ["March 3, 2026", "‹date›"],
    ["3 Sept 2026", "‹date›"],
    ["id 3f2b8c1a-1234-4abc-9def-0123456789ab", "id ‹id›"],
  ];
  for (const [raw, want] of masked) assert.equal(stableText(raw), want, raw);
  const kept = ["Order 1042", "Item 3 of 5", "Agent test-agent: Done", "Room 12", "Step 2", "v1.4"];
  // Stable names and test data that only look like run values.
  kept.push("Marketing 10", "Juniper 12", "Invoice 2024001", "Release 1.2.10", "Size 10 m", "Decimal 3");
  for (const text of kept) assert.equal(stableText(text), text);
});

test("resolve and find: look-alikes that differ only in a time or duration are told apart by position", () => {
  const rows = (a: string, b: string) =>
    parseSnapshot(
      [
        `- listitem [ref=e1]:`,
        `  - text: ${a}`,
        `  - button "Agent test-agent: Done" [ref=e2]`,
        `- listitem [ref=e3]:`,
        `  - text: ${b}`,
        `  - button "Agent test-agent: Done" [ref=e4]`,
      ].join("\n"),
    ).elements;
  const before = rows("test-agent 19:40:08.445 1.4s", "test-agent 19:40:09.100 2.9s");
  const r = resolve(before[1], before);
  assert.equal(r.near, undefined);
  assert.deepEqual([r.nth, r.of], [1, 2]);
  // The next run: other times and durations, same page.
  const after = rows("test-agent 20:11:42.001 0.8s", "test-agent 20:11:44.870 3.3s");
  assert.equal(find(r, after), after[1]);
});

test("resolve and find: a stable text keeps telling look-alikes apart across runs, and a raw near of an older cassette still matches", () => {
  const rows = (a: string, b: string) =>
    parseSnapshot(
      [
        `- listitem [ref=e1]:`,
        `  - text: Run alpha ${a}`,
        `  - button "Open" [ref=e2]`,
        `- listitem [ref=e3]:`,
        `  - text: Run beta ${b}`,
        `  - button "Open" [ref=e4]`,
      ].join("\n"),
    ).elements;
  const before = rows("19:40:08 1.4s", "19:40:09 2.9s");
  const r = resolve(before[0], before);
  assert.match(r.near!, /^Run alpha ‹time› ‹duration› Open$/);
  const after = rows("20:11:42 0.8s", "20:11:44 3.3s");
  assert.equal(find(r, after), after[0]);
  // Written before values were masked: the raw text of that run. Masking it on read keeps it working in the run it
  // was recorded in and in every later one, instead of breaking as soon as the clock moves on.
  const old = { role: "button", name: "Open", container: "", near: "Run alpha 19:40:08 1.4s Open" };
  assert.equal(find(old, before), before[0]);
  assert.equal(find(old, after), after[0]);
});

test("find: an older raw near still tells apart rows that differ only by a time", () => {
  const els = parseSnapshot(
    [
      `- listitem [ref=e1]:`,
      `  - text: Run alpha 19:40`,
      `  - button "Open" [ref=e2]`,
      `- listitem [ref=e3]:`,
      `  - text: Run alpha 19:41`,
      `  - button "Open" [ref=e4]`,
    ].join("\n"),
  ).elements;
  const open = els.filter((e) => e.name === "Open");
  const old = { role: "button", name: "Open", container: "", near: "Run alpha 19:41 Open" };
  assert.equal(find(old, els), open[1]);
});

test("find: a hashed long near that matches nothing says to re-record", () => {
  const els = parseSnapshot(`- listitem [ref=e1]:\n  - text: Short\n  - button "Open" [ref=e2]`).elements;
  const old = { role: "button", name: "Open", container: "", near: `${"x".repeat(80)}… [0123abcd]` };
  assert.match(find(old, els) as string, /matches 0 elements now.*--record new/);
  const plain = { role: "button", name: "Open", container: "", near: "Gone" };
  assert.doesNotMatch(find(plain, els) as string, /--record new/);
});

const campaigns = (a: string, b: string) =>
  parseSnapshot(
    [
      `- listitem [ref=e1]:`,
      `  - text: ${a}`,
      `  - button "Open" [ref=e2]`,
      `- listitem [ref=e3]:`,
      `  - text: ${b}`,
      `  - button "Open" [ref=e4]`,
    ].join("\n"),
  ).elements;

test("resolve and find: a value the Step quotes anchors the element to its own row, across other changes to the row", () => {
  const before = campaigns("Spring Sale Draft", "Autumn Sale Scheduled");
  const r = resolve(before[0], before, ["Spring Sale"]);
  assert.deepEqual(r, {
    role: "button",
    name: "Open",
    container: "",
    object: { role: "listitem", anchor: "Spring Sale" },
    anchor: "Spring Sale",
  });
  assert.equal(describe(r), `button "Open" for "Spring Sale"`);
  // The row's status changed and the rows swapped: the anchor still finds the Spring Sale button.
  const after = campaigns("Autumn Sale Scheduled", "Spring Sale Scheduled");
  assert.equal(find(r, after), after[1]);
  // Without the hint the closest unique text is the whole row, which the status change breaks.
  assert.match(find(resolve(before[0], before), after) as string, /matches 0 elements now/);
});

test("find: an anchor matches whole words, so a near-twin row (Item 1, Item 10) does not break it (issue #124)", () => {
  const rows = (...names: string[]) =>
    parseSnapshot(
      names.map((n, i) => `- listitem [ref=r${i}]:\n  - text: ${n}\n  - button "Delete" [ref=b${i}]`).join("\n"),
    ).elements;
  const before = rows("Item 1", "Item 2");
  const r = resolve(before[0], before, ["Item 1"]);
  assert.equal(r.anchor, "Item 1");
  const after = rows("Item 1", "Item 2", "Item 10");
  assert.equal(find(r, after), after[0]);
  // Scripts without spaces have no word edges: a part of a word still anchors.
  const cjk = rows("東京都", "大阪府");
  assert.equal(resolve(cjk[0], cjk, ["東京"]).anchor, "東京");
});

test("resolve: a quoted value that is not the element's own is no anchor", () => {
  const els = campaigns("Spring Sale Draft", "Autumn Sale Draft");
  // On both rows, or on neither: falls back to the text that differs.
  assert.equal(resolve(els[0], els, ["Draft"]).anchor, undefined);
  assert.equal(resolve(els[0], els, ["Winter Sale"]).anchor, undefined);
  assert.equal(resolve(els[0], els, ["Draft"]).near, "Spring Sale Draft Open");
  // Shared by an ancestor of both rows (a list heading), not by one row.
  const shared = parseSnapshot(
    [
      `- list "Spring Sale campaigns" [ref=e0]:`,
      `  - listitem [ref=e1]:`,
      `    - text: one`,
      `    - button "Open" [ref=e2]`,
      `  - listitem [ref=e3]:`,
      `    - text: two`,
      `    - button "Open" [ref=e4]`,
    ].join("\n"),
  ).elements;
  const open = shared.filter((e) => e.name === "Open");
  assert.equal(resolve(open[0], shared, ["Spring Sale"]).anchor, undefined);
  // An anchor that now matches both rows (or none) fails as UI_CHANGED instead of picking one.
  const r = { role: "button", name: "Open", container: "", anchor: "Spring Sale" };
  assert.match(find(r, campaigns("Spring Sale", "Spring Sale")) as string, /matches 0 elements now/);
});

test("cassette: an action target is anchored by the Step's quoted value, a check's subject never; a position-only target is reported", async () => {
  const els = campaigns("Spring Sale Draft", "Autumn Sale Draft");
  const obs = { ...page, elements: els, readable: els };
  const p = tmp();
  const c = new Cassette(p, "m", "new");
  const d = c.step("S: x", scripted({ turn: { done: 0, target: sure("e2"), action: sure("click") } }).live);
  await d.turn(`I open the "Spring Sale" campaign`, obs, []);
  d.acted?.("e2");
  assert.deepEqual(d.positional(), []); // anchored, not positional
  d.done(true);
  const check = c.step(
    "S: y",
    scripted({
      assess: {
        kind: sure("value"),
        negated: sure("no"),
        subject: sure("e2"),
        area: sure("page"),
        state: sure("disabled"),
      },
    }).live,
  );
  await check.assess(`the "Spring Sale" status should be "Draft"`, obs, false);
  check.read?.(["subject"]);
  check.done(true);
  const twins = campaigns("same", "same");
  const t = c.step("S: z", scripted({ turn: { done: 0, target: sure("e4"), action: sure("click") } }).live);
  await t.turn("I open the second one", { ...page, elements: twins }, []);
  // Only what the runner acted on: a Step can end (DONE after a new page, AMBIGUOUS) on a twin it never clicked.
  assert.deepEqual(t.positional(), []);
  t.acted?.("e4");
  assert.deepEqual(t.positional(), [`button "Open" (#2 of 2 identical)`]);
  t.done(true);
  c.save();
  const entries = read(p).entries;
  assert.equal(entries["S: x"].turns[0].target[0][0].anchor, "Spring Sale");
  // The expected value of a check must not decide which element it reads: a wrong status has to fail the check.
  assert.equal(entries["S: y"].check.subject[0][0].anchor, undefined);
});

test("cassette: the failed-request question goes live and is never stored; replay-only offers none", async () => {
  const p = tmp();
  const { live, calls } = scripted({ failure: sure("r0") });
  const cassette = new Cassette(p, "m", "new");
  const rec = cassette.step("S: x", live);
  assert.deepEqual(await rec.failure?.("x", page, ["GET https://x/api -> 500"]), sure("r0"));
  assert.deepEqual(calls, ["failure"]);
  rec.done(true, true);
  cassette.save();
  assert.doesNotMatch(readFileSync(p, "utf8"), /failure|api -> 500/);
  // Without a model key there is nobody to ask: the Step keeps its own outcome.
  const replayOnly = new Cassette(p, "m", "none", undefined, false).step("S: x", live);
  assert.equal(replayOnly.failure, undefined);
});

test("resolve: records the object a quoted value identifies, by that value, even without same-named peers (issue #135)", () => {
  const obs = parseSnapshot(
    [
      `- dialog "Edit campaign" [ref=e1]:`,
      `  - button "Save" [ref=e2]`,
      `- table [ref=e3]:`,
      `  - row [ref=e4]:`,
      `    - cell [ref=e5]: Backpack`,
      `    - cell [ref=e6]:`,
      `      - button "Remove" [ref=e7]`,
      `- button "Solo" [ref=e8]`,
    ].join("\n"),
  );
  const by = (ref: string) => obs.elements.find((e) => e.ref === ref)!;
  // A named object is already the container; a name is never its identity (a row is named from its content).
  assert.equal(resolve(by("e2"), obs.elements, ["Save"]).object, undefined);
  assert.deepEqual(resolve(by("e7"), obs.elements, ["Backpack", "Remove"]).object, {
    role: "row",
    anchor: "Backpack",
  });
  // Only the control's own label: not what identifies the object.
  assert.equal(resolve(by("e7"), obs.elements, ["Remove"]).object, undefined);
  assert.equal(resolve(by("e8"), obs.elements, ["Solo"]).object, undefined);
});

test("resolve: a write target is never bound by its position among twins (issue #135)", () => {
  const obs = parseSnapshot(`- textbox "Note" [ref=e1]\n- textbox "Note" [ref=e2]`);
  const r = resolve(obs.elements[1], obs.elements);
  assert.equal(r.nth, undefined);
  assert.equal(typeof find(r, obs.elements), "string");
});

const cart = (label: string, item = "Backpack") =>
  parseSnapshot(
    [
      `- table [ref=t]:`,
      `  - row [ref=r1]:`,
      `    - cell [ref=c1]: ${item}`,
      `    - cell [ref=c2]:`,
      `      - button "${label}" [ref=b1]`,
      `  - row [ref=r2]:`,
      `    - cell [ref=c3]: Lamp`,
      `    - cell [ref=c4]:`,
      `      - button "${label}" [ref=b2]`,
      `- button "Checkout" [ref=b3]`,
    ].join("\n"),
  );

test("cassette: a replay miss inside a present object resolves again within that object only (issue #135)", async () => {
  const path = tmp();
  const step = `I remove "Backpack"`;
  const rec = new Cassette(path, "m", "new");
  const w = rec.step("k", scripted({ turn: { done: 0, target: sure("b1"), action: sure("click") } }).live);
  await w.turn(step, cart("Remove"), []);
  w.done(true);
  rec.save();
  let offered: string[] = [];
  const live = {
    turn: async (_s: string, obs: { elements: { ref: string }[] }) => {
      offered = obs.elements.map((e) => e.ref);
      return { done: 0, target: sure("b1"), action: sure("click") };
    },
  } as unknown as Decider;
  const a = await new Cassette(path, "m", "new").step("k", live).turn(step, cart("Delete"), []);
  assert.equal(a.target.choice, "b1");
  assert.deepEqual(offered, ["c1", "b1"]); // the row's readable cell is a target too (issue #153)
});

test("cassette: a replay miss whose object is gone is reported, never guessed page-wide (issue #135)", async () => {
  const path = tmp();
  const step = `I remove "Backpack"`;
  const rec = new Cassette(path, "m", "new");
  const w = rec.step("k", scripted({ turn: { done: 0, target: sure("b1"), action: sure("click") } }).live);
  await w.turn(step, cart("Remove"), []);
  w.done(true);
  rec.save();
  const { live, calls } = scripted({ turn: { done: 0, target: sure("b2"), action: sure("click") } });
  await assert.rejects(
    new Cassette(path, "m", "new").step("k", live).turn(step, cart("Delete", "Tent"), []),
    (e: Error) => e instanceof UiChanged && /row for "Backpack"/.test(e.message),
  );
  assert.deepEqual(calls, []);
});

/** A cassette recorded for `I remove "Backpack"` on cart("Remove"), and the step key. */
async function recordedCart() {
  const path = tmp();
  const rec = new Cassette(path, "m", "new");
  const w = rec.step("k", scripted({ turn: { done: 0, target: sure("b1"), action: sure("click") } }).live);
  await w.turn(`I remove "Backpack"`, cart("Remove"), []);
  w.done(true);
  rec.save();
  return path;
}

test("cassette: a replay miss gives Jev the old binding and why it missed (issue #135)", async () => {
  const path = await recordedCart();
  let prior: unknown;
  const live = {
    turn: async (...args: unknown[]) => {
      prior = args[5];
      return { done: 0, target: sure("b1"), action: sure("click") };
    },
  } as unknown as Decider;
  await new Cassette(path, "m", "new").step("k", live).turn(`I remove "Backpack"`, cart("Delete"), []);
  assert.deepEqual(prior, {
    binding: `button "Remove" for "Backpack"`,
    why: `button "Remove" for "Backpack" matches 0 elements now, needs exactly 1`,
  });
});

test("find: the element must still be inside its recorded object (issue #135)", () => {
  const before = cart("Remove");
  const r = resolve(before.elements.find((e) => e.ref === "b1")!, before.elements, ["Backpack"]);
  // Same unique button, now in the Lamp row only: not the Backpack row's.
  const moved = parseSnapshot(
    [
      `- row [ref=r1]:`,
      `  - cell [ref=c1]: Backpack`,
      `- row [ref=r2]:`,
      `  - cell [ref=c3]: Lamp`,
      `  - button "Remove" [ref=b2]`,
    ].join("\n"),
  );
  assert.equal(typeof find({ ...r, anchor: undefined }, moved.elements), "string");
});

test("find: a write target recorded by position (before issue #135) is resolved again, not typed into by position", () => {
  const obs = parseSnapshot(`- textbox "Note" [ref=e1]\n- textbox "Note" [ref=e2]`);
  assert.equal(typeof find({ role: "textbox", name: "Note", container: "", nth: 1, of: 2 }, obs.elements), "string");
});

test("cassette: a row named from its content still rebinds when the control is relabelled (issue #135)", async () => {
  const named = (label: string) =>
    parseSnapshot(
      `- row "Backpack ${label}" [ref=r1]:\n  - cell [ref=c1]: Backpack\n  - button "${label}" [ref=b1]\n- button "Checkout" [ref=b3]`,
    );
  const path = tmp();
  const rec = new Cassette(path, "m", "new");
  const w = rec.step("k", scripted({ turn: { done: 0, target: sure("b1"), action: sure("click") } }).live);
  await w.turn(`I remove "Backpack"`, named("Remove"), []);
  w.done(true);
  rec.save();
  const { live, calls } = scripted({ turn: { done: 0, target: sure("b1"), action: sure("click") } });
  assert.equal(
    (await new Cassette(path, "m", "new").step("k", live).turn(`I remove "Backpack"`, named("Delete"), [])).target
      .choice,
    "b1",
  );
  assert.deepEqual(calls, ["turn"]);
});

test("approve: a repair of an entry re-recorded since is dropped as stale (issue #135)", async () => {
  const p = recorded({ turns: [{ done: 0, target: [[{ role: "button", name: "Gone", container: "" }, 1]] }] });
  const c = new Cassette(p, "m", "new");
  const d = c.step("S: x", scripted({ turn: { done: 0, target: sure("e2"), action: sure("click") } }).live);
  await d.turn("x", page, []);
  d.done(true);
  c.save(true);
  const file = read(p);
  file.entries["S: x"].turns[0].done = 0.1; // re-recorded meanwhile
  writeFileSync(p, JSON.stringify(file));
  assert.deepEqual(approve(p), { applied: [], stale: ["S: x"] });
  assert.equal(read(p).entries["S: x"].turns[0].done, 0.1);
});

test("cassette: --record all drops repairs of the recordings it replaces", () => {
  const p = tmp();
  writeFileSync(repairsOf(p), JSON.stringify({ entries: {} }));
  new Cassette(p, "m", "all");
  assert.equal(existsSync(repairsOf(p)), false);
});

test("cassette: a check subject that names no element now is resolved again and proposed as a repair", async () => {
  const a = {
    kind: sure("value"),
    negated: sure("no"),
    state: sure("enabled"),
    subject: sure("e4"),
    area: sure("page"),
  };
  const p = tmp();
  const rec = new Cassette(p, "m", "new");
  const w = rec.step("S: x", scripted({ assess: a }).live);
  await w.assess("x", page, false);
  w.read?.(["subject"]);
  w.done(true);
  rec.save();
  // The recorded subject is gone: Jev resolves the check again, as with no cassette, and the recording stays until the
  // repair is approved. Without a key the Step fails and says how to fix it.
  const now = parseSnapshot(`- list "Items" [ref=e3]:\n  - listitem "Two" [ref=e5]`);
  await assert.rejects(
    new Cassette(p, "m", "none").step("S: x", scripted({ assess: a }).live).assess("x", now, false),
    (err: unknown) =>
      err instanceof NotYet && err.final instanceof UiChanged && /provide a model key/.test(err.final.reason),
  );
  const c = new Cassette(p, "m", "new");
  const d = c.step("S: x", scripted({ assess: { ...a, subject: sure("e5") } }).live);
  assert.equal((await d.assess("x", now, false)).subject.choice, "e5");
  d.read?.(["subject"]);
  assert.equal(d.done(true), "healed");
  assert.equal(c.save(true), 1);
  assert.deepEqual(JSON.parse(readFileSync(p, "utf8")).entries["S: x"].check.subject[0][0].name, "One");
});
