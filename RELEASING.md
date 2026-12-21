# Releasing PoBR Locale Packages

## New game patch

After `ackness/repoe` publishes `facts/<patch>-<n>`, run a rehearsal from a checkout with the latest
`main` history and tags. Passing `--patch` selects the latest formal facts Release for that patch, or
pass `--facts` for an explicit formal tag:

```sh
mise run locale:publish -- --patch 1.0.0.4.3
mise run locale:publish -- --facts facts/1.0.0.4.3-2
```

The command verifies Release assets and `SHA256SUMS`, then discovers `china-text/*` and available
historical `inputs/*` ordered by same-patch first, then newer patches before older patches (within the
same patch, `china-text/*` precedes `inputs/*`, higher sequence numbers first). China-realm text is
adopted by stable ID and byte-identical English text. When China text is absent, the pinned base
dictionary, reviewed supplements, and fallback rules handle it; query failures abort the build. PoBR's
`pobr-pack` is built from the commit pinned in [base config](config/locale-base.json) and produces only
the English target projection. Base dictionary members, catalog pins, and the compatibility seed are
maintained in that same config file.

Each rehearsal creates a fresh directory under `.cache/release/locale-publish/` containing the locale
ZIP, `receipt.json`, `SHA256SUMS`, `publish-plan.json`, and `run-metrics.json`. Review the target,
input tags, digests, and supplement decisions in the plan, confirm `verify` passed on the same commit,
and then publish as a maintainer:

```sh
mise run locale:publish -- --facts facts/1.0.0.4.3-2 --yes
```

Formal publication requires authenticated `gh`, a clean commit verified on remote `main`, Rustup/Cargo,
and a `pobr-pack` commit merged into PoBR `master` and pinned in `target_compiler.revision` (update
that pin only when upgrading the compiler). The GitHub Actions workflow **Publish PoBR locale** accepts
a patch or facts tag and publishes only when `publish` is enabled. Authorized upstream runs also send
`repoe-facts-published` with `client_payload.facts` set to the formal facts tag. Running on `main`, the
workflow first invokes `mise run locale:dispatch-guard` to verify published state and latest sequence in
RePoE, skipping events superseded by a newer sequence or patch, then builds and publishes
`locale/<patch>-<m>`. Only after formal publication succeeds does it run `mise run locale:dispatch` to
re-verify the Release and `SHA256SUMS` and dispatch `pobr-locale-published` to `ackness/pobr` via the
optional repository secret `POBR_DISPATCH_TOKEN` (minimum scope: `ackness/pobr` `contents: write`).
When the secret is unset or during a dry run, dispatch is skipped without failing the published Release.

Newer facts packages also carry English and international Traditional Chinese names for classes,
ascendancies, passives, and base items. They are paired by ID and all four tables must appear together.
`ActiveSkills.DisplayedName` is also extracted for skills without a standalone gem base-item name.
These translations write only to the corresponding scopes in `zh-TW/display_texts.json`, serving as
fallback when `zh-CN` lacks a translation. Older facts packages without those tables still rebuild.

Reviewed China-realm base-name supplements for new gems and equipment bases live in `base_names` inside
`curation/display-supplements.json`, recording the China-realm source, reviewed facts digest, and review
note. Only reviewed entries whose patch is not newer than the target and whose ID and English name match
the target are written to `zh-CN` `BaseItemTypes.Name` with supplement origin preserved; available China
client pairings take precedence. Inspect `supplemented_base_names` in the rehearsal `receipt.json`. The
legacy `base_items.json` file stays untouched for historical share compatibility.

Gem display supplements live in `gem_text` in the same file. Matched by stable ID and byte-identical
English text, reviewed supplements write only to separate `PoBR.*` display tables; official client text
takes precedence, and import matching does not read these supplements. Minion command skills missing a
description can map a gem variant ID to its commanded skill ID and `zh-CN` supplement under `commands`
(English and `zh-TW` come from that skill's `ActiveSkills.ShortDescription`). Command mappings apply
only to the exact pinned patch and `facts_sha256`; a same-patch `facts_sha256` mismatch fails the build
loudly until every entry is re-verified. Descriptions without a credible source remain blank. Adoption
records appear in `supplemented_gem_text`.

Class, ascendancy, and standalone phrase supplements live in `display_labels` with review provenance.
Each batch applies only to its pinned patch and `facts_sha256`; a same-patch `facts_sha256` mismatch
aborts the build rather than silently skipping the batch. Class and ascendancy `zh-CN` names must match
the target ID and full English name. Standalone phrases fill only keys missing from the dictionary and
preserve existing conflict markers. Review accepted rows in `supplemented_display_labels`. Numeric stat
lines remain in `entries` (`kind: "stat-line"`) and must match both the English template and its stat ID
set.

`display_labels.specific_skills` records lookup table indices and gem base IDs for jewels that grant
levels to a specific skill. The build verifies the current patch, facts digest, level template, and
`specific_skill` lookup behavior, requiring the gem's English name to match the lookup result. Both
Chinese locales use their own base-item names. Complete display text is generated only for levels and
ranges allowed by `UniqueJewelSpecificSkillLevelBonus1/2`, with existing text and conflict markers
taking precedence. This table never alters import names or equipment stats. On patch bumps, re-verify
level ranges and command links before updating batch pins.

## Local rehearsal

Before a formal `facts` Release is published (or for external contributors testing cross-repo changes
locally), rehearse with a local facts ZIP and an existing `pobr` checkout. By default, China-text
Releases are still queried from RePoE:

```sh
mise run locale:publish -- --facts /path/to/facts.zip --pobr-repo /path/to/pobr
```

For fully offline rehearsal, pass the China-text ZIP and compatibility seed explicitly (or reuse an
already cached seed whose digest matches). Pass `--china-text none` if no China-text ZIP is available:

```sh
mise run locale:publish -- --offline --facts /path/to/facts.zip \
  --china-text inputs/0.5.5.5-1=/path/to/china.zip \
  --pobr-repo /path/to/pobr --compat-seed /path/to/seed.zip
```

`--pobr-repo` uses that checkout's `target/release/pobr-pack` and `rules/`. You can also pass
`--target-dir` directly; the build still verifies the projected target, input, and overlay digests. All
local overrides are for rehearsal only. Pass `--out .cache/FRESH` to write to a specific non-existent
directory.

## Replacing published files

When a China-text package arrives later, rerun rehearsal and publication against the same formal facts
tag. Changed ZIP bytes receive the next `locale/<patch>-<n>` sequence on that patch, so one translation
commit can correspond to multiple sequence numbers. Unchanged ZIP bytes return the existing tag. If a
prior run was interrupted with an existing tag or draft Release, rerunning compares asset digests and
draft state; if inputs changed in the meantime, restore the original input combination before resuming.
All formal `locale/*` and `handoff/*` tags and Releases remain immutable. PoBR adopts new packages by
updating its data lock.

## Historical replay

Historical source directories, recipes, snapshots, and legacy producers are pinned by `locale/0.5.5.8-1`.
`mise run release:historical-replay` or the **Replay historical locale Releases** workflow rebuilds
archived packages in an isolated checkout and checks them against formal Releases and regeneration
recipes. Legacy formats live in the [historical release config reference](docs/release-config.md).
Everyday `mise run check` runs offline tests and verifies evergreen inputs and display curation.
