# Historical Locale Release Configuration Reference

The formats below live in the pinned `locale/0.5.5.8-1` checkout. Use
`mise run release:historical-replay` to run the legacy `release:build` and `release:regenerate` flow.
Current publication entry points and evergreen configuration live in [RELEASING.md](../RELEASING.md).

## Config file names and default selection

`release/<patch>.json` or `release/<patch>-<n>.json`. `<patch>` must equal `target.game_patch`; release
tag `locale/<patch>-<n>` corresponds to `release/<patch>-<n>.json` (at publish time, `<n>` must be the
next unused sequence number). The sole legacy name without a sequence suffix is `locale/0.5.5.5-1`
corresponding to `release/0.5.5.5.json`; other unsuffixed configs can be built but not published.

When `--config` is omitted, build and publish select the non-`hold` config with the highest patch and
largest `<n>` within that patch (unsuffixed configs sort first).

## v1: `poe2-locale-release-config/v1`

| Field | Meaning |
| --- | --- |
| `target` | `game` (`poe2`), `game_patch`, `realm` (`international` or `china`) |
| `source.manifest` | `path`, `bytes`, `sha256` of the in-repo source publication manifest (`poe2-retained-locale-publication/v1`) |
| `source.origin` | Where that source directory was first committed: `repository` (this repo), `revision` (full 40-char SHA), `tag`, optional `path` |
| `expect.package` | Optional ZIP `bytes`, `sha256`; required in the config PR before a new publish; mismatches fail and print expected vs. actual pins |
| `published` | Retained Release pin on older configs (`tag`, `asset`, `bytes`, `sha256`); `tag` must match filename convention; no longer backfilled on new configs |
| `hold` | Optional one-line reason; blocks `release:publish` and default selection while still allowing explicit build/check |
| `support_display` | Retired for new configs; retained only on published `locale/0.5.5.5-2` and `-3` (see below) |

`source.origin`:

- `revision` is the commit containing the source directory; `--check` requires the `HEAD` tree of the
  source directory to match that commit.
- `path` is set only when the directory was later moved, recording its original manifest path in that
  commit so moving the directory never changes package bytes.
- `tag` names a ref that keeps `revision` reachable (`main` when merged via `main`, or the original
  handoff tag such as `handoff/shaman-mantle-20261103`). Builds record it without querying remotes.

The source directory may contain only the manifest, `README.md`, and files listed in the manifest
(`i18n/<lang>/*.json` and `evidence/*.json`), each byte-verified. `i18n/*` maps verbatim to
`data/<patch>/i18n/*` inside the package plus a fresh `manifest.json` (`pobr-build-data-part/v1`). The
ZIP uses fixed timestamps and `STORED` compression, depending only on source bytes and `target`;
`receipt.json` records the producer commit and therefore varies per commit.

To capture ZIP pins: run `mise run release:build -- --config release/<patch>-<n>.json`, copy
`package.bytes` and `package.sha256` from the receipt into `expect.package`, and rebuild to verify. v2
requires `expect.package` (start with a placeholder; mismatches still write the receipt so you can read
actual values). Configs without `published` require a matching `expect.package` to publish (checked by
`--reuse` too). Once published, configs are frozen without needing a follow-up PR to backfill
`published`. `--check-release` locates the config by tag, downloads the Release asset, and compares
against `published` (or `expect.package` when `published` is absent); an expect-only config with no tag
yet passes, while an existing tag missing a Release fails.

Packaging checks `game_patch` at the top level, under `_meta`, and inside both `target` objects of every
`i18n/*` member (including top-level `_meta.json`): whenever present, it must equal `target.game_patch`
(including members added by v2 transforms). Nested provenance records (such as
`official.sources[].source_identity.game_patch`) preserve their actual source patch rather than acting
as member target identity. When `display_texts.json` carries text across patches, regenerate it via the
producer with target `game_patch` and `carried_from`; `carried_from` never exempts member identity
validation.

## v2: `poe2-locale-release-config/v2`

v2 does not point to a source directory; it applies declared transforms on top of a v1 config's package.
Allowed fields: `schema`, `target`, `base`, `transforms`, `expect`, `hold`, `published`,
`support_display`.

| Field | Meaning |
| --- | --- |
| `base` | `{config}` pointing to a v1 config under `release/`; its source directory and origin are checked as usual |
| `transforms` | Executed in order; each edits one member while all other members copy verbatim from the base package |
| `expect.package` | Required expected ZIP `bytes`, `sha256`; must update alongside transform or base changes so reviewers see byte deltas |

