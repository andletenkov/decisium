// Decisium's run options (task 0049): `worldParameters: { decisium: {...} }` in the cucumber configuration, so raw
// `npx cucumber-js` reads them too; DECISIUM_* env (which `decisium run` flags set) overrides them. The merged values
// are written back to DECISIUM_* env, which the hooks and the console formatter read.

export const TYPESAFE_MODEL = "jev-1.14.0";
export const OPENROUTER_MODEL = "typesafe/jev-1.14";

const ENV = {
  url: "URL",
  provider: "MODEL_PROVIDER",
  model: "MODEL",
  decisionTimeout: "DECISION_TIMEOUT",
  record: "RECORD",
  headed: "HEADED",
  judged: "JUDGED",
  judgeAll: "JUDGE_ALL",
  strict: "STRICT",
  verbose: "VERBOSE",
  debug: "DEBUG",
  agentReport: "NO_AGENT_REPORT",
  reportDir: "REPORT_DIR",
  checkTimeout: "CHECK_TIMEOUT",
  actionTimeout: "ACTION_TIMEOUT",
  interactionTimeout: "INTERACTION_TIMEOUT",
  maxTurns: "MAX_TURNS",
  states: "STATES", // glob of state definition files (issue 11), default **/*.state.feature
  "confidence.target": "CONFIDENCE_TARGET",
  "confidence.answer": "CONFIDENCE_ANSWER",
} as const;
const TEXT = ["url", "record", "reportDir", "states", "provider", "model"];
const BOOL = ["headed", "judged", "judgeAll", "strict", "verbose", "debug", "agentReport"];

/** Tuning values (issue 16): defaults, overridden by DECISIUM_* env (filled from worldParameters.decisium). */
export const DEFAULTS = {
  reportDir: "runs",
  provider: "typesafe",
  model: TYPESAFE_MODEL,
  decisionTimeout: 10_000,
  confidence: { target: 0.5, answer: 0.8 },
  checkTimeout: 5000,
  actionTimeout: 5000,
  interactionTimeout: 5000,
  maxTurns: 8,
};
export type Settings = typeof DEFAULTS;

/** The effective tuning values from DECISIUM_* env. Throws on a value out of range. */
export function settings(env: Record<string, string | undefined> = process.env): Settings {
  const num = (key: keyof typeof ENV, fallback: number, ok: (n: number) => boolean, what: string) => {
    const raw = env[`DECISIUM_${ENV[key]}`];
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!ok(n)) throw new Error(`${key} must be ${what}, got ${JSON.stringify(raw)}`);
    return n;
  };
  const prob = (n: number) => n > 0 && n <= 1;
  const ms = (n: number) => Number.isInteger(n) && n > 0;
  if (env.DECISIUM_REPORT_DIR !== undefined && !env.DECISIUM_REPORT_DIR.trim())
    throw new Error("reportDir must be a non-empty string");
  const provider = env.DECISIUM_MODEL_PROVIDER ?? DEFAULTS.provider;
  if (!["typesafe", "openrouter"].includes(provider)) throw new Error("provider must be typesafe or openrouter");
  if (env.DECISIUM_JUDGED === "1" && env.DECISIUM_JUDGE_ALL === "1")
    throw new Error("judged and judgeAll are exclusive: judgeAll includes judged");
  if (env.DECISIUM_MODEL !== undefined && !env.DECISIUM_MODEL.trim())
    throw new Error("model must be a non-empty string");
  return {
    provider,
    model: env.DECISIUM_MODEL ?? (provider === "typesafe" ? DEFAULTS.model : OPENROUTER_MODEL),
    decisionTimeout: num("decisionTimeout", DEFAULTS.decisionTimeout, ms, "a positive whole number of ms"),
    reportDir: env.DECISIUM_REPORT_DIR ?? DEFAULTS.reportDir,
    confidence: {
      target: num("confidence.target", DEFAULTS.confidence.target, prob, "a number in (0, 1]"),
      answer: num("confidence.answer", DEFAULTS.confidence.answer, prob, "a number in (0, 1]"),
    },
    checkTimeout: num("checkTimeout", DEFAULTS.checkTimeout, ms, "a positive whole number of ms"),
    actionTimeout: num("actionTimeout", DEFAULTS.actionTimeout, ms, "a positive whole number of ms"),
    interactionTimeout: num("interactionTimeout", DEFAULTS.interactionTimeout, ms, "a positive whole number of ms"),
    maxTurns: num(
      "maxTurns",
      DEFAULTS.maxTurns,
      (n) => Number.isInteger(n) && n >= 1 && n <= 20,
      "a whole number 1-20",
    ),
  };
}

/** Warnings for settings that let a wrong reading pass; print once per run. */
export function settingWarnings(s: Settings): string[] {
  const { answer } = s.confidence;
  return answer < 0.6
    ? [
        `Warning: confidence.answer ${answer} is below 0.6: checks, typed values and dialog answers will accept less certain answers, so a wrong reading can pass. Prefer rewording the Step.`,
      ]
    : [];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Fills each DECISIUM_* variable that is not set from `worldParameters.decisium`, then validates the result.
 * Throws on an unknown key, a wrong type or a value out of range. Returns the effective settings.
 */
export function applyOptions(params: unknown, env: Record<string, string | undefined> = process.env): Settings {
  if (params !== undefined && !isObject(params)) throw new Error("worldParameters.decisium must be an object");
  const { confidence, ...rest } = (params ?? {}) as Record<string, unknown>;
  if (confidence !== undefined && !isObject(confidence))
    throw new Error("worldParameters.decisium.confidence must be an object (target, answer)");
  for (const key of Object.keys(rest))
    if (key.includes(".")) throw new Error(`worldParameters.decisium.${key} is not an option`);
  const flat = {
    ...rest,
    ...Object.fromEntries(Object.entries(confidence ?? {}).map(([k, v]) => [`confidence.${k}`, v])),
  };
  for (const [key, value] of Object.entries(flat)) {
    const name = ENV[key as keyof typeof ENV];
    if (!Object.hasOwn(ENV, key))
      throw new Error(`worldParameters.decisium.${key} is not an option (${Object.keys(ENV).join(", ")})`);
    const type = TEXT.includes(key) ? "string" : BOOL.includes(key) ? "boolean" : "number";
    if (typeof value !== type || (type === "string" && !value))
      throw new Error(`worldParameters.decisium.${key} must be a ${type === "string" ? "non-empty string" : type}`);
    if (type === "number" || key === "reportDir") settings({ [`DECISIUM_${name}`]: String(value) });
    if (env[`DECISIUM_${name}`] !== undefined) continue; // env (or a flag) wins
    env[`DECISIUM_${name}`] = type !== "boolean" ? String(value) : (key === "agentReport" ? !value : value) ? "1" : "0";
  }
  return settings(env);
}

/**
 * Whether our console formatter takes stdout. Only one formatter may write there: a format entry with no path claims it,
 * else cucumber's default `progress` would. `stdout` is cucumber's resolved stdout formatter.
 */
export const ourStdout = (format: unknown[], stdout: string) => stdout === "progress" && !format.includes("progress");
