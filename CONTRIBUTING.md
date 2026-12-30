# Contributing

Tiny Transit is a personal project. Issues and small pull requests are
welcome; for anything bigger, open an issue first so we can agree on it
before you spend the time.

## Running it

Node 26 (`.nvmrc`). No 511 token is needed for most work: the page replays
recorded data.

```bash
npm ci
npm run dev           # the page; add ?fixture=1 for recorded real data
npm run typecheck
npm test
npm run e2e           # Playwright mobile tests
```

The iPhone app is in `ios/`; see [`ios/README.md`](ios/README.md).

## Pull requests

- PR titles follow [Conventional Commits](https://www.conventionalcommits.org/):
  `type(scope): summary`, for example `fix(web): keep the sheet above the
  keyboard`. Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`,
  `build`, `ci`, `chore`, `revert`. Scopes: `shared`, `worker`, `web`,
  `tools`, `art`, `ios`. PRs are squash-merged, so the title becomes the
  commit, and a check enforces it.
- Typecheck, tests and the mobile tests must pass. CI runs them on every PR.
- Any visible change needs before and after screenshots in the PR description
  (same view and crop, phone width at least). The PR template has a table for
  them; write "No visible change" otherwise.
- `shared/src/contract.ts` is the data contract between the Worker, the page
  and the iPhone app. Changes to it need an issue first.
- Don't add third-party imagery or data. If a change needs new data, say
  where it comes from and under what terms, and list it in
  [`NOTICE.md`](NOTICE.md).

You own your contribution. By opening a pull request you license it to the
project's owner under the [MIT License](https://opensource.org/license/mit),
so it can be used in Tiny Transit, including in anything sold. Your copyright
notice goes in [NOTICE.md](NOTICE.md) with the change. The project
itself is published under the [PolyForm Shield License](LICENSE). Identify
material from other sources and keep its terms and attribution in [NOTICE.md](NOTICE.md).
