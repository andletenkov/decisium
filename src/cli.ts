#!/usr/bin/env node
import { loadConfiguration, runCucumber } from "@cucumber/cucumber/api";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { approve, describe, pin, stepKey, RECORD_MODES, type RecordMode } from "./cassette.ts";
import { parseFeature, stepFeature, type Scenario } from "./feature.ts";
import { applyOptions, ourStdout, settingWarnings, type Settings } from "./options.ts";
import { newRunId } from "./generate.ts";
import { doctor } from "./doctor.ts";
import { install } from "./install.ts";
import { lint } from "./lint.ts";
import { INFRA_MARKER, RunDir, SETUP_MARKER } from "./trace.ts";
import { credentialName, missingCredential } from "./providers.ts";
import { readStep } from "./step.ts";
import { SavedStorage } from "./saved.ts";
import { consumerChain, discoverStates, isStateFile, loadStates, tagProblems, type StateDef } from "./states.ts";

// ".ts" from source, ".js" from the built package in dist/.
const EXT = import.meta.url.slice(-3);

const COMMANDS: Record<string, { synopsis: string; notes: string }> = {
  step: {
    synopsis: 'decisium step "<step>" --url <url|file> [--headed] [--judged] [--strict] [-v] [--debug]',
    notes: `--url: start URL or file.
A Step run alone has no next Step to end at: it can go on to do what a next Step would (a feature run stops it there).
--headed: show the browser.
-v / --verbose prints every Observation and Jev answer; --debug shows stack traces.
--judged lets Jev judge checks code cannot decide (subjective ones included), with evidence code verifies;
  they report JUDGED_PASSED/JUDGED_FAILED, never PASSED.
--strict: a barely-confident passing check fails as AMBIGUOUS.`,
  },
  run: {
    synopsis:
      "decisium run <file.feature[:line]>... [--url <url|file>] [--headed] [--judged] [--strict] [--record <mode>] [--approve]\n                [--parallel <n|auto>] [--report-dir <dir>]\n                [--confidence-target <p>] [--confidence-answer <p>] [--check-timeout <ms>] [--action-timeout <ms>]\n                [--interaction-timeout <ms>] [--max-turns <n>] [--format <name[:path]>] [--import <file>] [-p <profile>] [--no-agent-report] [-v] [--debug]",
    notes: `The start URL comes from --url or an @url:<url> tag (scenario tags override feature tags). file.feature:line runs only
the scenario (or Examples row) at that line.
--record (run only): what each Step resolved to (element role, name, container, position; values) is recorded in
  <file>.cassette.json and replayed without Jev while exactly one element still matches it.
  new (default): replay, resolve new or no-longer-matching Steps live; a changed recording is
  proposed in <file>.cassette.repairs.json when its scenario passes, applied by the approve command;
  none: replay, network included (CI); with a key a new or stale Step is resolved live, without one it fails as
  UI_CHANGED; all: resolve everything live. A scenario's recordings change only when it passes: a failed one
  keeps what it had (a Step with no recording yet is recorded once it passes). Recordings of scenarios no longer in
  the feature are removed.
--approve: with --record new or none, a passed scenario's changed recordings are written to the cassette at once instead of
  proposed (for CI: commit or upload the changed cassettes).
--parallel <n|auto>: worker processes. Features run side by side, a feature's scenarios one after another. Only for
  features that do not share app state. auto: min(CPUs, 4) when calling Jev, every CPU with --record none. Default 0.
Configuration is cucumber-js's: run loads your cucumber.{js,mjs,cjs,json,yaml} (and -p profiles); --format, --import and
  -p (repeatable) are cucumber's flags, added to it. --format name[:path]: cucumber's junit, json, html, message or any
  formatter package, e.g. --format junit:junit.xml or --format cucumberjs-qase-reporter:/dev/null. Only one formatter may
  write to stdout: one configured without a path takes it, else Decisium's console output does.
--import: your own cucumber step definitions or hooks. A line one of them matches runs it, not Jev; the World gives them
  this.page (the current tab) and this.context (Playwright). See andletenkov.github.io/decisium/advanced.html#client-steps.
Options in the configuration: worldParameters: { decisium: { url, record, headed, judged, strict, verbose, debug,
  agentReport, reportDir, confidence: { target, answer }, checkTimeout, actionTimeout, interactionTimeout, maxTurns } }; flags and DECISIUM_*
  env (DECISIUM_URL, DECISIUM_RECORD, DECISIUM_STRICT=1, DECISIUM_MAX_TURNS, ...) override them.
--provider <typesafe|openrouter>: decision provider (default typesafe).
--model <id>: provider-specific model ID (defaults: jev-1.14.0 / typesafe/jev-1.14).
--decision-timeout <ms>: total deadline per decision (default 10000; no retries).
--report-dir <dir>: where run folders go (default runs).
--confidence-target <p>: how sure Jev must be of the element an action acts on (default 0.5).
--confidence-answer <p>: how sure Jev must be of every other answer (default 0.8; lower lets a wrong reading pass).
--check-timeout <ms>: how long a check waits for the expected state (default 5000).
--action-timeout <ms>: how long after an action to wait for the page to settle (default 5000).
--interaction-timeout <ms>: how long a click, drag, type, select or upload may take, including a navigation it starts (default 5000).
--max-turns <n>: actions a Step may take before STEP_TIMEOUT (1-20, default 8).
-v prints every Observation and Jev answer (always saved to <report-dir>/<timestamp>/log.txt); --debug shows stack traces.
--judged lets Jev judge checks code cannot decide (subjective ones included), with evidence code verifies;
  they report JUDGED_PASSED/JUDGED_FAILED, never PASSED.
--strict: a check that passes on a barely-confident Jev answer (shown as "marginal pass") fails as AMBIGUOUS.

Each run writes <report-dir>/<timestamp>/ (default runs/): trace.jsonl (Observations, Jev answers, actions, outcomes, time per phase) and per
failed scenario a screenshot per Turn (--record none: of the failed Step), playwright-trace.zip, console-errors.txt and
ui.txt (the page text). Passed scenarios keep none.
A run with a failure writes report.md: every failure with Jev's answers, the page text around it and a rerun command,
for a coding agent (--no-agent-report: off).

Runs inside cucumber-js: raw \`npx cucumber-js <file>\` works too with
import: ["node_modules/decisium/dist/steps.js"] and format: ["decisium/formatter"] in its cucumber.mjs.

Secrets: write "$NAME" in a Step's quotes (e.g. with password "$SAUCE_PASSWORD"): Jev, logs, trace and cassette see only
the token; the value comes from the environment (or .env) and is typed into the page. Wherever the page shows it, it is
masked back to the token. A scenario that typed one keeps no Playwright trace (it would store the value). A value
written literally in a Step is sent to Jev, recorded in the cassette and written to log.txt.

Exit codes: 0 passed, 1 a scenario failed, 2 configuration/infrastructure error.`,
  },
  pin: {
    synopsis: "decisium pin <file.feature:line> <n>",
    notes:
      "Confirms candidate 1-3 from an AMBIGUOUS target in an explicit single-action Step (click, type, fill, select, upload,\nhover). Writes a reviewable pinned marker without Jev or a browser. Replay with --record none.\nChecks, compound Steps and unresolved continuations cannot be pinned; an unrecorded value must be unambiguous.",
  },
  approve: {
    synopsis: "decisium approve <file.feature>",
    notes:
      "Applies the repairs a run proposed (<file>.cassette.repairs.json: the old recording, the new one and why) to the\ncassette and removes the repairs file. Review the repairs file, or the cassette diff after, before committing.",
  },
  install: {
    synopsis: "decisium install [--with-deps] [--only-shell] [--dry-run]",
    notes: `Downloads the Chromium (DECISIUM_BROWSER=firefox: Firefox) build this Decisium's Playwright drives (once per machine and version).
--with-deps: also installs the system libraries Chromium needs (Linux, e.g. CI; may ask for sudo).
--only-shell: only the headless shell (no --headed; smaller, e.g. for Docker images).
--dry-run: only print what would be installed, and where.`,
  },
  doctor: {
    synopsis: "decisium doctor [<file.feature>...]",
    notes:
      "Checks Node, Chromium and the selected provider key (DECISIUM_MODEL_API_KEY, else TYPESAFE_API_KEY or OPENROUTER_API_KEY); given features, also opens every start URL.",
  },
  lint: {
    synopsis: "decisium lint <file.feature>...",
    notes:
      "Uses no browser, no Jev. Per Step: its kind, quoted values, keys, secret placeholders, and warnings for wordings\n  the docs mark as ones to avoid (andletenkov.github.io/decisium/steps.html).",
  },
};

