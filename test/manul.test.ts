// Hard browser cases ported from manul-browser (issue #129): frames, tabs, shadow DOM, drag and drop, late content.
// Their cassettes replay with no key in Chromium and Firefox. A feature tagged @bug:<issue> is a known failure: it must
// still fail in some engine, so its fix removes the tag. @expect-fail must end BLOCKED (no "Page 4": none is clicked).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { firefox } from "playwright";
import { start } from "./fixtures/manul/server.ts";

const DIR = "test/fixtures/manul";
const features = readdirSync(DIR).filter((f) => f.endsWith(".feature"));
const tags = (f: string) => readFileSync(`${DIR}/${f}`, "utf8").split("\n")[0];

const failing = new Set<string>(); // @bug features that failed in some engine
const replayed = new Set<string>(); // engines whose run was read in full
let servers: Awaited<ReturnType<typeof start>>;
before(async () => {
  servers = await start();
});
after(() => {
  for (const s of servers) s.close();
});

for (const engine of ["chromium", "firefox"])
  test(`manul-browser hard cases replay in ${engine} with no key`, {
    skip: engine === "firefox" && !existsSync(firefox.executablePath()) && "Firefox not installed",
  }, async () => {
    const out = await promisify(execFile)(
      "node",
      [
        "src/cli.ts",
        "run",
        ...features.map((f) => `${DIR}/${f}`),
        "--record",
        "none",
        "--no-agent-report",
        "--parallel",
        "auto",
      ],
      {
        env: {
          ...process.env,
          DECISIUM_BROWSER: engine,
          TYPESAFE_API_KEY: "",
          OPENROUTER_API_KEY: "",
          DECISIUM_MODEL_API_KEY: undefined,
          DECISIUM_RUN_ID: undefined,
        },
      },
    ).then(
      (o) => o.stdout,
      (e: { stdout: string }) => e.stdout,
    );
    const match = /Run directory: (\S+)/.exec(out);
    assert.ok(match, out);
    const run = match[1];
    const steps = readFileSync(`${run}/trace.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((e) => e.type === "step");
    assert.equal(
      steps.reduce((n, s) => n + s.jevCalls, 0),
      0,
      out,
    );
    // Every feature's failures first, then the asserts: a failed assert must not leave the @bug test half a record.
    const failures = features.map((f) =>
      steps.filter((s) => s.at.startsWith(`${DIR}/${f}:`) && !["DONE", "PASSED"].includes(s.outcome)),
    );
    for (const [i, f] of features.entries()) if (tags(f).includes("@bug:") && failures[i].length) failing.add(f);
    replayed.add(engine);
    for (const [i, f] of features.entries()) {
      assert.ok(
        steps.some((s) => s.at.startsWith(`${DIR}/${f}:`)),
        `${f} ran no Step\n${out}`,
      );
      const failed = failures[i];
      if (tags(f).includes("@expect-fail"))
        assert.deepEqual(
          failed.map((s) => s.outcome),
          ["BLOCKED"],
          f,
        );
      else if (!tags(f).includes("@bug:"))
        assert.deepEqual(
          failed.map((s) => `${s.at}: ${s.outcome} ${s.reason ?? ""}`),
          [],
          engine,
        );
    }
  });

test("every @bug feature still fails in some engine: a fixed bug drops its tag", (t) => {
  if (!replayed.has("chromium")) return t.skip("the Chromium replay did not run");
  assert.deepEqual(
    features.filter((f) => tags(f).includes("@bug:") && !failing.has(f)),
    [],
  );
});
