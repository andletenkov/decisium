import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const commands = ["run", "step", "lint", "doctor", "install", "pin", "approve"];
// Children that load src/ through tsx (a CommonJS client package) would report its offsets as uncovered code: no coverage.
// Node re-adds NODE_V8_COVERAGE to a child env that lacks it, so it points at a directory nobody reads.
const noCoverage = (extra: Record<string, string>) => ({
  ...process.env,
  ...extra,
  NODE_V8_COVERAGE: mkdtempSync(join(tmpdir(), "decisium-nocov-")),
});
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function invoke(args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "decisium-cli-"));
  try {
    return spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, TYPESAFE_API_KEY: "", DECISIUM_DEBUG: "" },
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("cli: API keys cannot be passed as flags and are not echoed", () => {
  for (const flag of ["--model-api-key", "--api-key"]) {
    const result = invoke(["run", flag, "credential-secret"]);
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stdout + result.stderr, /credential-secret/);
  }
});

test("cli: TypeScript client steps resolve extensionless imports in serial and parallel", () => {
  const cwd = mkdtempSync(join(tmpdir(), "decisium-ts-"));
  try {
    writeFileSync(join(cwd, "helpers.ts"), 'export const value: string = "loaded";');
    writeFileSync(
      join(cwd, "steps.ts"),
      `import { Given } from ${JSON.stringify(createRequire(import.meta.url).resolve("@cucumber/cucumber"))};\nimport { value } from "./helpers";\nGiven("a client step", function () { if (value !== "loaded" || !this.page) throw new Error("wrong helper or world"); });\n`,
    );
    writeFileSync(
      join(cwd, "hooks.ts"),
      `import { Before, World, setWorldConstructor } from ${JSON.stringify(createRequire(import.meta.url).resolve("@cucumber/cucumber"))};\nsetWorldConstructor(class extends World {});\nBefore(function () { if (this.browser) throw new Error("client hook ran after Decisium setup"); });\n`,
    );
    writeFileSync(join(cwd, "page.html"), "<html><body>ready</body></html>");
    for (const name of ["one", "two"])
      writeFileSync(join(cwd, `${name}.feature`), `Feature: ${name}\n  Scenario: test\n    Given a client step\n`);
    // NODE_DEBUG=esm logs every module loaded (megabytes, growing with the source): stderr goes to a file, not a buffer.
    const debugLog = join(cwd, "esm-debug.log");
    const stderrFd = openSync(debugLog, "w");
    const noImports = spawnSync(
      process.execPath,
      [cli, "run", "one.feature", "--url", join(cwd, "page.html"), "--record", "none"],
      {
        cwd,
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["ignore", "pipe", stderrFd],
        env: noCoverage({ TYPESAFE_API_KEY: "", NODE_OPTIONS: "", NODE_DEBUG: "esm" }),
      },
    );
    closeSync(stderrFd);
    assert.equal(noImports.status, 1, noImports.error?.message ?? noImports.stdout);
    assert.match(readFileSync(debugLog, "utf8"), /Translating TypeScript file:/); // the debug log was captured
    assert.doesNotMatch(
      readFileSync(debugLog, "utf8"),
      /Translating (?:StandardModule|TypeScript) file:.*\/src\/ts-loader\.ts/,
    );
    for (const parallel of [false, true]) {
      for (const configured of [false, true]) {
        writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: configured ? "commonjs" : "module" }));
        if (configured)
          writeFileSync(join(cwd, "cucumber.mjs"), 'export default { import: ["hooks.ts", "steps.ts"] };');
        const result = spawnSync(
          process.execPath,
          [
            cli,
            "run",
            "one.feature",
            ...(parallel ? ["two.feature", "--parallel", "2"] : []),
            ...(configured ? [] : ["--import", "steps.ts"]),
            "--url",
            join(cwd, "page.html"),
            "--record",
            "none",
          ],
          { cwd, encoding: "utf8", timeout: 30_000, env: noCoverage({ TYPESAFE_API_KEY: "", NODE_OPTIONS: "" }) },
        );
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, parallel ? /2\/2 scenarios passed/ : /1\/1 scenarios passed/);
        if (configured) rmSync(join(cwd, "cucumber.mjs"));
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("cli: runId is shared by workers and changes on the next run", () => {
  const cwd = mkdtempSync(join(tmpdir(), "decisium-run-id-"));
  try {
    writeFileSync(join(cwd, "page.html"), "<html><body>ready</body></html>");
    writeFileSync(
      join(cwd, "steps.mjs"),
      `import { Given } from ${JSON.stringify(createRequire(import.meta.url).resolve("@cucumber/cucumber"))};\nimport { appendFileSync } from "node:fs";\nGiven("capture run id", () => appendFileSync("ids.txt", process.env.DECISIUM_RUN_ID + "\\n"));\n`,
    );
    for (const name of ["one", "two"])
      writeFileSync(join(cwd, `${name}.feature`), `Feature: ${name}\n  Scenario: s\n    Given capture run id\n`);
    for (let i = 0; i < 2; i++) {
      const result = spawnSync(
        process.execPath,
        [
          cli,
          "run",
          "one.feature",
          "two.feature",
          "--parallel",
          "2",
          "--import",
          "steps.mjs",
          "--url",
          join(cwd, "page.html"),
          "--record",
          "none",
        ],
        { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, TYPESAFE_API_KEY: "", NODE_OPTIONS: "" } },
      );
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    }
    const ids = readFileSync(join(cwd, "ids.txt"), "utf8").trim().split("\n");
    assert.equal(ids.length, 4);
    assert.match(ids[0], /^[A-Za-z0-9_-]{16}$/);
    assert.equal(ids[0], ids[1]);
    assert.equal(ids[2], ids[3]);
    assert.notEqual(ids[0], ids[2]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("cli: bare invocation keeps usage and exit 2", () => {
  const result = invoke([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^Usage:\n/);
  assert.equal(result.stdout, "");
});

for (const args of [["bogus"], ["help", "bogus"], ["bogus", "--help"]]) {
  test(`cli: ${args.join(" ")} reports unknown command`, () => {
    const result = invoke(args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^Error: unknown command: bogus\n\nUsage:/);
    assert.equal(result.stdout, "");
  });
}

for (const command of ["", ...commands]) {
  test(`cli: unknown flag shows ${command || "top-level"} help`, () => {
    const result = invoke([...(command ? [command] : []), "--nope"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^Error: Unknown option '--nope'\n\nUsage:/);
    if (command) assert.ok(result.stderr.includes(`Usage:\n  decisium ${command}`));
    assert.ok(!result.stderr.includes("positional argument"));
    assert.equal(result.stdout, "");
  });
}

test("cli: invalid option value shows command help with leading options", () => {
  const result = invoke(["--url", "x", "run", "--headed=yes"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^Error: Option '--headed' does not take an argument\n\nUsage:\n {2}decisium run/);
  assert.ok(!result.stderr.includes("decisium step"));
  assert.equal(result.stdout, "");
});

test("cli: -v remains verbose, not version", () => {
  const result = invoke(["-v"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^Usage:/);
  assert.equal(result.stdout, "");
});

for (const flag of ["--help", "-h"]) {
  test(`cli: ${flag} prints top-level help`, () => {
    const result = invoke([flag]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage:\n/);
    for (const command of commands) assert.ok(result.stdout.includes(`decisium ${command}`));
    assert.ok(!result.stdout.includes("cassette.json"));
    assert.equal(result.stderr, "");
  });
}

for (const command of commands) {
  for (const args of [
    [command, "-h"],
    [command, "--help"],
    ["help", command],
  ]) {
    test(`cli: ${args.join(" ")} prints only command help`, () => {
      const result = invoke(args);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.startsWith(`Usage:\n  decisium ${command}`));
      for (const other of commands.filter((name) => name !== command)) {
        assert.ok(!result.stdout.includes(`decisium ${other}`));
      }
      const details: Record<string, string[]> = {
        run: [
          "--url",
          "--record",
          "--parallel",
          "--format",
          "--import",
          "-p",
          "--no-agent-report",
          "cassette.json",
          "cucumber",
        ],
        step: ["--url", "--headed", "--judged", "--strict"],
        pin: ["candidate", "pinned", "--record none"],
        approve: ["repairs.json", "Review"],
        lint: ["no browser", "no Jev"],
        doctor: ["Node", "Chromium", "TYPESAFE_API_KEY"],
        install: ["Chromium", "--with-deps"],
      };
      for (const detail of details[command]) assert.ok(result.stdout.includes(detail), detail);
      assert.equal(result.stderr, "");
    });
  }
}

for (const flag of ["--version", "-V"]) {
  test(`cli: ${flag} prints installed version outside package directory`, () => {
    const result = invoke([flag]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${version}\n`);
    assert.equal(result.stderr, "");
  });
}

test("cli: install fetches the Chromium Decisium launches (its own Playwright, not npx's)", async () => {
  const { chromium } = await import("playwright");
  const result = invoke(["install", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  // e.g. .../ms-playwright/chromium-1248/chrome-mac-arm64/... -> the chromium-1248 directory
  const dir = /^(.*[\\/]chromium-\d+)/.exec(chromium.executablePath())![1];
  assert.ok(result.stdout.includes(dir), `${dir} not in:\n${result.stdout}`);
});

test("cli: install --only-shell skips the full Chromium", () => {
  const result = invoke(["install", "--only-shell", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /chromium_headless_shell-\d+/);
  assert.doesNotMatch(result.stdout, /chromium-\d+/);
});

test("cli: run reports every tag problem at once and exits 2 before running anything", () => {
  const cwd = mkdtempSync(join(tmpdir(), "decisium-tags-"));
  try {
    writeFileSync(
      join(cwd, "t.feature"),
      'Feature: t\n\n  @url:http://x @viewprot:1x1\n  Scenario: one\n    When I click "Go"\n\n  @url:http://x @viewport:tiny\n  Scenario: two\n    When I click "Go"\n',
    );
    const r = spawnSync(process.execPath, [cli, "run", "t.feature", "--record", "none"], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, TYPESAFE_API_KEY: "", DECISIUM_DEBUG: "" },
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /"one": @viewprot:1x1: unknown tag[\s\S]*"two": @viewport:tiny: expected/);
    assert.doesNotMatch(r.stdout, /Run directory/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("cli: a Step that acts on one of identical twins by position is reported under the Step and at the end", () => {
  const cwd = mkdtempSync(join(tmpdir(), "decisium-positional-"));
  try {
    writeFileSync(
      join(cwd, "page.html"),
      `<ul><li><button onclick="o.textContent='first'">Open</button></li><li><button onclick="o.textContent='second'">Open</button></li></ul><p id=o>none</p>`,
    );
    writeFileSync(join(cwd, "t.feature"), "Feature: t\n  Scenario: s\n    When I open the second one\n");
    const twin = { role: "button", name: "Open", container: "", nth: 1, of: 2 };
    const turns = [
      { done: 0, target: [[twin, 1]], action: [["click", 1]] },
      { done: 0.95, target: [["none", 1]] },
    ];
    writeFileSync(
      join(cwd, "t.cassette.json"),
      JSON.stringify({ model: "jev-1.14.0", entries: { "s: I open the second one": { turns, intent: {} } } }),
    );
    const r = spawnSync(process.execPath, [cli, "run", "t.feature", "--url", "page.html", "--record", "none"], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      env: noCoverage({ TYPESAFE_API_KEY: "", DECISIUM_DEBUG: "" }),
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /⚠ told apart by position only: button "Open" \(#2 of 2 identical\)/);
    assert.match(
      r.stdout,
      /Told apart by position only\n\n⚠ s\n {2}Step: I open the second one[\s\S]*What to do: If the list is reordered/,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("cli: --approve saves only passing, unambiguous scenarios, after client cleanup", () => {
  const cwd = mkdtempSync(join(tmpdir(), "decisium-approve-"));
  try {
    const cucumber = createRequire(import.meta.url).resolve("@cucumber/cucumber");
    writeFileSync(join(cwd, "page.html"), "<title>Test</title>");
    writeFileSync(join(cwd, "cucumber.mjs"), 'export default { import: ["client.mjs"] };');
    writeFileSync(
      join(cwd, "client.mjs"),
      `
      import { Given, After } from ${JSON.stringify(cucumber)};
      Given("a stale recording", async function () {
        const step = this.cassette.step(this.key, {
          recall: async () => ({ choice: "New", probabilities: { New: 1 } }),
          turn: async () => ({ done: 1, target: { choice: "none", probabilities: { none: 1 } } }),
        });
        await step.recall("value", { New: "page" });
        await step.turn("step", { elements: [] }, []);
        step.done(true);
      });
      After({ tags: "@cleanup-fails" }, function () { throw new Error("client cleanup failed"); });
    `,
    );
    writeFileSync(
      join(cwd, "test.feature"),
      `@url:page.html
Feature: Repairs
  Scenario: Pass
    Given a stale recording
  @cleanup-fails
  Scenario: Fail
    Given a stale recording
  Scenario Outline: Shared
    Given a stale recording
    Examples:
      | row |
      | one |
      | two |
`,
    );
    const path = join(cwd, "test.cassette.json");
    const old = { recall: [["Old", 1]] };
    writeFileSync(
      path,
      JSON.stringify({
        model: "m",
        entries: {
          "Pass: a stale recording": old,
          "Fail: a stale recording": old,
          "Shared: a stale recording": old,
        },
      }),
    );
    const run = spawnSync(process.execPath, [cli, "run", "test.feature", "--record", "new", "--approve"], {
      cwd,
      encoding: "utf8",
      timeout: 45_000,
      env: noCoverage({ TYPESAFE_API_KEY: "stub", DECISIUM_MODEL_PROVIDER: "typesafe" }),
    });
    const output = run.stdout + run.stderr;
    assert.equal(run.status, 1, output);
    assert.match(output, /client cleanup failed/);
    const { entries } = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(entries["Pass: a stale recording"].recall, [["New", 1]], output);
    assert.deepEqual(entries["Fail: a stale recording"], old);
    assert.deepEqual(entries["Shared: a stale recording"], old);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
