# Test suite

Playwright is the runner of every level: `unit`, `api` and `e2e` projects, specs organised by feature
under `tests/features/<feature>/<name>.<unit|api|e2e>.spec.ts`. The judged agent simulations are not kept in
this repository, so a bare `npm test` can never spend plan quota on them (AGENTS.md, "Scenario simulations").

| Suffix | What | Needs |
|---|---|---|
| `*.unit.spec.ts` | pure functions | a `.env` (some import `#config`), no server |
| `*.api.spec.ts` | the API over HTTP and its socket | the dev env up; the `state-setup` project checks it and takes the stateful lock |
| `*.e2e.spec.ts` | the UI in Chromium | the dev env up; `e2e-warmup` visits the main routes once first, so a cold vite does not spend a test's timeout transforming them |

api and e2e tests share the dev database, so they run on one worker, and one run at a time
(`tests/support/stateful-lock.ts`, AGENTS.md "One stateful run at a time").

## Two levels: the @smoke set and the full suite

The suite follows the gate model shared by the Data Fair services: lint on commit; on push,
`dev/pre-push.sh` runs the type check, all unit tests, the `@smoke` api/e2e set and the api/e2e spec files
changed since `origin/main`; pull requests and release tags run the whole gate in CI. What is specific here:

- `commits.yml` (on push to a branch) only builds the docker image and deploys to staging, no quality checks.
- In `reuse-quality.yml` (pull requests, release tags) the unit tests run in the static job, api and e2e
  in two parallel jobs, with every optional container started.
- `npm run quality` runs the whole gate locally.
- No nightly run: every pull request and release already runs the full suite.

### The smoke set

Tests tagged `@smoke` (`test('…', { tag: '@smoke' }, async …)`) here: settings and the model catalog,
a chat turn over the socket and a page tool, the session exchange of an autonomous agent's identity and
its MCP servers, a task run, the quota refusal, the chat UI on its main surfaces and the review page.
Every run writes the per-test durations to `dev/logs/test-timings.json`. Run it alone with
`npm run test-smoke`.

## Optional services

The core containers (nginx, simple-directory, mongo) always run. Each optional one has a compose
profile named after itself, and the API's config leaves it out when its port variable is empty (today:
`events`, `EVENTS_PORT`; `npm run dev` blanks it when its container is not running). A test that needs one skips when it is down
(`tests/support/optional-services.ts`), so the default local env and the smoke set only need the core,
while CI starts every profile and runs them all. To work on an integration locally:
`npm run dev-deps -- --profile events`, then restart `npm run dev`.

## On a failure

Traces are kept for failed tests only: `npx playwright show-trace test-results/<test>/trace.zip`. In CI
a failed job uploads `test-results/` and `dev/logs/` (the API's, UI's and MCP server's output) as an
artifact, and prints the containers' logs.