const USAGE = `Usage:
${Object.values(COMMANDS)
  .map(({ synopsis }) => `  ${synopsis}`)
  .join("\n")}

--help / -h: show help. decisium help <command>: show command-specific help.
--version / -V: print installed version.
Exit codes: 0 passed, 1 a scenario failed, 2 configuration/infrastructure error.`;

function usage(command?: string): string {
  const entry = command && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  return entry ? `Usage:\n  ${entry.synopsis}\n\n${entry.notes}\n\n--help / -h: show this help.` : USAGE;
}

async function main(): Promise<number> {
  const feature = (path: string) => path.replace(/:\d+$/, ""); // file.feature:line -> file.feature
  const config = {
    allowPositionals: true,
    allowNegative: true,
    // No defaults: an option not given falls back to DECISIUM_* env, then worldParameters.decisium (src/options.ts).
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "V" },
      url: { type: "string" },
      headed: { type: "boolean" },
      judged: { type: "boolean" },
      strict: { type: "boolean" },
      approve: { type: "boolean" },
      "agent-report": { type: "boolean" },
      record: { type: "string" },
      parallel: { type: "string" },
      format: { type: "string", multiple: true, default: [] },
      import: { type: "string", multiple: true, default: [] },
      profile: { type: "string", short: "p", multiple: true, default: [] },
      verbose: { type: "boolean", short: "v" },
      debug: { type: "boolean" },
      "report-dir": { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      "decision-timeout": { type: "string" },
      "confidence-target": { type: "string" },
      "confidence-answer": { type: "string" },
      "check-timeout": { type: "string" },
      "action-timeout": { type: "string" },
      "interaction-timeout": { type: "string" },
      "max-turns": { type: "string" },
      "with-deps": { type: "boolean" },
      "dry-run": { type: "boolean" },
      "only-shell": { type: "boolean" },
    },
  } satisfies ParseArgsConfig;
  let parsed: ReturnType<typeof parseArgs<typeof config>>;
  try {
    parsed = parseArgs(config);
  } catch (err) {
    const error = err as Error;
    const { positionals } = parseArgs({ ...config, strict: false });
    const command = positionals[0] === "help" ? positionals[1] : positionals[0];
    console.error(`Error: ${error.message.split(". To specify")[0]}\n\n${usage(command)}`);
    return 2;
  }
  const { positionals, values } = parsed;
  const [cmd, arg] = positionals;
  const command = cmd === "help" ? arg : cmd;
  if (command && !Object.hasOwn(COMMANDS, command)) {
    console.error(`Error: unknown command: ${command}\n\n${USAGE}`);
    return 2;
  }
  if (values.version) {
    console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
    return 0;
  }
  if (values.help || cmd === "help") {
    console.log(usage(command));
    return 0;
  }
  if (cmd === "approve") {
    try {
      if (!arg || positionals.length !== 2) throw new Error(usage("approve"));
      const path = arg.replace(/\.feature$/, ".cassette.json");
      const { applied, stale } = approve(path);
      console.log(
        applied.length
          ? `Approved ${applied.length} repair(s) in ${path}:\n${applied.join("\n")}`
          : "No repairs to approve.",
      );
      if (stale.length)
        console.log(`Dropped ${stale.length} stale repair(s): their recording changed since:\n${stale.join("\n")}`);
      return 0;
    } catch (err) {
      console.error((err as Error).message);
      return 2;
    }
  }
  if (cmd === "pin") {
    try {
      const match = /^(.*\.feature):(\d+)$/.exec(arg ?? "");
      if (!match || positionals.length !== 3) throw new Error(usage("pin"));
      const scenarios = parseFeature(readFileSync(match[1], "utf8"), match[1]);
      const matches = scenarios.flatMap((s) =>
        s.steps.flatMap((step, i) =>
          step.line === Number(match[2])
            ? [
                {
                  key: stepKey(
                    s.name,
                    s.steps.map((p) => readStep(p).label),
                    i,
                  ),
                  step,
                },
              ]
            : [],
        ),
      );
      if (matches.length !== 1)
        throw new Error("Line must identify exactly one Step (shared Background/Outline Steps cannot be pinned).");
      if (matches[0].step.table && matches[0].step.kind !== "assertion")
        throw new Error("Action table rows cannot be pinned by line.");
      const resolution = pin(
        match[1].replace(/\.feature$/, ".cassette.json"),
        matches[0].key,
        Number(positionals[2]),
        matches[0].step,
      );
      console.log(`Pinned ${describe(resolution)} at ${arg}. Replay with --record none; review the cassette diff.`);
      return 0;
    } catch (err) {
      console.error((err as Error).message);
      return 2;
    }
  }
  if (existsSync(".env")) process.loadEnvFile(".env"); // TYPESAFE_API_KEY; never logged
  const env = process.env;
  const flag = (on?: boolean) => (on === undefined ? undefined : on ? "1" : "0");
  for (const [name, value] of Object.entries({
    URL: values.url,
    RECORD: values.record,
    HEADED: flag(values.headed),
    JUDGED: flag(values.judged),
    STRICT: flag(values.strict),
    APPROVE: flag(values.approve),
    NO_AGENT_REPORT: flag(values["agent-report"] === undefined ? undefined : !values["agent-report"]),
    VERBOSE: flag(values.verbose),
    DEBUG: flag(values.debug),
    REPORT_DIR: values["report-dir"],
    MODEL_PROVIDER: values.provider,
    MODEL: values.model,
    DECISION_TIMEOUT: values["decision-timeout"],
    CONFIDENCE_TARGET: values["confidence-target"],
    CONFIDENCE_ANSWER: values["confidence-answer"],
    CHECK_TIMEOUT: values["check-timeout"],
    ACTION_TIMEOUT: values["action-timeout"],
    INTERACTION_TIMEOUT: values["interaction-timeout"],
    MAX_TURNS: values["max-turns"],
  }))
    if (value !== undefined) env[`DECISIUM_${name}`] = value;
  if (cmd === "install")
    return install({ withDeps: values["with-deps"], onlyShell: values["only-shell"], dryRun: values["dry-run"] });
  if (cmd === "doctor") return doctor(positionals.slice(1));
  if (cmd === "lint" && arg) {
    try {
      const results = positionals.slice(1).map((f) => lint(f));
      console.log(results.map((r) => r.text).join("\n\n"));
      return results.some((r) => r.errors) ? 1 : 0;
    } catch (err) {
      console.error((err as Error).message);
      return 2;
    }
  }
  let files: string[];
  let scenarios: Scenario[];
  try {
    if (cmd === "step" && arg) {
      const file = join(mkdtempSync(join(tmpdir(), "decisium-")), "step.feature");
      writeFileSync(file, stepFeature(arg));
      files = [file];
      const dir = dirname(file);
      process.on("exit", () => rmSync(dir, { recursive: true, force: true })); // every exit path, early returns included
    } else if (cmd === "run" && arg) {
      // State definition files are not tests, even when a broad glob names them (issue 11).
      files = positionals.slice(1).filter((f) => !isStateFile(feature(f)));
      if (!files.length) {
        console.error(`Only state definition files given (*.state.feature); name the features that use them.`);
        return 2;
      }
      const missing = files.find((f) => !existsSync(feature(f)));
      if (missing) {
        console.error(`File not found: ${missing}`);
        return 2;
      }
    } else {
      console.error(usage(cmd));
      return 2;
    }
    const parsed = files.map((f) => [f, parseFeature(readFileSync(feature(f), "utf8"), feature(f))] as const); // syntax and unsupported arguments: one line, before running
    scenarios = parsed.flatMap(([, s]) => s);
    // Tag typos and bad values: all of them at once, before any browser opens or Jev is called.
    const problems = new Set(
      parsed.flatMap(([f, ss]) => ss.flatMap((s) => tagProblems(s).map((p) => `${f}: "${s.name}": ${p}`))),
    );
    if (problems.size) throw new Error([...problems].join("\n"));
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  const parallelSet = values.parallel === "auto" ? -1 : Number(values.parallel ?? 0); // -1: auto, resolved once --record is known
  if (!Number.isInteger(parallelSet) || parallelSet < -1) {
    console.error(`--parallel must be a whole number or auto\n\n${usage(cmd)}`);
    return 2;
  }
  const here = (f: string) => fileURLToPath(import.meta.resolve(f));
  // The client's cucumber configuration and profiles, plus ours; `step` runs one line, so none of the client's features.
  const { useConfiguration, runConfiguration } = await loadConfiguration({
    file: cmd === "step" ? false : undefined,
    profiles: values.profile,
    provided: {
      paths: files,
      import: [here(`./steps${EXT}`), ...values.import.map((f) => resolve(f))],
      format: values.format,
    },
  });
  const imports = runConfiguration.support.importPaths ?? [];
  if (imports.some((path) => resolve(path) !== here(`./steps${EXT}`)))
    runConfiguration.support.importPaths = [here(`./ts-loader${EXT}`), ...imports];
  if (ourStdout(useConfiguration.format, runConfiguration.formats.stdout))
    runConfiguration.formats.stdout = here(`./formatter${EXT}`);
  let settings: Settings;
  try {
    settings = applyOptions((runConfiguration.runtime.worldParameters as { decisium?: unknown } | undefined)?.decisium);
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  // Values after the merge: the configuration may set what no flag did.
  const record = env.DECISIUM_RECORD || "new";
  if (!RECORD_MODES.includes(record as RecordMode)) {
    console.error(`--record must be one of ${RECORD_MODES.join(", ")}\n\n${usage(cmd)}`);
    return 2;
  }
  let chains: StateDef[][];
  try {
    const states = loadStates(discoverStates(env.DECISIUM_STATES || undefined));
    chains = scenarios.map((s) => consumerChain(states, s));
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  const missingUrl = scenarios.find((s, i) => !(env.DECISIUM_URL || chains[i].length || s.url));
  if (missingUrl) {
    console.error(`No start URL for "${missingUrl.name}": pass --url or add an @url:<url> tag.\n\n${usage(cmd)}`);
    return 2;
  }
  // Each CLI run has a new ID; workers inherit the same ID.
  env.DECISIUM_RUN_ID = newRunId();
  if (!env[credentialName(settings.provider)] && (cmd === "step" || record !== "none" || env.DECISIUM_JUDGED === "1")) {
    console.error(missingCredential(settings.provider));
    return 2;
  }
  // Opt-in: features sharing one stateful app (campaign-manager) break each other's state when run side by side.
  // Workers only pay off across features (a feature's scenarios share its cassette and run in sequence).
  if (values.parallel !== undefined)
    runConfiguration.runtime.parallel =
      files.length < 2
        ? 0
        : parallelSet === -1
          ? Math.min(
              availableParallelism(),
              record === "none" && !env[credentialName(settings.provider)] ? Infinity : 4,
            ) // with a key, a stale replay calls Jev
          : parallelSet;
  const run = new RunDir(settings.reportDir); // shared by every worker
  Object.assign(env, { DECISIUM_STEP: cmd === "step" ? "1" : "", DECISIUM_RUN_DIR: run.path });
  run.event("run", { settings });
  for (const w of settingWarnings(settings)) console.warn(w);
  console.log(`Provider: ${settings.provider}\nModel: ${settings.model}\nRun directory: ${run.path}`);
  const { success } = await runCucumber(runConfiguration);
  run.done();
  new SavedStorage(run.path).remove(); // saved state storage lives for this run only
  // Issue 8: named feature files that execute nothing are a usage error (a broken configuration, a tag filter or a
  // line with no scenario), never a pass.
  const trace = join(run.path, "trace.jsonl");
  const ran =
    existsSync(trace) &&
    readFileSync(trace, "utf8")
      .split("\n")
      .some((l) => l.trim() && JSON.parse(l).type === "result");
  console.log(`\nRun directory: ${run.path} (log.txt has the full decision log)`);
  if (success && scenarios.length && !ran) {
    console.error(`No scenario ran from ${files.join(", ")}: check the cucumber configuration, profile and tags.`);
    return 2;
  }
  // steps.ts marks an infrastructure error in the run directory (it may have happened in a worker).
  return process.exitCode === 2 || [INFRA_MARKER, SETUP_MARKER].some((m) => existsSync(join(run.path, m)))
    ? 2
    : success
      ? 0
      : 1;
}

// No process.exit on success paths: a reporter (e.g. Qase's) may finish uploading after cucumber returns.
main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(
      process.env.DECISIUM_DEBUG
        ? err
        : `\nError: ${(err as Error).message.split("\n")[0]}\nRerun with --debug for details.`,
    );
    process.exitCode = 2;
  },
);
