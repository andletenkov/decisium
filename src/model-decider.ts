import {
  choice,
  noul,
  type ChoiceQuestion,
  type DecisionProvider,
  type DecisionRequest,
  type Question,
  type DecisionResponse,
} from "./decision-provider.ts";
import { createProvider } from "./providers.ts";
import {
  AREA_MISSING,
  AREA_PAGE,
  ASSERTION_KINDS,
  ELEMENT_ROLES,
  NEGATED,
  SCOPED,
  capabilities,
  describeAction,
  PAGE,
  STATES,
  type Assessment,
  type Decider,
  type Intent,
  type Pick,
  type Prior,
  type ScenarioLines,
  type TurnAnswer,
} from "./decision.ts";
import type { Element, Observation } from "./observation.ts";
import { settings } from "./options.ts";
import { spans } from "./step.ts";

/** What answering each kind of browser dialog means, for Jev (task 0040). */
const DIALOG_ANSWERS = {
  accept: {
    confirm: "Click OK: `step` clearly asks for what `dialog` asks to confirm.",
    beforeunload: "Leave the page: `step` clearly intends to leave this page, even if changes are lost.",
  },
  dismiss: {
    confirm: "Click Cancel: `step` does not clearly ask for what `dialog` asks to confirm, or says to cancel.",
    beforeunload: "Stay on the page: `step` does not clearly intend to leave this page.",
    prompt: "Click Cancel: none of the other answers is what `step` asks to enter, or `step` says to cancel.",
  },
} as Record<string, Record<string, string>>;

const refs = (els: Element[]): Record<string, string> => Object.fromEntries(els.map((e) => [e.ref, e.line]));

/** Jev API limit: options per choice question. */
const MAX_CHOICES = 255;
const FINALISTS = 3; // kept from each batch

/**
 * Pages can offer more candidates than one question accepts (GitHub: 336 links and buttons). Ask in batches, keep each
 * batch's most likely candidates, repeat until they fit; the caller asks the real question over what is left, so the
 * confidence gate still reads one comparable distribution. `fixed` answers (none, scroll, ...) are in every batch.
 */
export async function narrow(
  candidates: Record<string, string>,
  fixed: Record<string, string>,
  ask: (criteria: Record<string, string>) => Promise<Pick>,
  max = MAX_CHOICES,
): Promise<Record<string, string>> {
  let left = Object.entries(candidates);
  const size = max - Object.keys(fixed).length;
  while (left.length > size) {
    const kept: [string, string][] = [];
    for (let i = 0; i < left.length; i += size) {
      const batch = left.slice(i, i + size);
      const { probabilities } = await ask({ ...Object.fromEntries(batch), ...fixed });
      const best = batch
        .map(([k]) => k)
        .sort((a, b) => (probabilities[b] ?? 0) - (probabilities[a] ?? 0))
        .slice(0, FINALISTS);
      kept.push(...batch.filter(([k]) => best.includes(k)));
    }
    left = kept;
  }
  return { ...Object.fromEntries(left), ...fixed };
}

/**
 * Jev rejects requests over its token limit (`max_tokens_exceeded`): measured between 115k and 117k characters of
 * Wikipedia snapshot in one request. `ui` stays under this budget so 255 choices still fit next to it (task 0021).
 */
export const UI_BUDGET = 80_000;
const SECTION = 8_000; // a page over budget is read in sections of about this size

/**
 * A `ui` over budget, reduced to the sections that matter for `step`. Sections are cut at lines and carry their
 * ancestor lines (so a list item keeps its list); narrow() keeps the likeliest ones per batch until they fit, so every
 * question of the Turn reads one reduced `ui` and their probabilities stay comparable.
 */
