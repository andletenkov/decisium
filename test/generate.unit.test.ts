import assert from "node:assert/strict";
import { test } from "node:test";
import { fill, newRunId } from "../src/generate.ts";

test("runId is substituted everywhere, without interpreting other text", () => {
  assert.equal(
    fill("Agent {{decisium.runId}} and {{decisium.runId}} {{runId}}", { "{{decisium.runId}}": "abc" }),
    "Agent abc and abc {{runId}}",
  );
  assert.equal(fill("Agent {{decisium.runId}}", {}), "Agent {{decisium.runId}}");
});

test("run ID fits the documented name within 40 characters", () => {
  const id = newRunId();
  assert.match(id, /^\d{22}$/);
  assert.ok(`Autotest agent ${id}`.length <= 40);
  assert.notEqual(id, newRunId());
});

test("runId survives the forms an app derives from a typed name (issue #179)", () => {
  const id = newRunId();
  const name = `Report ${id}`;
  const slug = (s: string, sep: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, sep);
  for (const derived of [name.toLowerCase(), name.toUpperCase(), slug(name, "-"), slug(name, "_")])
    assert.ok(derived.includes(id), derived);
});
