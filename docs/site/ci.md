# CI

Record locally, commit the cassettes, replay in CI with `--record none`: no model calls while the recordings fit, the
same result every run. Without an API key that is all it does; with one, a Step whose recording no longer fits heals
live instead of failing.

```yaml
# .github/workflows/e2e.yml
name: e2e
on: [push, pull_request]
jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx decisium install --with-deps
      - run: npx decisium run features/*.feature --record none --parallel auto --format junit:reports/junit.xml
      - if: failure()
        uses: actions/upload-artifact@v4
        with: { name: decisium-runs, path: runs/ }
```

CI with no backend: tag the Scenarios `@replay-network:<glob>` and commit their recordings, so `--record none` serves
the backend's answers too ([Network replay](advanced.html#network-replay)).

`runs/` holds the screenshots, Playwright trace and `report.md` of every failed scenario.

## One set of features, several environments

`--url` (or `DECISIUM_URL`) overrides `@url:`, so features written without `@url:` run against any environment:

```yaml
jobs:
  e2e:
    strategy:
      matrix:
        env: [dev, staging]
    steps:
      # ...checkout, setup-node, install as above
      - run: npx decisium run features/*.feature --record none --url ${{ vars[format('URL_{0}', matrix.env)] }}
        env:
          USERNAME: ${{ secrets[format('USERNAME_{0}', matrix.env)] }}   # "$USERNAME" in a Step
```

Cassettes record which element a Step meant, not the environment, so one cassette serves environments whose pages match.
If an environment's UI differs, those Steps heal live (with a key) or fail as `UI_CHANGED` (without one).

## When the UI changes

With a key in CI, the changed Steps heal and the summary counts them (`1 healed`). Add `--approve` so each passing
scenario writes its healed recordings to the cassette (a failed one keeps its old ones), then upload or commit the
cassette, so the next run replays for free. Without a key, CI fails as `UI_CHANGED`; re-record locally and
commit the cassette:

```sh
decisium run features/campaign.feature --record new
```

With `--judged`, a check code cannot decide asks Jev on every run: its verdict is never stored in the cassette. CI
then needs a key for those checks, and they cost a model call each run.

Optional, to collapse cassette diffs on GitHub: add `*.cassette.json linguist-generated=true` to `.gitattributes`.

## Pin an ambiguous target

When an action fails as `AMBIGUOUS`, the report lists the candidates, each with a ready pin command. Check the
screenshot, run the right one, replay:

```sh
decisium pin features/campaign.feature:12 2
decisium run features/campaign.feature --record none
```

Works for single-action Steps such as `I click the "Save" button` or `I type "Ada" into the "Name" field`.

## Docker

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" ghcr.io/andletenkov/decisium:<version> \
  run features/*.feature --record none
```

Chromium is preinstalled. Use the version that recorded your cassettes; pass `-e TYPESAFE_API_KEY` to record.
