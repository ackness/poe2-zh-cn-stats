# Repository Guidelines

Produces source-attributed Path of Exile 2 language data (`en`, `zh-CN`, `zh-TW`) and the `locale/<patch>-<n>` GitHub Release consumed by PoBR. Code and tests win over prose; run `mise tasks` for the live command list (`mise run check` runs all offline tests, curation strict-JSON/schema checks, frozen-ledger checks, doc link/task checks, and locale base pin verification). Release runbook: [RELEASING.md](RELEASING.md); docs index: [docs/README.md](docs/README.md); agent skill: [locale-workflow](.agents/skills/locale-workflow/SKILL.md).

## Scope & Ownership

- **Languages:** `en`, `zh-CN`, `zh-TW` only. Record realm separately from language: official `zh-CN` belongs to Tencent's China realm (`poe.game.qq.com` trade API + China client `china-text/*` / pinned `inputs/*` + reviewed curation); international-client Simplified Chinese text never proves China-realm values.
- **No scope creep:** No additional languages, runtime services, calculation rules, or PoBR wiring. Never remove paths still pinned by active Releases or `ackness/pobr`.
- **Three-repo split:** Decoding & `facts/*` / `art/*` / `china-text/*` -> `ackness/repoe`; translations & `locale/*` -> here (never patched inside PoBR); rules, `pobr-pack`, engine & display wiring -> `ackness/pobr` (adopts via `patch-sync-pr.yml` / `mise run data:adopt`). See PoBR's [cross-repo contributor guide](https://github.com/ackness/pobr/blob/master/docs/cross-repo-guide.md) for local three-repo testing and PR ordering.

## Layout

Editable sources live in `curation/`, `src/`, `config/locale-base.json`, `test/`, and `docs/`; `sources/` is a frozen provenance ledger (`test/architecture.test.mjs` enforces its digest, validates all `curation/*.json`, and forbids re-tracking retired `inputs/`, `data/snapshots/`, or `release/`).

## Tags

Never move or delete `locale/*` or `handoff/*` tags or replace archived assets. Historical v1/v2 replay runs from the immutable `locale/0.5.5.8-1` checkout via `mise run release:historical-replay`.

## Validation by change type

- Code, `curation/`, or `config/locale-base.json`: `mise run check` (plus a targeted `mise run locale:publish` dry run for `src/release/`, `src/pobr/`, or `config/locale-base.json`).
- Same-patch RePoE rebuilds (`facts/<patch>-<n+1>`): `locale:publish` fails loudly if reviewed `gem_text.commands` or `display_labels` batches in `curation/display-supplements.json` still pin an older `facts_sha256`; re-verify and update those pins before publishing.
- Docs only: `mise exec -- node --test test/docs.test.mjs`.

## Pull requests

- Branch from `main`, merge with a merge commit, subjects `type(scope): imperative lowercase`, body explains why.
- Code, comments, and documentation are in English (`README.zh-CN.md` mirrors `README.md` for Chinese users; preserve Chinese game text literals inside examples and curation records). Keep `README.md` and `README.zh-CN.md` in sync in the same PR.