Transform `kind` values:

- `rekey-by-english`: converts a stable-ID-keyed name table into an English-keyed table. `records` pins
  the `pobr-native-name-receipt/v1` under the base source directory's `evidence/`; `table` matches the
  member filename (e.g. `mods.json`). Multiple translations for the same English pick the most frequent
  (ties broken by lowest English row index), declaring `conflicts: "most-common-then-first-row"` and
  recording every decision in the receipt.
- `json`: adds a member whose body is the object `value`.

v2 package `manifest.json` adds `transforms` (`id`, `kind`, `member`) under `source`; the receipt's
`source` is `{base, transforms}` recording input/output pins and reports per transform. v2 does not
inherit `support_display` from its base config.

## Support gem descriptions: `support_display`

**New configs no longer declare `support_display`.** Gem descriptions now ship via the
`GemEffects.SupportText` and `ActiveSkills.Description` scopes of `display_texts.json` (official client
tables; see `official_tables` in
[PoBR locale producers](pobr-locale-producers.md#display-texts-display_textsjson)), with English from
RePoE's `overlay/gem_descriptions.json`. All 534 legacy rows match official China-realm
`GemEffects.SupportText` (by English after stripping markup), so nothing is lost. Published
`release/0.5.5.5-2.json` and `release/0.5.5.5-3.json` still declare `support_display`, so
`src/release/support-display.mjs` and `support-description-projection.mjs` remain for historical replay.

For those historical configs only, PoBR Web's Simplified Chinese support-gem descriptions shipped as two
extra Release attachments outside the ZIP:

- `supportDescriptions.zh-CN.json`: `{_meta, entries, untranslated}`, mapping support `skill_id` to
  English and Simplified Chinese (missing IDs listed under `untranslated`).
- `support-display.zh-CN.json`: manifest `poe2-support-display-publication/v1` with `target` (`game`,
  `version`, `realm`), `locale`, `catalog_sha256`, `files` (pinning the asset with exact `{bytes, sha256}`),
  `provenance` (`kind`, `generation_data_version`, `source`, `source_commit`, `source_file`,
  `source_sha256`), and optional `applicability`.

`catalog_sha256` pins `data/<patch>/overlay/trade_catalog.json` inside RePoE's `pobr-game-<patch>.zip`
(`game/<patch>-<n>`). Every build verifies agreement across manifest, `_meta`, `provenance`, and
`i18n/zh-CN/_meta.json`'s `source_commit`.

Two `mode` values (both pin the two output files and `catalog_sha256`):

- `retained`: copies verbatim bytes from an in-repo retained directory (`manifest.json`,
  `supportDescriptions.zh-CN.json`, optional `README.md`). Optional `dictionary` and `catalog` record
  generation inputs so `--check` recomputes and compares `entries`/`untranslated` (ignoring historical
  `_meta`).
- `regenerate`: rebuilds via `src/release/support-description-projection.mjs` from two pinned downloads
  (`dictionary` and RePoE `game/<patch>-<n>` `catalog`), fetched first via `release:build -- --fetch`
  into `.cache/release/inputs/<sha256>` (`release:publish` reads cache only).

`0.5.5.5` uses `retained`: recomputation matches `entries` and `untranslated` byte-for-byte, differing
only in historical `_meta`. Outputs are listed in `SHA256SUMS` and summarized under `support_display`
in the receipt.

## Receipts and outputs

Outputs land in `.cache/release/<game>-<realm>-<config-name>/`: `pobr-locale-<patch>.zip`, a copy of
`manifest.json`, `receipt.json` (`poe2-locale-release-receipt/v1`), `SHA256SUMS`, plus the two
`support_display` attachments for historical `locale/0.5.5.5-2` and `-3`.

Receipts record:

- `producer`: repository, commit, `dirty` flag (any tracked change or untracked files under build inputs
  such as `src/`, `release/`, `inputs/`), config pin, and `code` pins (`src/release/` modules,
  `src/strict-json.mjs`, `mise.lock`).
- `source`: source manifest, origin, and per-file pins (or `{base, transforms}` for v2).
- `package`: ZIP and manifest pins, expanded byte size, per-member provenance, and language `index`
  (tables, counts, fallback chain, and fallback overrides; stored in the receipt only, not in the ZIP).

## Regeneration recipes: `release/regenerate/<patch>[-<n>].json`

Schema `poe2-locale-regeneration/v1`. Whereas `release:build` packages frozen source bytes, a recipe
proves those bytes can be reproduced by this repository's producers from pinned inputs. Its filename
matches the v1 config it reproduces.

| Field | Meaning |
| --- | --- |
| `reproduces` | The v1 config reproduced (`release/<patch>[-<n>].json`) |
| `categories` | Allowed categories and descriptions for frozen members and composed evidence |
| `jobs` | Producer jobs, each listing its `members` |
| `frozen` | Members not yet regenerable: `bytes`, `sha256`, `category`, `reason`, `exit` condition |

Every `i18n/*` member in the source directory must be covered by exactly one job or one `frozen` entry.
The frozen count is a monotonic progress metric (only shrinks).

Job `kind` values:

- `locale-producer`: runs `src/pobr/locale-producer.mjs` against a pinned generation manifest in a repo
  commit (`manifest` with `bytes`/`sha256` and `producer_commit`). Inputs resolve from URL (reading
  in-repo `raw.githubusercontent.com` URLs from Git) or `producer_commit` paths.
- `display-texts`: runs `src/pobr/display-texts.mjs` with pinned `catalog` and reviewed `supplement`
  ZIPs from repo commits, plus optional `official_tables` (newest first, each pinning RePoE input ZIPs
  downloaded via `--fetch` to `.cache/regenerate/inputs/<sha256>`, requiring `game_package`). Locales
  without a catalog (`zh-TW`) omit `catalog`/`supplement`/`supplement_module` and require
  `official_tables`. `projection` (`{scopes, literals}` only) is required so editing the default
  `src/pobr/display-projection.json` never alters historical regeneration. Optional `names`
  (`curation/display-supplements.json`) and `official_names` provide `MonsterVarieties.Name` (requiring
  `game_package` and, when `names` is set, `package_texts: {stat_lines, passive_names}` so supplements
  never shadow official package text).
- `supplement-lines`: runs `src/pobr/supplement-lines.mjs` (see
  [PoBR locale producers](pobr-locale-producers.md#supplements-and-corrections-supplement-lines)) with
  pinned `base`, `edits`, optional `meta`, `game_package`, and optional `official` (China-realm CSD
  sources, newest first, ~9 s and 1.3 GB RSS per source).

Optional job fields:

- `passthrough`: required (and auto-checked) when an output equals one of the job's inputs, explaining
  why.
- `replaced_by` (`locale-producer` only): points to another job ID taking over a member also emitted by
  `locale-producer` (e.g. `stat_lines.json` and `_meta.json` handed to `supplement-lines`).
- `composed_evidence`: records pinned evidence layers composed into a generated member whose selection
  step is not yet replayable (`input`, `category`, `reason`, `exit`).

`--fetch` fetches missing local Git commits (`--depth=1`) and downloads URL inputs into
`.cache/regenerate/inputs/<sha256>`. Outputs land in `.cache/regenerate/<game>-<realm>-<patch>/`
(`regeneration.json` plus a rebuilt ZIP combining regenerated and frozen members). Any member mismatch
or disagreement with `published` exits 1. `display-texts` unpacks a ~390 MB catalog (~4 GB peak RAM).

Examples (`0.5.5.5`): the initial `0.5.5.5` recipe reproduces 10 of 13 members byte-for-byte (9 `zh-CN`
via `locale-producer`, `display_texts.json` via `display-texts`, and 3 frozen `zh-TW` members).
`0.5.5.5-3` adds `PassiveSkills.Name`; `0.5.5.5-4` hands `stat_lines.json`/`_meta.json` to
`supplement-lines` with China `inputs/0.5.5.5-1`, adds `GemEffects.SupportText`,
`ActiveSkills.Description`, and `MonsterVarieties.Name` via `official_tables`, and adds `zh-tw-display-texts`
using international `inputs/0.5.5.5-2`.

## Frozen inputs

Directories under `inputs/` are frozen source bytes pinned by historical configs; builds never
regenerate or modify them. Retained READMEs and evidence inside them may reference historical `handoff/`
or `src/` paths as committed. Subsequent locale packages advance sequence numbers; see
[RELEASING.md](../RELEASING.md#replacing-published-files).
