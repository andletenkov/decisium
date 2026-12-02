import { randomBytes } from "node:crypto";

/** A random 72-bit identifier as 22 decimal digits, safe for names and URLs. */
// Digits only: an app that lowercases, uppercases or slugifies a typed name keeps the ID as is, so the cassette's
// exact templating still finds it.
export const newRunId = () =>
  BigInt(`0x${randomBytes(9).toString("hex")}`)
    .toString()
    .padStart(22, "0");

/** Substitute this run's ID; all other text is left untouched. */
export function fill(text: string, values: Record<string, string>): string {
  const id = values["{{decisium.runId}}"];
  return id === undefined ? text : text.replaceAll("{{decisium.runId}}", () => id);
}
