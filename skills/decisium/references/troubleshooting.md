# Troubleshooting

## A Step fails sometimes, passes other times

A live run asks Jev every time, so a Step whose wording is borderline can end differently from run to run.

1. **Replay in CI.** Record once, check the outcomes, commit the cassettes and run CI with `--record none`: every Step
   replays what it resolved to, with the same outcome every run. Live variation only matters while recording. See
   [Record and replay](record-replay.md).
2. **Read the reason, then reword.** An `AMBIGUOUS` reason names what the Step could mean. Quote the one you mean:
   `I leave for the search page` can mean two links; `I leave by the "Search page" link` cannot. When it is unclear
   *how* (a Search button or Enter), say how: `… and press Enter`. If the reported Resolution is correct and completes
   the action Step, [pin its candidate](record-replay.md#pin-an-ambiguous-target) and replay without a key or rewording.
3. **Keep together what the page cannot do separately.** If a filter only applies when Search is clicked,
   `I filter the users by role "Admin"` clicks it; a following `I search` has nothing left to do.
4. **`AMBIGUOUS: Jev chose … which is not "…"`** after a Step that already did the task: the Step before it finished
   the job (`I publish the post` confirmed the dialog), so `I confirm with "Publish now"` only finds a lookalike.
   Merge them: `I publish the post, confirming with "Publish now"`.
5. **Still unstable: a [client step](https://andletenkov.github.io/decisium/advanced.html#client-steps).** Code can use any Playwright locator. Each one marks a gap
   worth reporting.

## "step definitions are loaded twice" / "No scenario ran from …"

`decisium run` adds its own step definitions, so a `cucumber.{mjs,ts,json}` that also imports them (from a different
path, e.g. from source) loads them twice: drop that import from the configuration, or run raw `npx cucumber-js`, which
uses the configuration alone. `No scenario ran from <file>` means the named features yielded nothing — a tag
expression or profile filtered them out, or `file.feature:<line>` points at no scenario. Both exit 2, never 0.

## What an outcome means and what to do

| Outcome | Usually | Do |
|---|---|---|
| `ASSERTION_FAILED` | The app is wrong. | Check the app, not the Step. |
| `AMBIGUOUS` | The Step could mean more than one thing. | Name the element or area; quote its label, or pin a reported action-target Resolution. |
| `UNVERIFIABLE` | The check quotes nothing to compare, or its evidence never arrived: the area or subject it names is not on the screen, or the area was still loading. | Quote the expected value or text; name an area as the page shows it; check what the loaded page shows first. |
| absence `UNVERIFIABLE`: "a request is in flight" | The last action started a request that never ends (a long poll, a live feed), so the page never proves the text is gone. | Check what replaces the text (`"X" should appear`), or check the absence before the action that opens the feed. |
| `BLOCKED` | The task cannot be done on this page. | Check the start URL and the Steps before it; a hover menu needs "hover". |
| `ELEMENT_NOT_FOUND` | Nothing matches what the Step names. | Use the page's own label. |
| `APP_ERROR` | The Step was blocked, and Jev tied it to a request that answered 5xx; the reason names the request and the outcome it replaces. | Fix the backend; rerun if intermittent. To test an expected error, check for its message. |
| `RATE_LIMITED` | The Step was blocked, and Jev tied it to a request that answered 429. | Run fewer scenarios in parallel, or raise the test environment's limit. |
| `NETWORK_ERROR` | The Step was blocked, and Jev tied it to a request that got no response. | Check the app and its API are reachable from the test machine. |
| `ACTION_FAILED` | The action ran but did not take effect (e.g. a field rejected the value). | Check the value's format; for dates use ISO. |
| `STEP_TIMEOUT` | The Step did not finish in its allowed actions. | Split it into smaller tasks, or raise `maxTurns` for a long flow. |
| `UI_CHANGED` | A replayed Step no longer matches the page, and no model key was given; or, with a key, the quoted row or card a recorded action acted in is gone. | No key: provide one (the Step heals) or rerun with `--record new`. A gone row or card: inspect the UI; if the change is intended, `--record all`. |
| `PAGE_TOO_LARGE` | The page is over the model's size limit. | Test a narrower page or state. |
| marginal pass | Passed, but the model was barely sure. | Make the Step more specific; do not lower `confidence.answer`. |
| check fails on a slow page | The expected state came after the check gave up. | Raise `checkTimeout` (and `actionTimeout` if actions finish too early). |
| click fails with `Timeout …ms exceeded` on a slow navigation (e.g. login redirect) | The click waits for the navigation it starts, and gave up first. | Raise `interactionTimeout` (`--interaction-timeout`). |

A failed Step's reason ends with the page's failed requests (`Failed requests since the page loaded: GET … -> 500`):
read them before rewording a Step. Other 4xx never change an outcome, and checks keep theirs, so an expected error
page is tested with a check for its message.

Run `decisium lint` on the feature: it flags many of these wordings before you run.

## Why not selectors

Selectors tie a test to markup, skip the model, and do not help with the most common failure: deciding when a Step is
done. Quote what the page shows instead.