export async function reduceUi(
  ui: string,
  ask: (sections: Record<string, string>) => Promise<Pick>,
  budget = UI_BUDGET,
  section = SECTION,
): Promise<string> {
  if (ui.length <= budget) return ui;
  const lines = ui.split("\n");
  const indent = (l: string) => /^\s*/.exec(l)![0].length;
  const parts: number[][] = [];
  const open: number[] = []; // ancestors of the current line, by indentation
  let part: number[] = [],
    size = 0;
  lines.forEach((l, i) => {
    while (open.length && indent(lines[open.at(-1)!]) >= indent(l)) open.pop();
    if (size + l.length > section && part.length) {
      parts.push(part);
      part = [...open];
      size = open.reduce((n, a) => n + lines[a].length + 1, 0);
    }
    part.push(i);
    size += l.length + 1;
    open.push(i);
  });
  parts.push(part);
  const text = (p: number[]) => p.map((i) => lines[i]).join("\n");
  const kept = await narrow(
    Object.fromEntries(parts.map((p, i) => [`s${i}`, text(p)])),
    {},
    ask,
    Math.floor(budget / (section * 1.5)),
  );
  const keep = new Set(Object.keys(kept).flatMap((k) => parts[Number(k.slice(1))]));
  return lines.filter((_, i) => keep.has(i)).join("\n");
}

const YES_NO = { yes: "Yes.", no: "No." }; // noul stayed 0.6-0.7 on clear yeses (bench-intent); a 2-way choice does not
const INTENT_KEYS = [
  ..."Escape Tab Enter Backspace Delete Home End PageUp PageDown ArrowUp ArrowDown ArrowLeft ArrowRight Space".split(
    " ",
  ),
  ..."Control+A Control+C Control+V Control+K Control+Z Meta+K Shift+Tab".split(" "),
];
const NAVIGATIONS = {
  none: "None of these: `step` is not only a browser navigation.",
  BACK: "Go back in the browser history.",
  FORWARD: "Go forward in the browser history.",
  RELOAD: "Reload the page.",
  GOTO: "Go to a URL or path that `step` gives.",
  CLOSE_TAB: "Close the current browser tab.",
  SWITCH_TAB: "Switch to the previous browser tab.",
};
/** A confident answer, else undefined (gated like checks: 0.8 / 0.3 by default). */
const sure = (p: Pick, top = settings().confidence.answer) => {
  const [a = 0, b = 0] = Object.values(p.probabilities).sort((x, y) => y - x);
  return a >= top && a - b >= 0.3 ? p.choice : undefined;
};
const yes = (p: Pick, top?: number) => (sure(p, top) === undefined ? undefined : p.choice === "yes");

/** Live Jev requests of this process and their tokens; cassette replays cost nothing and are not counted. */
export const modelUsage = { calls: 0, inputTokens: 0, outputTokens: 0, unavailable: 0 };

/** Every question sends the Step text as-is, so a value quoted in a Step (a password included) reaches the API. */
export class ModelDecider implements Decider {
  private provider?: DecisionProvider;
  constructor(provider?: DecisionProvider) {
    this.provider = provider;
  }
  readonly decisions: Omit<DecisionResponse<Record<string, Question>>, "answers">[] = [];
  #reduced = new WeakMap<Observation, Map<string, Promise<string>>>(); // per Observation and Step: asked once per Turn

