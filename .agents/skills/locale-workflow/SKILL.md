---
name: locale-workflow
description: Curate, validate, rehearse, or cross-repo test Path of Exile 2 locale packages (`locale/*`) and `curation/*.json` translations in `ackness/poe2-zh-cn-stats`. Use when editing translations/supplements/producers, rehearsing a local locale build against RePoE facts and PoBR, or preparing a `poe2-zh-cn-stats` PR or release.
---

# Locale Workflow (`poe2-zh-cn-stats`)

Authoritative rules live in [AGENTS.md](../../../AGENTS.md), release steps in
[RELEASING.md](../../../RELEASING.md), and contracts in
[docs/README.md](../../../docs/README.md). Run `mise tasks` for the live command list.

## 1. Confirm ownership & realm discipline

- **Keep here**: `en`, `zh-CN`, and `zh-TW` translations, curation (`curation/`),
  native display/stat-line producers (`src/`), and `locale/<patch>-<n>` packaging.
- **Route elsewhere**: client decoding & `facts/*` / `art/*` / `china-text/*` ->
  `ackness/repoe`; evergreen rules, `pobr-pack`, calculation engine, CLI/WASM, and
  Web UI copy -> `ackness/pobr`.
- **Realm separation**: Official `zh-CN` belongs to Tencent's China realm; never
  treat international-client Simplified Chinese as proof of China-realm values.
  Official client text always wins over supplements; every shipped supplement row
  carries `origin` (`agent` or `human`).

## 2. Environment & offline checks

```sh
mise trust && mise install --locked && mise run setup
mise run check                              # all offline tests + curation JSON/schema + frozen ledger + doc checks
mise exec -- node --test test/docs.test.mjs # docs-only fast check
```

Done condition before committing:
- `mise run check` exits 0 (`sources/sources.lock.json` untouched; retired `inputs/`,
  `data/snapshots/`, `release/` remain untracked).
- If `src/release/`, `src/pobr/`, or `config/locale-base.json` changed, run a
  targeted `mise run locale:publish` rehearsal dry run.
- On same-patch RePoE rebuilds (`facts/<patch>-<n+1>`), re-verify and update
  `facts_sha256` pins in `curation/display-supplements.json` (`gem_text.commands`,
  `display_labels`) before publishing.

## 3. Local cross-repo rehearsal (no publish permissions needed)

External contributors can build and test a local `pobr-locale-<patch>.zip` under
`.cache/` without publishing tags:

```sh
# Against a local RePoE facts ZIP and sibling PoBR checkout:
mise run locale:publish -- --facts /path/to/repoe-facts.zip --pobr-repo /path/to/pobr

# Fully offline rehearsal:
mise run locale:publish -- --offline --facts /path/to/repoe-facts.zip \
  --china-text none --pobr-repo /path/to/pobr --compat-seed /path/to/seed.zip
```

Pass the staged `.cache/release/locale-publish/.../pobr-locale-<patch>.zip` to
PoBR local checks (see PoBR's [cross-repo guide](https://github.com/ackness/pobr/blob/master/docs/cross-repo-guide.md)).

## 4. PR & release hygiene

- Branch from `main`, merge with merge commits (`type(scope): imperative lowercase`).
- Never move or delete `locale/*` or `handoff/*` tags.
- Keep docs in English (`README.zh-CN.md` mirrors `README.md`; preserve Chinese
  game text literals in examples and curation records).
