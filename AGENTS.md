# Repository Guidelines

This repository produces source-attributed Path of Exile 2 language data: the trade modifier
dictionary, the native-text tooling and the language package that PoBR pins as the GitHub Release
`locale/<patch>-<n>`. The [README](README.md) introduces it; [docs/](docs/README.md) indexes the
contracts and guides. When a document disagrees with the code or its tests, the code wins; fix the
document.

## Scope

- **Languages:** English (`en`), Simplified Chinese (`zh-CN`) and Traditional Chinese (`zh-TW`), no
  others. Simplified Chinese is the focus and needs its own handling: its official text belongs to
  Tencent's China realm (the `poe.game.qq.com` trade API), so zh-CN data is assembled from Tencent's
  trade catalog, the China client's official text (pinned RePoE input Releases), the pinned client
  tables and reviewed curation, and realm is always recorded separately from language. English and
  Traditional Chinese come from the international client and GGG's trade API. International-client
  Simplified Chinese text never proves China-realm values.
- **No new features.** The structure may stay ready for more languages, but do not add functionality
  beyond this purpose: no further languages, runtime services, calculation rules or PoBR wiring.
  Removing dead code is fine; removing a path that a pin, a Release or another repository (e.g. `ackness/pobr`) still uses is not.

## Ownership boundaries

The split is maintained once, in
[PoBR's data architecture](https://github.com/ackness/pobr/blob/master/docs/data-architecture.md).

- **RePoE** (`ackness/repoe`) decodes client resources, keeps the raw-material ledger and publishes the
  `facts/<patch>-<n>` and `china-text/<patch>-<n>` Releases. Historical `game/*` packages still supply
  the trade catalog bound to the retained support display of `locale/0.5.5.5-2` and `-3`.
  Decoding bugs and missing facts go there.
- **PoBR** (`ackness/pobr`) consumes Releases only: `mise run data:bump` writes repository, tag, asset and
  SHA-256 into its `pipeline/data.lock.json`. Stat meaning, modifier rules, the engine and display
  wiring live there.
- **This repository** owns translations, term templates, curation and the language package. A missing or
  wrong translation is fixed here, never patched inside PoBR.

## Layout

| Path | What | Status |
| --- | --- | --- |
| `curation/` | Hand-maintained inputs: trade worklist `translations.json`, templates `curated.json`, overrides `overrides.json`, native supplements `native-translations.json`, display supplements and stat-line corrections `display-supplements.json`, fetch list `trade-sources.json` | editable |
| `src/cli.mjs` | Command entry for the trade dictionary, native candidates and the workbench | editable |
| `src/trade/` | Trade dictionary: fetch, pairing, generation, checks | editable |
| `config/locale-base.json` | Fixed base inputs, PoBR compiler revision and historical replay ref | updated when dependencies change |
| `src/release/` | `locale:publish`, historical replay and package helpers | editable |
| `src/pobr/` | PoBR locale producers and display projections | editable |
| `src/native-*.mjs`, `src/strict-json.mjs`, `src/translation-workbench.mjs` | Native catalog library | editable, covered by offline tests |
| `test/<domain>/`, `test/fixtures/` | Offline tests grouped like `src/` | editable |
| `data/CURRENT`, `data/snapshots/` | Trade dictionary snapshots | local generated files |
| `reports/` | Readable workbench queues | generated and committed |
| `sources/` | Locale provenance ledger | frozen record |
| `docs/` | Contracts and guides | editable |
| `.cache/` | Local candidates, builds and downloads | ignored |

## Tags

Never move or delete `locale/*` or `handoff/*` tags, or replace archived assets. The immutable
`locale/0.5.5.8-1` checkout retains the prior source trees, recipes, snapshots and original producers.
`mise run release:historical-replay` runs those producers from that checkout. The current catalog
reader checks pinned data and revalidates the foreign-key bindings. Producer module digests record
provenance and explicitly supplied library pins still verify the selected module bytes.

## Commands

Every command runs through mise: `mise run <task> [-- args]` for a task in `mise.toml`, otherwise
`mise exec -- <command>`.

```sh
mise trust && mise install --locked
mise run setup                                   # npm ci without lifecycle scripts (network)
mise run test                                    # offline tests
mise run check                                   # offline tests, base pins and display curation
mise run locale:publish -- --patch 0.5.5.10      # verify and stage a locale candidate
mise run release:historical-replay               # replay archived Releases and recipes (network)
mise run report                                  # saved local trade coverage report
mise exec -- npm run refresh                     # fetch the trade catalogs and PoE2DB pages (network)
mise exec -- npm run build                       # rebuild the local dictionary after editing curation/
mise run pobr:display-texts -- --request FILE --out .cache/NEW
mise run pobr:supplement-lines -- --request FILE --out .cache/NEW
mise run native:candidate -- --facts DIR --expected-manifest-sha256 SHA
mise exec -- node src/cli.mjs workbench --config FILE --out .cache/NEW
```

## Validation by change type

| Change | Run before the PR |
| --- | --- |
| `curation/`, `src/trade/` | `mise run check`; for dictionary changes also rebuild and check a local snapshot |
| `src/release/`, `src/pobr/`, `config/locale-base.json` | `mise run check` and a targeted `locale:publish` dry run |
| `src/cli.mjs`, native tooling | `mise run check` |
| Docs only | `mise exec -- node --test test/docs.test.mjs` |

## CI

`verify.yml` runs `mise run setup` and `mise run check` on pushes and pull requests.
`publish-locale.yml` stages or publishes from `main`. `historical-replay.yml` verifies the
archived releases on demand. See [RELEASING.md](RELEASING.md) for the release inputs and authorization.

## Pull requests

- Branch from `main`. Commit subjects follow `type(scope): imperative lowercase` (`feat`, `fix`,
  `refactor`, `chore`, `docs`, `test`; scopes such as `release`, `trade`, `pobr`, `native`); the body
  says why. Code and comments are in English; documents are in Chinese, except `README.md` (English, with
  `README.zh-CN.md`), `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` and `sources/README.md`. `README.md` (English,
  the default) and `README.zh-CN.md` must stay in sync: change both in the same PR.
- Merge with a merge commit. Routine patch releases use `locale:publish` from a verified main commit.
  Changes to translation sources or curation follow the regular PR process.
