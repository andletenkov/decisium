// `decisium lint <file.feature>`: what each Step will be taken as, read without a browser or Jev (task 0031).
// Per Step: its kind, the quoted values Jev can pick from, the keys it presses, secret placeholders, and warnings for wordings that
// the docs mark as ones to avoid (docs/site/steps.md).
import { readFileSync } from "node:fs";
import { parseFeature } from "./feature.ts";
import { KIND } from "./report.ts";
import { tagProblems } from "./states.ts";
import { placeholder, readStep, type ParsedStep } from "./step.ts";

const SEE = "see https://andletenkov.github.io/decisium/steps.html";

/** Cookbook warnings for one Step. `before`: the scenario's earlier Steps. */
export function warnings(
  step: ParsedStep,
  before: ParsedStep[],
  env: Record<string, string | undefined> = process.env,
): string[] {
  const t = step.text;
  const read = readStep(step);
  const earlier = before.flatMap((s) => readStep(s).quoted).filter((v) => !placeholder(v));
  const { values } = read; // a check with a table returns before reading these
  const out: string[] = [];
  for (const name of new Set(read.placeholders.map((v) => placeholder(v)!))) {
    if (!env[name]) out.push(`$${name} is not set in this environment: the run stops before it starts (exit 2)`);
  }
  const secret = /\b(?:password|passcode|token|secret|api key)\b[^"“]*["“]([^"”]+)["”]/i.exec(t)?.[1];
  if (secret && !placeholder(secret) && step.kind !== "assertion") {
    out.push(
      `a literal value next to "password/token/secret" is sent to Jev and written to the cassette and logs; write "$NAME" and set it in the environment (${SEE}#rules)`,
    );
  }
  if (step.kind !== "assertion") {
    if (/\bsearch(es)? (for|the)\b/i.test(t) && !/\b(open|opens|submit|submits)\b/i.test(t)) {
      out.push(
        `"search for" runs a search but does not open a result, and a Step is done once every action it names has run: if this page shows results only on submit, add "and submit the search"; if they show as you type, typing is enough; to open a result, say "I open the "X" ... through the search" (${SEE}#rules)`,
      );
    }
    if (/^(I\s+)?(un)?(check|tick)\b/i.test(t) && /\b(and|then)\b|,/i.test(t))
      out.push(
        `checking a box is decided by code only when the Step does nothing else; split "and ..." into its own Step (${SEE}#actions)`,
      );
    for (const name of read.unknownKeys)
      out.push(
        `"${name}" is not a key name, so it is never pressed; use Escape, Tab, ArrowDown, PageDown, Home, F2, Esc, down arrow, Space, Ctrl+K... (${SEE}#actions)`,
      );
    // A key named without "press"/"hit" is read by Jev at run time (issue #31): no warning.
    if (
      /^(I\s+)?(accept|dismiss|cancel|answer|confirm)\s+(the\s+)?(alert|confirm|confirmation|prompt|browser dialog)\b/i.test(
        t,
      )
    )
      out.push(
        `a browser dialog is answered by the Step that opens it and dismissed when that Step ends, so this Step finds none open; say the intent in the Step that opens it ("I delete the note", "I start deleting the note but cancel") (${SEE}#actions)`,
      );
    if (step.table && read.header && step.table.length < 2)
      out.push(
        `an action's table with 3+ columns starts with its header row, so this one has no row to act on: AMBIGUOUS; add one row per entry under the header (${SEE}#tables-doc-strings-unique-values)`,
      );
    return out;
  }
  // Checks. A table is matched by code, row by row under its header; a header alone compares nothing.
  if (step.table) {
    if (read.header && step.table.length < 2)
      out.push(
        `a check's table with 2+ columns starts with its header row, so this one has no row to compare: UNVERIFIABLE; add a header row naming the page table's columns (${SEE}#tables-doc-strings-unique-values)`,
      );
    if (read.header && /\b(not|no longer|never)\b/i.test(t))
      out.push(
        `code can check that table rows are shown, not that they are absent: UNVERIFIABLE; check each row's absence in its own Step (${SEE}#tables-doc-strings-unique-values)`,
      );
    return out;
  }
  // Checks. A state check ("should be disabled") needs no quoted value.
  const state =
    /\bshould (?:not )?be (disabled|enabled|checked|unchecked|expanded|collapsed|selected|unselected|pressed|unpressed)\b/i.test(
      t,
    );
  const subjective =
    !values.length &&
    /\b(well|nicely|good|nice|tidy|clean|readable|beautiful|professional|properly|correctly|looks?)\b/i.test(t);
  if (!values.length && !state && !subjective) {
    out.push(
      earlier.length
        ? `quotes nothing: Jev must work out which earlier value it means (${[...new Set(earlier)].map((v) => `"${v}"`).join(", ")}); if it is unsure the check is UNVERIFIABLE, so quote the value when there are several (${SEE}#checks)`
        : `quotes nothing for code to compare: UNVERIFIABLE; quote the expected text or value (${SEE}#checks)`,
    );
  }
  // At most one quoted span names the element checked (its label, issue #169): without the page, lint cannot tell which.
  if (values.length > 1 && /\bshould (be|say|show|read|equal)\b(?! (shown|visible|displayed|listed))/i.test(t)) {
    out.push(
      `a value check compares exactly one quoted value; with ${values.length} it is UNVERIFIABLE${values.length === 2 ? " unless one is the label of the element it checks" : ""} (split it into one check per value) (${SEE}#checks)`,
    );
  }
  if (/\btitle\b/i.test(t) && !/\b(page|tab|browser|window) title\b/i.test(t)) {
    out.push(
      `"title" also names the browser tab's title, so Jev may be unsure which one you mean (AMBIGUOUS); say "heading" (${SEE}#checks)`,
    );
  }
  if (subjective) {
    out.push(
      `reads as subjective: code cannot compare it (UNVERIFIABLE) unless the run has --judged; quote something concrete (${SEE}#checks)`,
    );
  }
  const AREA =
    "(?:[\\w-]+ ){0,3}(?:list|calendar|table|results|menu|section|dialog|sidebar|panel|grid|cart|tab|form|header|footer|toolbar|campaigns)";
  // "... in the campaign list", or the area as subject: "the campaign list should contain ...".
  const area =
    new RegExp(`\\b(?:in|on|inside|within|among|under) (?:the |a )?(${AREA})\\b`, "i").exec(t) ??
    new RegExp(`^(?:the )?(${AREA}) should (?:not )?(?:contain|include|list|show)\\b`, "i").exec(t);
  // The cookbook's failing pattern: the last action opened something else (a campaign), and the check names an area
  // (the campaign list) that is therefore not on the screen.
  const lastAction = before.findLast((s) => s.kind !== "assertion")?.text ?? "";
  const noun = area?.[1].split(" ").at(-1) ?? "";
  if (area && /\bopen/i.test(lastAction) && !new RegExp(`\\b${noun}`, "i").test(lastAction))
    out.push(
      `looks only in "${area[1]}", but the Step before opened something else: if that area is not on the screen, the check is AMBIGUOUS; open it first (${SEE}#checks)`,
    );
  return out;
}

/** The explanation of one feature file, for people; `errors`: Scenarios that prove nothing (ADR 0002). */
export function lint(
  path: string,
  env: Record<string, string | undefined> = process.env,
): { text: string; errors: number } {
  const out = [path];
  let flagged = 0;
  let errors = 0;
  for (const s of parseFeature(readFileSync(path, "utf8"), path)) {
    out.push("", `  Scenario: ${s.name}${s.url ? `  (${s.url})` : ""}`);
    for (const problem of tagProblems(s)) {
      out.push(`${" ".repeat(7)}⚠ ${problem}`);
      flagged++;
    }
    const before: ParsedStep[] = [];
    for (const step of s.steps) {
      const read = readStep(step);
      const values =
        step.kind === "assertion"
          ? read.quoted
          : step.docString === undefined
            ? read.candidates
            : read.candidates.slice(0, -1);
      const secrets = [...new Set(read.placeholders)];
      out.push(`  ${String(step.line ?? "").padStart(4)}  ${KIND[step.kind].padEnd(7)} ${read.label}`);
      if (step.table && step.kind !== "assertion")
        for (const row of read.rows) out.push(`${" ".repeat(15)}row: ${row}`);
      const shown = values.filter((v) => !placeholder(v));
      if (shown.length)
        out.push(
          `${" ".repeat(15)}${step.kind === "assertion" ? "compares" : "values"}: ${shown.map((v) => `"${v}"`).join(", ")}`,
        );
      const { keys } = read;
      if (keys.length) out.push(`${" ".repeat(15)}keys: ${keys.join(", ")}`);
      if (secrets.length)
        out.push(`${" ".repeat(15)}secrets (from the environment, never sent to Jev): ${secrets.join(", ")}`);
      for (const w of warnings(step, before, env)) {
        out.push(`${" ".repeat(15)}⚠ ${w}`);
        flagged++;
      }
      before.push(step);
    }
    // An action judges no effect of its own (ADR 0002): only a check after it can fail the Scenario.
    const unchecked = s.steps.slice(s.steps.findLastIndex((st) => st.kind === "assertion") + 1);
    // A state definition is a precondition: the Scenario that uses it checks after it.
    if (s.tags.some((t) => t.startsWith("@state-def:"))) continue;
    if (unchecked.some((st) => st.kind === "action")) {
      out.push(
        `${" ".repeat(7)}✖ the Scenario ends with actions no check follows: add a Then that verifies their effect`,
      );
      errors++;
    } else if (unchecked.length) {
      out.push(
        `${" ".repeat(7)}⚠ the Scenario ends with an Attempt no check follows: add a Then that verifies the outcome`,
      );
      flagged++;
    }
  }
  const summary: string[] = [];
  if (errors) summary.push(`${errors} error${errors > 1 ? "s" : ""}.`);
  if (flagged) summary.push(`${flagged} warning${flagged > 1 ? "s" : ""}.`);
  out.push("", summary.join(" ") || "No warnings.");
  return { text: out.join("\n"), errors };
}