  /** `ui` for `step` on this Observation, reduced to the sections that matter when the page is over budget. */
  #ui(obs: Observation, about: "step" | "check", step: string): Promise<string> {
    const byStep = this.#reduced.get(obs) ?? new Map<string, Promise<string>>();
    this.#reduced.set(obs, byStep);
    if (!byStep.has(step))
      byStep.set(
        step,
        reduceUi(obs.text, async (sections) => {
          const res = await this.#ask({
            state: { [about]: step, ...sections },
            questions: {
              pick: choice(
                `Which of these sections of the page holds what \`${about}\` needs?`,
                Object.fromEntries(Object.keys(sections).map((k) => [k, `section \`${k}\``])),
              ),
            },
          });
          return res.answers.pick;
        }),
      );
    return byStep.get(step)!;
  }

  async #ask<Q extends Record<string, Question>>(request: DecisionRequest<Q>) {
    const res = await (this.provider ??= createProvider()).decide(request, { timeoutMs: settings().decisionTimeout });
    modelUsage.calls++;
    modelUsage.inputTokens += res.usage?.inputTokens ?? 0;
    modelUsage.outputTokens += res.usage?.outputTokens ?? 0;
    if (res.usage?.inputTokens == null || res.usage.outputTokens == null) modelUsage.unavailable++;
    this.decisions.push({ provenance: res.provenance, usage: res.usage });
    return res;
  }

  /** One choice question over `criteria`, for narrow(). */
  #choose(state: Record<string, string | string[]>, question: string) {
    return async (criteria: Record<string, string>): Promise<Pick> =>
      (await this.#ask({ state, questions: { pick: choice(question, criteria) } })).answers.pick;
  }

  async turn(
    step: string,
    obs: Observation,
    recent: string[],
    attempt = false,
    keys: string[] = [],
    prior?: Prior,
  ): Promise<TurnAnswer> {
    const state = {
      step,
      ui: await this.#ui(obs, "step", step),
      actions_taken_for_step: recent.length ? recent : "none yet",
      // A replay miss (issue #135): the element this Turn acted on when recorded, and why it no longer matches.
      ...(prior ? { recorded_target: `${prior.binding}; now: ${prior.why}` } : {}),
    };
    // A drag names two elements; once every text is a target (issue #153) Jev picked the drop one up ("Done" 0.54).
    const question =
      "Which element in `ui` should be interacted with next to accomplish `step`? For a drag: the element to pick up, not the one to drop it onto.";
    const page = `page "${obs.readable.find((e) => e.ref === "title")?.value ?? ""}": the page itself (scroll it, wait, history, tabs, keys)`;
    const targets = await narrow(
      refs(obs.elements),
      { none: "No element on screen helps accomplish `step`.", [PAGE]: page },
      this.#choose(state, question),
    );
    // Every action some target offers; code keeps the chosen target's own (task 0065, ADR 0005).
    const actions = [
      ...new Set([PAGE as typeof PAGE | Element, ...obs.elements].flatMap((t) => capabilities(t, obs, keys))),
    ];
    const res = await this.#ask({
      state,
      questions: {
        done: attempt
          ? noul(
              "Given `actions_taken_for_step`, has the user performed every action `step` asks for, regardless of whether the app accepted it?",
            )
          : // What is left of the Step, not how the page looks: a stale error beside filled fields kept "shows
            // accomplished" at 0.44 (SauceDemo checkout). Performed is known (Playwright's actionability checks, the
            // typed-value check); whether it worked is for the checks. No visible change is not evidence of failure: a
            // theme switch changes no accessibility node. On 370 labelled corpus Turns at the 0.8 bar: 137/160 done
            // Turns recognised instead of 99, false done 5/210 instead of 2 (2 of them extra clicks the old question made).
            noul(
              "Given `actions_taken_for_step`, has every action `step` asks for been performed, so that nothing of `step` is left to do?",
            ),
        target: choice(question, targets),
        // Same request as target: one call per Turn (task 0065: as accurate as asking after the target, half the time).
        action: choice(
          "How should the element chosen to interact with next be used to accomplish `step`?",
          Object.fromEntries(actions.map((a) => [a, describeAction(a)])),
        ),
        // Where the Step ends, read before acting (issue #184): after acting, the page may show no effect, or show the
        // next Step's control as work left.
        last: choice(
          "Given `actions_taken_for_step` and `ui` as it is now, how many interactions with `ui` are left to complete `step`?",
          {
            none: "None: every action `step` asks for has been performed.",
            one: "Exactly one: `step` names it, and it acts on an element already shown in `ui` (not one a list, menu or popup has yet to show).",
            more: "More than one, or unclear: `step` states a goal without naming each action, or what it names must first be opened, revealed or reached.",
          },
        ),
      },
    });
    return {
      done: res.answers.done.noul,
      target: res.answers.target,
      action: res.answers.action,
      last: res.answers.last.probabilities.one ?? 0,
    };
  }

  async owner(
    step: string,
    obs: Observation,
    recent: string[],
    next: Element,
    how: string,
    scenario: ScenarioLines,
  ): Promise<Pick> {
    // Asked over the lines, not "this Step or not": naming the line the element serves is what separates them
    // (scripts/bench-owner.ts). Folded to this/other so a recording does not depend on line numbers.
    // Position in each answer: two lines with the same text (a wizard's `I click "Next"` twice) are still two answers.
    const lines = Object.fromEntries(
      scenario.lines.map((s, i) => [
        `line ${i + 1}`,
        `line ${i + 1}${i === scenario.index ? " (this Step)" : ""}: ${s}`,
      ]),
    );
    const res = await this.#ask({
      state: {
        scenario: scenario.lines.map((s, i) => (i === scenario.index ? `>> ${s}` : s)),
        step,
        actions_taken_for_step: recent,
        ui: await this.#ui(obs, "step", step),
        next_element: next.line,
        // The action too: Enter in the field just typed into is not typing it again (TodoMVC, GitHub search).
        next_action: describeAction(how),
      },
      questions: {
        owner: choice(
          "`step` is the line of `scenario` marked `>>`; it has performed `actions_taken_for_step`. Which line of `scenario` asks for doing `next_action` on `next_element` now?",
          lines,
        ),
      },
    });
    const own = res.answers.owner.probabilities[`line ${scenario.index + 1}`] ?? 0;
    return { choice: own < 0.5 ? "other" : "this", probabilities: { this: own, other: 1 - own } };
  }

  async drop(step: string, obs: Observation, source: Element): Promise<Pick> {
    const state = { step, ui: await this.#ui(obs, "step", step), dragged: source.line };
    const question =
      "`dragged` is being dragged with the mouse to accomplish `step`. Onto which element in `ui` should it be dropped?";
    const among = [...new Set([...obs.readable, ...obs.areas])].filter((e) => e !== source);
    const targets = await narrow(
      refs(among),
      { none: "No element in `ui` is where `step` says to drop it." },
      this.#choose(state, question),
    );
    return (await this.#ask({ state, questions: { target: choice(question, targets) } })).answers.target;
  }

  async failure(step: string, obs: Observation, failed: string[]): Promise<Pick> {
    const state = { step, ui: await this.#ui(obs, "step", step), failed_requests: failed };
    const question =
      "`step` cannot be done on this page (`ui`). Which of `failed_requests` was for what `step` needs, so its failure explains why the page lacks it?";
    const criteria: Record<string, string> = Object.fromEntries(failed.map((f, i) => [`r${i}`, f]));
    criteria.none =
      "None: every failed request is unrelated to `step` (e.g. analytics, tracking, an availability probe).";
    return (await this.#ask({ state, questions: { request: choice(question, criteria) } })).answers.request;
  }

  async recall(step: string, earlier: Record<string, string>): Promise<Pick> {
    const values = Object.keys(earlier);
    const criteria: Record<string, string> = Object.fromEntries(
      values.map((v, i) => [`v${i}`, `"${v}", from the earlier step: ${earlier[v]}`]),
    );
    criteria.none = "`check` does not refer to any of these values.";
    const res = await this.#ask({
      state: { check: step },
      questions: {
        value: choice(
          '`check` quotes no value. Which value from an earlier step of the same test does it refer to (e.g. "the campaign" meaning the campaign named earlier)?',
          criteria,
        ),
      },
    });
    const a: Pick = res.answers.value;
    const name = (k: string) => (k === "none" ? k : (values[Number(k.slice(1))] ?? k));
    return {
      choice: name(a.choice),
      probabilities: Object.fromEntries(Object.entries(a.probabilities).map(([k, p]) => [name(k), p])),
    };
  }

  async dialog(step: string, obs: Observation, answers: string[]): Promise<Pick> {
    const { type, message } = obs.dialog!;
    const criteria = Object.fromEntries(
      answers.map((a, i) =>
        a === "accept" || a === "dismiss" ? [a, DIALOG_ANSWERS[a][type]] : [`v${i}`, `Enter "${a}" and click OK.`],
      ),
    );
    const res = await this.#ask({
      state: { step, dialog: message },
      questions: {
        answer: choice(
          `A browser ${type === "beforeunload" ? '"Leave site?"' : type} dialog is open, saying \`dialog\`. How should it be answered to accomplish \`step\`?`,
          criteria,
        ),
      },
    });
    const a: Pick = res.answers.answer;
    const name = (k: string) => (/^v\d+$/.test(k) ? answers[Number(k.slice(1))] : k);
    return {
      choice: name(a.choice),
      probabilities: Object.fromEntries(Object.entries(a.probabilities).map(([k, p]) => [name(k), p])),
    };
  }

  async value(step: string, obs: Observation, el: Element, candidates: string[]): Promise<Pick> {
    const state = { step, ui: await this.#ui(obs, "step", step), element: el.line };
    // A clicked element gets a value only to upload a file (task 0044): "entered into a button" read as nothing.
    const question =
      el.verb === "CLICK"
        ? "Which file should be uploaded with `element` to accomplish `step`?"
        : "Which value should be entered into `element` to accomplish `step`?";
    const criteria = await narrow(
      Object.fromEntries(candidates.map((c, i) => [`v${i}`, c])),
      { none: "None of these values is what `step` asks for." },
      this.#choose(state, question),
    );
    const res = await this.#ask({ state, questions: { value: choice(question, criteria) } });
    const a: Pick = res.answers.value;
    // Map label keys back to the values so traces and execution use real text.
    const name = (k: string) => (criteria[k] !== undefined && k !== "none" ? criteria[k] : k);
    return {
      choice: name(a.choice),
      probabilities: Object.fromEntries(Object.entries(a.probabilities).map(([k, p]) => [name(k), p])),
    };
  }

  /** One request, no page (issue #31): what the wording means, as the rules in step.ts would read it. */
  async intent(step: string, check: boolean): Promise<Intent> {
    const sp = spans(step);
    const value = choice(
      check
        ? "Which part of `step` is the exact text or value the page is expected to show?"
        : "Which words of `step` are free text the user types, selects or visits, as opposed to names of buttons, links, pages or fields?",
      {
        none: "None: `step` only names actions, controls, pages or fields.",
        ...Object.fromEntries(sp.map((s, i) => [`s${i}`, `"${s}"`])),
      },
    );
    const questions: Record<string, ChoiceQuestion> = check
      ? {
          value,
          exact: choice("Does `step` say a list must match exactly, with nothing else, or in a given order?", YES_NO),
        }
      : {
          value,
          attempt: choice(
            "Does `step` try something the app may refuse (a negative path), so it is done once performed, whether or not the app accepts it?",
            YES_NO,
          ),
          toggle: choice("If `step` sets a checkbox or switch, how should it end?", {
            on: "Turned on / checked.",
            off: "Turned off / unchecked.",
            na: "`step` sets no checkbox or switch.",
          }),
          navigation: choice("Is `step` only one of these browser navigations?", NAVIGATIONS),
          // Two questions: one choice over "none" + every key spread "none" thin ("I go back": none < 0.3).
          presses: choice("Does `step` press a keyboard key (not click a button)?", YES_NO),
          key: choice(
            "Which keyboard key does `step` press?",
            Object.fromEntries(INTENT_KEYS.map((k, i) => [`k${i}`, `The ${k} key.`])),
          ),
          pressOnly: choice("Is pressing keyboard keys all that `step` asks for?", YES_NO),
          clear: choice("Does `step` ask to empty a field, removing its text?", YES_NO),
        };
    const a = (await this.#ask({ state: { step }, questions })).answers;
    const out: Intent = {};
    const v = sure(a.value);
    if (v && v !== "none") out.value = sp[Number(v.slice(1))];
    if (check) {
      out.exact = yes(a.exact);
    } else {
      // Bench: a 0.95 gate still read `I enter "invalid" in Email` as an attempt (harmless: typing is done once typed)
      // and lost a real one, so attempts use the normal gate.
      out.attempt = yes(a.attempt);
      const t = sure(a.toggle);
      out.toggle = t === "on" ? true : t === "off" ? false : undefined;
      const n = sure(a.navigation);
      if (n && n !== "none") out.navigation = n as Intent["navigation"];
      const k = yes(a.presses) ? sure(a.key) : undefined;
      if (k) out.key = INTENT_KEYS[Number(k.slice(1))];
      out.pressOnly = yes(a.pressOnly);
      out.clear = yes(a.clear);
    }
    return Object.fromEntries(Object.entries(out).filter(([, x]) => x !== undefined)) as Intent;
  }

  /**
   * One request, no page: whether the check names the kind of element that shows its text, and which. Two questions, as
   * for keys: one choice over "none" + every role spreads "none" thin. Folded into one answer: "none" carries "no".
   */
  async role(step: string): Promise<Pick> {
    const a = (
      await this.#ask({
        state: { check: step },
        questions: {
          names: choice(
            'Read only the words of `check` outside its quotes: do they name the kind of element that shows the text (e.g. the "Winter Sale" heading, the "Save" button), not only a place to look in?',
            YES_NO,
          ),
          role: choice(
            "Which kind of element does `check` say shows the text (its ARIA role)?",
            Object.fromEntries(ELEMENT_ROLES.map((r) => [r, `A ${r}.`])),
          ),
        },
      })
    ).answers;
    const yesP = a.names.probabilities.yes ?? 0;
    const probabilities: Record<string, number> = { none: 1 - yesP };
    for (const [r, p] of Object.entries(a.role.probabilities)) probabilities[r] = p * yesP;
    const top = Object.entries(probabilities).sort((x, y) => y[1] - x[1])[0][0];
    return { choice: top, probabilities };
  }

  async assess(step: string, obs: Observation, judged: boolean): Promise<Assessment> {
    const state = { check: step, ui: await this.#ui(obs, "check", step) };
    // Judged (ADR 0001): the subject question becomes the evidence question over the same candidates, so this request is
    // the size of a normal one; the runner sends it as a second request, only for a check code cannot decide.
    const all = judged;
    const subjectQ = all
      ? "Which element in `ui` shows the text, value or state that decides whether `check` holds, regardless of whether it does?"
      : "Which element in `ui` is the one `check` is about, regardless of whether the check passes?";
    const areaQ =
      "Where does `check` say to look? Pick the element in `ui` that is that area (a list, table, section, dialog...), regardless of whether the check passes.";
    const [subjects, areas] = await Promise.all([
      narrow(
        refs(obs.readable),
        { none: all ? "No element in `ui` shows it." : "No element in `ui` is the one `check` is about." },
        this.#choose(state, subjectQ),
      ),
      narrow(
        refs(obs.areas),
        {
          [AREA_PAGE]: "`check` names no specific area; anywhere on the page counts.",
          [AREA_MISSING]: "`check` names a specific area, but no element in `ui` is that area.",
        },
        this.#choose(state, areaQ),
      ),
    ]);
    const res = await this.#ask({
      state,
      questions: {
        kind: choice("What kind of check is `check`?", ASSERTION_KINDS),
        negated: choice(
          "Read only the words of `check`, not `ui`: do they say that a text or value should NOT be shown?",
          NEGATED,
        ),
        // The words alone, like negation: an area answer spread over the screen must not scope a check that names none.
        scoped: choice("Read only the words of `check`, not `ui`: do they name a part of the page to look in?", SCOPED),
        subject: choice(subjectQ, subjects),
        state: choice("Which control state does `check` require?", STATES),
        area: choice(areaQ, areas),
        // A verdict on the whole check: asked only with --judged, for a check code cannot decide; code verifies it.
        ...(judged ? { satisfied: noul("Does `ui` satisfy `check`?") } : {}),
      },
    });
    const a = res.answers as typeof res.answers & { satisfied?: { noul: number } };
    return {
      kind: a.kind,
      negated: a.negated,
      subject: a.subject,
      area: a.area,
      scoped: a.scoped,
      state: a.state,
      judged: judged ? a.satisfied?.noul : undefined,
      ...(all ? { evidence: a.subject } : {}),
    };
  }
}
