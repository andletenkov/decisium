// Hard browser cases ported from manul-browser (issue #129): frames, tabs, shadow DOM, drag and drop, late content.
// Their cassettes replay with no key in Chromium and Firefox. A feature tagged @bug:<issue> is a known failure, not
// asserted; @expect-fail must fail (a number that is not on the page is not clicked).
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
    const run = /Run directory: (\S+)/.exec(out)![1];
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
    for (const f of features) {
      const own = steps.filter((s) => s.at.startsWith(`${DIR}/${f}:`));
      assert.ok(own.length, `${f} ran no Step\n${out}`);
      const failed = own.filter((s) => !["DONE", "PASSED"].includes(s.outcome));
      if (tags(f).includes("@expect-fail")) assert.ok(failed.length, `${f} should fail`);
      else if (!tags(f).includes("@bug:"))
        assert.deepEqual(
          failed.map((s) => `${s.at}: ${s.outcome} ${s.reason ?? ""}`),
          [],
          engine,
        );
    }
  });
