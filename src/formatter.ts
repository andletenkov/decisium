// cucumber-js console formatter: one ✓/✗ line per Step, the reason under a failed one, and an end-of-run Failures block.
import { DEFAULTS, settings, type Settings } from "./options.ts";
import { Formatter, formatterHelpers, Status, type IFormatterOptions } from "@cucumber/cucumber";
import type { Envelope } from "@cucumber/messages";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { fromPickle, urlFromTags } from "./feature.ts";
import { readStep, type StepKind } from "./step.ts";
import {
  agentReport,
  failureReport,
  KIND,
  MARGINAL,
  MARGINAL_HINT,
  POSITIONAL,
  POSITIONAL_HINT,
  REPAIR,
  REPAIR_APPROVED_HINT,
  REPAIR_HINT,
  NO_TRACE,
  parseOutcome,
  parseStateFailure,
  stepEvents,
  type AgentFailure,
  type TraceEvent,
} from "./report.ts";

const env = process.env;
/** Shell-quoted for a copy-paste command line. */
const q = (s: string) => (/^[\w./:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/** The command that reruns one scenario (or the one command-line Step) with this run's options. */
function rerun(target: string[], tuning?: Settings): string {
  const cli = relative(process.cwd(), fileURLToPath(import.meta.resolve(`./cli${import.meta.url.slice(-3)}`)));
  const effective = tuning
    ? {
        REPORT_DIR: tuning.reportDir,
        CONFIDENCE_TARGET: tuning.confidence.target,
        CONFIDENCE_ANSWER: tuning.confidence.answer,
        CHECK_TIMEOUT: tuning.checkTimeout,
        ACTION_TIMEOUT: tuning.actionTimeout,
        INTERACTION_TIMEOUT: tuning.interactionTimeout,
        MAX_TURNS: tuning.maxTurns,
      }
    : undefined;
  const flags = [
    env.DECISIUM_URL && `--url ${q(env.DECISIUM_URL)}`,
    env.DECISIUM_JUDGED === "1" && "--judged",
    env.DECISIUM_STRICT === "1" && "--strict",
    ...(
      [
        ["REPORT_DIR", "report-dir"],
        ["CONFIDENCE_TARGET", "confidence-target"],
        ["CONFIDENCE_ANSWER", "confidence-answer"],
        ["CHECK_TIMEOUT", "check-timeout"],
        ["ACTION_TIMEOUT", "action-timeout"],
        ["INTERACTION_TIMEOUT", "interaction-timeout"],
        ["MAX_TURNS", "max-turns"],
      ] as const
    ).map(([name, flag]) => {
      const value = effective?.[name] ?? env[`DECISIUM_${name}`];
      return value !== undefined && `--${flag} ${q(String(value))}`;
    }),
  ];
  return ["node", cli, ...target.map(q), ...flags].filter(Boolean).join(" ");
}

export default class DecisiumFormatter extends Formatter {
  static readonly documentation = "Decisium console output";

  constructor(options: IFormatterOptions) {
    super(options);
    const scenarios: { name: string; status: string }[] = [];
    const failures: (() => Omit<AgentFailure, "events">)[] = []; // built at the end: the Playwright trace is saved after the step
    // Warnings a Step leaves as an attachment: shown under the Step and gathered in a block at the end of the run.
    const notices = [
      {
        prefix: POSITIONAL,
        line: "told apart by position only",
        title: "Told apart by position only",
        hint: POSITIONAL_HINT,
        steps: [] as string[],
      },
      { prefix: MARGINAL, line: "marginal pass", title: "Marginal passes", hint: MARGINAL_HINT, steps: [] as string[] },
      {
        prefix: REPAIR,
        line: "pass with a recording resolved again",
        title: "Passes with recordings resolved again",
        hint: process.env.DECISIUM_APPROVE === "1" ? REPAIR_APPROVED_HINT : REPAIR_HINT,
        steps: [] as string[],
      },
    ];
    const hookIds = new Map<string, string>(); // testRunHookStarted id -> hook definition id
    const hookFailures: string[] = []; // a failed BeforeAll/AfterAll (e.g. no TYPESAFE_API_KEY): cucumber runs no scenario
    const self = this;
    options.eventBroadcaster.on("envelope", (e: Envelope) => {
      if (e.testCaseStarted) {
        const { pickle } = this.eventDataCollector.getTestCaseAttempt(e.testCaseStarted.id);
        this.log(`\n${pickle.name}  (${process.env.DECISIUM_URL || urlFromTags(pickle.tags) || "no URL"})\n`);
      } else if (e.testStepFinished) {
        const { testCaseStartedId, testStepId, testStepResult: result } = e.testStepFinished;
        const { pickle, gherkinDocument, testCase, stepAttachments } =
          this.eventDataCollector.getTestCaseAttempt(testCaseStartedId);
        const step = pickle.steps.find(
          (s) => s.id === testCase.testSteps.find((t) => t.id === testStepId)?.pickleStepId,
        );
        const failed = result.status === Status.FAILED;
        const attachments = stepAttachments[testStepId] ?? [];
        if (!step) {
          // hook: a state Step that failed, or an infrastructure error (browser could not open, ...)
          if (!failed) return;
          const s = parseStateFailure(result.message ?? "");
          const r = s && parseOutcome(s.message);
          if (!s || !r) return this.log(`  Error: ${result.message ?? "hook failed"}`.replace(/\n/g, "\n  ") + "\n");
          this.log(`  ✗ ${KIND[s.kind]} (state ${s.state}): ${s.step}\n`);
          logOutcome(r);
          return failures.push(failure(s.at, s.kind, s.step, r, attachments, ["run", scenarioWhere()]));
        }
        if (result.status === Status.UNDEFINED) {
          // no Decisium step definitions loaded (a wrong "import" path)
          this.log(`  ? Step: ${step.text}\n  no step definition: is Decisium's steps file in "import"?\n`);
          return;
        }
        if (![Status.PASSED, Status.FAILED].includes(result.status)) return; // skipped after a failure
        const parsed = fromPickle(step);
        const { kind } = parsed;
        const label = readStep(parsed).label; // with its table or doc string
        const judged = attachments.some((a) => a.body.startsWith("JUDGED_PASSED"));
        this.log(`  ${failed ? "✗" : "✓"} ${KIND[kind]}: ${label}${judged ? "  (judged by Jev)" : ""}\n`);
        for (const n of notices) {
          const text = attachments.find((a) => a.body.startsWith(n.prefix))?.body.slice(n.prefix.length);
          if (!text) continue;
          this.log(`      ⚠ ${n.line}: ${text}\n`);
          n.steps.push(`⚠ ${pickle.name}\n  ${KIND[kind]}: ${label}\n  ${n.prefix.replace(/^\w+: /, "")}${text}`);
        }
        if (!failed) return;
        const r = parseOutcome(result.message ?? "");
        if (!r) return this.log(`      Error: ${result.message}`.replace(/\n/g, "\n      ") + "\n");
        logOutcome(r);
        const line =
          formatterHelpers.GherkinDocumentParser.getGherkinStepMap(gherkinDocument)[step.astNodeIds[0]]?.location.line;
        const cmdLine = env.DECISIUM_STEP === "1";
        failures.push(
          failure(
            cmdLine ? "command line" : `${pickle.uri}:${line}`,
            kind,
            label,
            r,
            attachments,
            cmdLine ? ["step", step.text] : ["run", scenarioWhere()],
          ),
        );

        function logOutcome(r: { outcome: string; reason: string }) {
          self.log(`      ${r.outcome}${r.reason ? `: ${r.reason}` : ""}`.replace(/\n/g, "\n      ") + "\n");
        }
        // The scenario's own line; for an Outline, its Examples row (the last AST node).
        function scenarioWhere() {
          const at =
            formatterHelpers.GherkinDocumentParser.getGherkinScenarioLocationMap(gherkinDocument)[
              pickle.astNodeIds.at(-1)!
            ];
          return `${pickle.uri}:${at?.line}`;
        }
        function failure(
          where: string,
          kind: StepKind,
          label: string,
          r: { outcome: string; reason: string },
          attachments: { mediaType: string; fileName?: string }[],
          args: string[],
        ) {
          const screenshot = attachments.findLast((a) => a.mediaType === "image/png")?.fileName;
          return (): Omit<AgentFailure, "events"> => {
            const trace = screenshot && join(dirname(screenshot), "playwright-trace.zip");
            const ui = screenshot && join(dirname(screenshot), "ui.txt");
            const noTrace = screenshot && join(dirname(screenshot), NO_TRACE);
            return {
              where,
              scenario: pickle.name,
              kind,
              step: label,
              ...r,
              screenshot,
              trace:
                trace && existsSync(trace)
                  ? trace
                  : noTrace && existsSync(noTrace)
                    ? `not kept: ${readFileSync(noTrace, "utf8").trim()}`
                    : undefined,
              ui: ui && existsSync(ui) ? ui : undefined,
              rerun: rerun(
                args,
                screenshot
                  ? runEvents(dirname(dirname(screenshot))).find((e) => e.type === "run")?.settings
                  : undefined,
              ),
            };
          };
        }
      } else if (e.testCaseFinished && !e.testCaseFinished.willBeRetried) {
        const { pickle, worstTestStepResult } = this.eventDataCollector.getTestCaseAttempt(
          e.testCaseFinished.testCaseStartedId,
        );
        scenarios.push({ name: pickle.name, status: worstTestStepResult.status });
      } else if (e.testRunHookStarted) {
        hookIds.set(e.testRunHookStarted.id, e.testRunHookStarted.hookId);
      } else if (e.testRunHookFinished?.result.status === Status.FAILED) {
        const before = this.supportCodeLibrary.beforeTestRunHookDefinitions.some(
          (h) => h.id === hookIds.get(e.testRunHookFinished!.testRunHookStartedId),
        );
        const { message, exception } = e.testRunHookFinished.result;
        hookFailures.push(
          `✗ ${before ? "BeforeAll" : "AfterAll"} hook failed\n  ${(exception?.message ?? message ?? "").split("\n")[0]}`,
        );
      } else if (e.testRunFinished) {
        if (hookFailures.length) this.log(`\n${hookFailures.join("\n")}\n`);
        const failed = failures.map((f) => f());
        if (failed.length)
          this.log(
            `\n${"─".repeat(60)}\nFailures\n\n${failed.map((f) => failureReport(f.where, f.scenario, f.kind, f.step, f, f.screenshot, f.trace)).join("\n\n")}\n`,
          );
        for (const n of notices)
          if (n.steps.length)
            this.log(`\n${"─".repeat(60)}\n${n.title}\n\n${n.steps.join("\n\n")}\n\nWhat to do: ${n.hint}\n`);
        if (!scenarios.length && hookFailures.length) return;
        const names = (keep: (s: string) => boolean) => scenarios.filter((s) => keep(s.status)).map((s) => s.name);
        const passed = names((s) => s === Status.PASSED).length;
        const failedNames = names((s) => s !== Status.PASSED && s !== Status.SKIPPED);
        const skippedNames = names((s) => s === Status.SKIPPED);
        const list = (label: string, n: string[]) => (n.length ? `; ${n.length} ${label}: ${n.join(", ")}` : "");
        this.log(
          `\n${passed}/${scenarios.length} scenarios passed${list("failed", failedNames)}${list("skipped", skippedNames)}\n`,
        );
        // The run directory: the CLI's, or (raw cucumber-js) the one the screenshots are in.
        const dirs = new Set(
          failed.map((f) => env.DECISIUM_RUN_DIR || (f.screenshot && dirname(dirname(f.screenshot)))),
        );
        for (const runDir of dirs) {
          if (!runDir || env.DECISIUM_NO_AGENT_REPORT === "1") continue;
          const events = runEvents(runDir);
          const local = failed.filter(
            (f) => env.DECISIUM_RUN_DIR || (f.screenshot && dirname(dirname(f.screenshot)) === runDir),
          );
          const path = join(runDir, "report.md");
          writeFileSync(
            path,
            agentReport(
              local.map((f) => ({ ...f, events: stepEvents(events, f.scenario, f.step) })),
              nonDefaultConfidence(events.find((e) => e.type === "run")?.settings),
            ),
          );
          this.log(`Agent report: ${path}\n`);
        }
      }
    });
  }
}

function runEvents(dir: string): TraceEvent[] {
  const path = join(dir, "trace.jsonl");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
}

/** "target 0.6, answer 0.85" when either differs from its default, for report.md. */
function nonDefaultConfidence(tuning: Settings = settings()): string | undefined {
  const { target, answer } = tuning.confidence;
  const d = DEFAULTS.confidence;
  return target !== d.target || answer !== d.answer ? `target ${target}, answer ${answer}` : undefined;
}
