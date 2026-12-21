# PoBR Locale File Producers

PoBR only consumes locale packages published by this repository and never generates language data itself.
The table below lists local entry points for projecting and assembling PoBR runtime language files
(routine publication uses `mise run locale:publish`; see [RELEASING.md](../RELEASING.md#new-game-patch)):

| Output (PoBR path) | Entry point | mise task |
| --- | --- | --- |
| `i18n/<locale>/display_texts.json` (local candidates from unified facts ZIP) | `src/pobr/facts-display.mjs` | `mise run pobr:facts-display` |
| `pobr-locale-<patch>.zip` (full local locale pack from unified facts ZIP) | `src/release/build-facts.mjs` | `mise run release:build-facts` |
| `i18n/{zh-CN,zh-TW}/display_texts.json` | `src/pobr/display-texts.mjs` | `mise run pobr:display-texts` |
| `i18n/zh-TW/{base_items,skills,mods}.json` | `src/pobr/name-sidecars.mjs` | `mise run pobr:names` |
| `i18n/zh-CN/stat_lines.json` | `src/pobr/stat-lines.mjs` | `mise run pobr:stat-lines` |
| `i18n/zh-CN/stat_lines.json` (official layer, supplements & fixes), `_meta.json` | `src/pobr/supplement-lines.mjs` (official layer: `src/pobr/official-lines.mjs`) | `mise run pobr:supplement-lines` |

Every local entry writes only to a fresh `.cache/` subdirectory (parent must exist and contain no
symlinks), producing target outputs plus `receipt.json`. Receipts record input digests, implementation
SHA-256s, and per-entry decisions with `adoption: "not-adopted"`. Current publication entry points live
in [RELEASING.md](../RELEASING.md#new-game-patch).

## Local display candidates from unified facts ZIP

```sh
mise run pobr:facts-display -- --request .cache/request.json --out .cache/fresh-facts-display
```

Request schema is `pobr-facts-display-request/v1`:

```json
{
  "schema": "pobr-facts-display-request/v1",
  "game_patch": "0.5.5.8",
  "facts": { "file": "/path/to/repoe-facts-0.5.5.8.zip", "bytes": 42764339, "sha256": "513002453cbc5818461d6ab31de40620d99a8a253eae82f63bf7f31971d6d10e" },
  "china_text": []
}
```

`facts` is a byte-pinned international unified ZIP (may be a local rehearsal candidate without a
published `facts/*` Release). Optional `china_text` lists local China-derived ZIPs as
`{file, bytes, sha256, tag}` (`china-text/<patch>-<n>` or historical `inputs/<patch>-<n>`). Paths resolve
relative to the current directory. No files are downloaded and no raw client files are read. The command
verifies ZIP pins, root manifest target, and source locks on both sides. Default English tables may omit
language or declare `English`; localized tables must state their language explicitly. China candidates
must have `realm: "china"`—international Simplified or Traditional Chinese never substitutes for
China-realm text. Candidates sort from newest to oldest patch (ignoring patches newer than the target),
preferring `china-text` over `inputs` and higher sequence numbers within the same patch. Per scope and
stable ID, the first translation whose source English matches current English byte-for-byte and passes
markup and placeholder checks is adopted.

Outputs are raw table display candidates (`i18n/<locale>/display_texts.json`) and `receipt.json`. When no
usable China source or matched row exists, `zh-TW` and gap diagnostics still generate without writing an
empty `zh-CN` sidecar. Scope is restricted to `GemEffects.SupportText`, `ActiveSkills.Description`,
`MonsterVarieties.Name`, and `ItemClasses.Name`, without PoBR runtime ID filtering, stat lines, or
dictionary assembly. Missing entire China tables stay gaps rather than being inferred from other tables.

## Full local locale package from unified facts ZIP

```sh
mise run release:build-facts -- --request .cache/locale-request.json --out .cache/fresh-locale
```

First run PoBR's `pobr-pack build` against the same international facts ZIP (omitting `--locale`) to
obtain `data/<patch>/`, which supplies the exact IDs and stat templates PoBR actually consumes. Builds
read only pinned local inputs, including historical base layers from Git history; legacy `game/*`
Releases and pre-localized snapshots are never inputs.

Request schema is `pobr-locale-facts-request/v1` with `game_patch`. All file pins carry `bytes` and
`sha256`. `facts` and `china_text` pass local ZIPs via `file`; base layers, curation, and catalog
archives may also reference local Git blobs via `{revision, path, bytes, sha256}` (full 40-char SHA):

| Field | Contents |
| --- | --- |
| `facts` | `{file, bytes, sha256}` of the international facts ZIP |
| `target` | `{dir, manifest: {bytes, sha256}}` pointing to `data/<patch>/` (must be schema-3 manifest with `languages: []` and zero `i18n/` members; verifies gem, item class, minion, spectre, and stat-description overlay pins plus facts digest) |
| `china_text` | Optional array of `{file, bytes, sha256, tag}` sorted and matched as above; each qualifying ZIP must also include `stat-descriptions/china/` matching the China package patch |
| `curation` | Pin of [`curation/display-supplements.json`](../curation/display-supplements.json) |
| `stat_lines_base`, `meta_base` | Pins of the historical `zh-CN` `stat_lines.json` (`{src, en}` rows only) and `_meta.json` (must not yet contain `official` or `supplements`) |
| `static_members` | Ten pinned members (`i18n/zh-CN/{base_items,classes,mods,passive_names,rare_words,skills,words}.json` and `i18n/zh-TW/{base_items,mods,skills}.json`) |
| `catalog` | Optional `{archive}` pinning the v3 `zh-CN` catalog ZIP with raw `verification.json`; when applying reviewed supplements, also pass `supplement` and optional `supplement_module: {revision, path}` |

The producer copies the ten static members byte-for-byte and recomputes `zh-CN` `stat_lines.json`,
`_meta.json`, and both `display_texts.json` files. `zh-CN` stat lines layer China CSD, historical base,
and reviewed curation in order (new official lines must match target English templates and stat IDs;
without China sources, `_meta.json` omits `official`).

China tables supply official per-ID `zh-CN` gem descriptions and monster names. `ItemClasses.Name` falls
back to the pinned catalog (by stable ID and byte-identical English) only when every qualifying China
package lacks the entire table; once any qualifying China package provides the table, unverified IDs
remain gaps. `zh-TW` per-ID text comes from the international facts' `zh-TW` tables.

Outputs (`pobr-locale-<patch>.zip`, `manifest.json`, `receipt.json`, `SHA256SUMS`) land in a fresh
non-symlinked directory. The ZIP is a `pobr-build-data-part/v1` `language` part with root manifest and
14 members, ready for local PoBR builds (`adoption: "not-adopted"`, `production_ready: false`). Routine
releases automate these inputs via `mise run locale:publish`.

## Display texts: `display_texts.json`

```sh
mise run pobr:display-texts -- --request /absolute/request.json --out .cache/fresh-display
```

Request schema is `pobr-native-display-texts-request/v1`: `game_patch`, `realm`, `locale`, and
`catalog: {manifest, sha256[, bytes]}` pointing to a `poe2-native-catalog/v1`, `/v2`, or `/v3` manifest
(for catalog-less locales such as `zh-TW`, see `official_tables` below). All catalog payloads, modules,
and default projection files are digest-checked before and after generation.

Catalog and projection fields:

- Catalog `realm` and `locale` must match the request; `game_patch` may differ (the catalog is verified
  against its own source patch without relabeling provenance, while output `game_patch` uses the target).
  Consumers must still compare per-ID English verbatim, and cross-patch display aliases preserve
  whitespace.
- `library: {root, files}` may be omitted only for v3 (using the checkout's six catalog modules); v1/v2
  require pinning their three- or five-module closures.
- v3 requires the raw `verification.json` sidecar pinned in both catalog and manifest, independently
  verified via `createCatalogLookup`.
- v3 optional `supplement: {manifest, bytes, sha256[, module]}` pins a `workbench-export`
  `poe2-reviewed-native-supplements-manifest/v1`; unreviewed, cross-scope, stale, or mismatched rows are
  rejected.
- Optional `projection: {scopes, literals}` defaults to
  [`src/pobr/display-projection.json`](../src/pobr/display-projection.json) (regeneration recipes pass
  their own pinned `projection` explicitly; see
  [historical release config reference](release-config.md#regeneration-recipes-releaseregeneratepatch-njson)).
  The only supported literal strategy is `all-catalog-conflict-participants`.

Name and official client table fields:

- Optional `names: {file, bytes, sha256}` pins
  [`curation/display-supplements.json`](../curation/display-supplements.json) (see
  [display supplements and origin markers](translation-workbench.md#display-supplements-and-origin-markers))
  for reviewed `kind: "monster-name"` rows into `scopes["MonsterVarieties.Name"][id] = [english, text]`
  (requires declaring `MonsterVarieties.Name` in `projection.scopes`; duplicate reviewed names per ID
  fail).
- Optional `official_names: {file, bytes, sha256}` pins RePoE's extracted official `MonsterVarieties.Name`
  file. `zh-CN` accepts only China-realm evidence (matching catalog `observed_client.index_sha256` or
  explicit `realm: "china"`—international Simplified Chinese is rejected); `zh-TW` requires
  `realm: "international"`. Provenance records `accepted_by`, `declared_realm`, `realm_basis`,
  `same_client_as_catalog`, and any `declared_not_verified` flags.
- `game_package: {file, repository, tag, asset, bytes, sha256}` (required when `names` or
  `official_names` is supplied): `pobr-game-<patch>.zip` supplying target English from
  `data/<patch>/overlay/minions.json` and `spectres.json`.
- Optional `official_tables` (newest first): array of RePoE `repoe-release-input/v1` ZIP entries pinning
  paired `default` (`repoe-native-tables/v1`) and `localized` (`repoe-localized-tables/v1`) directories
  with `scopes` drawn from `GemEffects.SupportText`, `ActiveSkills.Description`, `MonsterVarieties.Name`,
  and `ItemClasses.Name`. Realms follow locale (`zh-CN` -> `Simplified Chinese` + `china`; `zh-TW` ->
  `Traditional Chinese` + `international`). Both tables must share `game_patch` and `source_lock_sha256`.

  `ItemClasses.Name` reads target English from `data/<patch>/overlay/item_class_names.json` per
  [PoBR's contract](https://github.com/ackness/pobr/blob/master/docs/data-architecture.md#item-class-names).
  Localized rows pair by `Id` and are adopted only when source English matches target English
  byte-for-byte, translation is non-empty, differs from English, and contains Han characters. Markup
  (`[...]`) is preserved verbatim; only `[A]` and `[A|B]` (`A` non-empty) are valid—broken English markup
  fails the build, while broken client translations (e.g. unclosed brackets or `[A|B|C]`) skip that ID as
  `broken-markup`. Unmatched IDs are **omitted rather than set to `null`** so `zh-TW` fallback to
  converted `zh-CN` is not blocked. A scope with zero adopted rows fails the build.

  Scopes owned by `official_tables` take precedence over catalog per-ID rows (`owned_catalog_rows`) and
  over monster-name supplements (`superseded`; mutually exclusive with `official_names`). For `zh-TW`
  without a catalog, omit `catalog`, `supplement`, and `library`: `entries` is empty and `catalog_sha256`
  records the newest localized table manifest SHA-256.
- `package_texts: {stat_lines, passive_names}`: required whenever reviewed monster names or catalog
  supplements are evaluated, enforcing that **supplements never shadow official text** already present in
  the same locale pack (`official-elsewhere`).

Monster-name precedence per ID: catalog row -> official name matching target English -> reviewed
supplement matching target English (stale English is `retired`; changed `based_on.game_package.sha256`
marks `needs_review`).

Output query views and optional origin markers:

- `game_patch` holds the target patch; when text is carried across patches, `carried_from` lists unique
  sorted source patches (omitted on same-patch builds).
- `scopes["Table.Field"][stableKey] = [currentEnglish, translatedOrNull]` contains only projected scopes
  (default: `BaseItemTypes.Name`, `Characters.Name`, `Ascendancy.Name`, `PassiveSkills.Name`). Disambiguates
  homonyms like `"Mana Regeneration"` (`魔力再生` vs. `魔力回复` by passive ID); PoBR adopts a scope entry
  only when its recorded English matches current English.
- `entries[currentLiteral] = translatedOrNull` feeds PoBR's `translateLines`; conflicts, unresolved rows,
  and rejected v2 candidate aliases write `null` blockers; templated/placeholder rows are excluded.
- `origins` appears only when non-official values exist (omitted otherwise, preserving byte identity):
  `origins.entries[literal]` and `origins.scopes["Table.Field"][stableKey]` carry `"agent"` or `"human"`
  while official values are omitted. Schema remains `pobr-native-display-texts/v1`:

  ```json
  {"schema": "pobr-native-display-texts/v1", "…": "…",
   "entries": {"Flask": "药剂"},
   "scopes": {"MonsterVarieties.Name": {"Metadata/Monsters/Skeleton": ["Skeleton", "骷髅"]}},
   "origins": {"entries": {"Flask": "agent"},
               "scopes": {"MonsterVarieties.Name": {"Metadata/Monsters/Skeleton": "agent"}}}}
  ```

`receipt.json` logs every lookup decision, cross-table conflict, `library`, `runtime_scopes`, and
`projection`. No client data is read, no patch/realm is inferred, and no Simplified/Traditional
conversion occurs here.

## Traditional Chinese names: three `zh-TW` ID files

```sh
mise run pobr:names -- --request /absolute/name-request.json --out .cache/fresh-names
```

Request schema is `pobr-native-name-request/v1`: `version`, `locale: "zh-TW"`, `native: {path, sha256}`
pointing to `poe2-native-names/v1` from `src/native-names.mjs`, and `legacy` `{path, sha256}` pins for
`base_items.json`, `skills.json`, and `mods.json`.

Present IDs with translations overwrite legacy entries; missing, empty, or untranslated entries remove
the legacy value (falling back to English). IDs absent from the new manifest keep their legacy value and
are logged in `historical_compatibility`. `zh-TW` `mods.json` is written keyed by mod ID; because PoBR
looks up mod names by English, historical `release/0.5.5.5-2.json` applies the `rekey-by-english`
transform using the pairing receipt (see
[historical release config reference](release-config.md#v2-poe2-locale-release-configv2)).

## Stat line translations: `stat_lines.json`

```sh
mise run pobr:stat-lines -- --selection <receipt.json> --selection-sha256 <sha> \
  --native <candidate.json> --native-sha256 <sha> \
  --legacy <stat_lines.json> --legacy-sha256 <sha> --out .cache/fresh-stat-lines
```

CLI wrapper for `src/pobr/native-selected-translations.mjs`. `--selection` is a historical
`pobr-ordinary-facts-receipt/v1` (`runes/v1` or `passive_tree/v1`), `--native` is a
`poe2-native-localization-candidate/v1`, and `--legacy` is the prior `stat_lines.json`. Appends only
unambiguous whole-line translations selected by actual CSD branches while leaving existing templates
untouched.

## Supplements and corrections: `supplement-lines`

```sh
mise run pobr:supplement-lines -- --request /absolute/request.json --out .cache/fresh-supplement-lines
```

Request schema is `pobr-supplement-lines-request/v1`:

| Field | Meaning |
| --- | --- |
| `target` | `{game: "poe2", game_patch, realm, locale}` |
| `base` | `{file, bytes, sha256}` of base `stat_lines.json` (`{src, en}` rows only; output rows with `origin` cannot be fed back as base because edits are cumulative) |
| `meta` | Optional `{file, bytes, sha256}` of base `_meta.json`; writes updated `_meta.json` when provided |
| `game_package` | `{file, repository, tag, asset, bytes, sha256}` (`pobr-game-<patch>.zip` supplying `data/<patch>/overlay/stat_descriptions.json`) |
| `edits` | `{file, bytes, sha256}` of [`curation/display-supplements.json`](../curation/display-supplements.json) |
| `official` | Optional (`zh-CN` only; requires `meta`): newest-first array of RePoE `repoe-release-input/v1` ZIPs (`{file, repository, tag, asset, bytes, sha256, member, manifest_sha256}`, e.g. `member: "stat-descriptions/china/"`) |

Processing order:

0. **Official layer** (when `official` is given): verifies root `repoe-release-input/v1` manifest and
   the exact four files required by the frozen reader (`descriptions.json`, `diagnostics.json`,
   `manifest.json`, `source-lock.json`), requires `realm: "china"`, converts `[A|B]`->`B`, `[A]`->`A`,
   `[A|]`->empty, literal `\n`->newline, groups by English, and reconciles against base:

   | Decision | Rule |
   | --- | --- |
   | `confirmed` | Official translation set equals base set |
   | `revised` (`revised-partial` if overlapping) | Sets differ: official rows replace all base rows for that English |
   | `kept-pairing-incomplete` | Sets differ, but the frozen reader excluded a branch or whole record (`nonunique-implicit-default` / `missing-simplified-chinese-group`), so official set may be incomplete: keep base |
   | `added` | Absent from base, matches a current game template, and all paired stat IDs belong to that template |
   | `skipped-not-game-template`, `skipped-other-stats` | Not a current game template or stat IDs differ: skipped |
   | `skipped-unresolved-markup` | Stray `[` / `]` remains after `plain()`: keep base |

   Precedence: official sources (newest first) -> historical base -> project supplements. Official rows
   never carry `origin`.
1. **`corrections`**: applies reviewed matching-locale groups whose `from` matches a base `{src, en}`
   verbatim, writing `to` with `origin`. Yields to official text (`superseded-by-official`) except for
   `official-typo-format-fix` (replacing literal `\` with `\n` without changing wording) and
   `non-template-shadow-fix` (keeping Chinese `src` verbatim while removing or redirecting a non-template
   shadowing `from.en` to a target template `to.en`). Already-present `to` rows log `already-in-base`.
2. **`entries`**: evaluates `kind: "stat-line"` records against current game templates and exact
   `identity.stats` (`retired` if gone, `official` if base already supplies that English,
   `covered-by-correction` if supplied by a correction, otherwise appended as `{src, en, origin}` as
   `supplemented`; `based_on` mismatch flags `needs_review`).
3. Outputs sort by `(src, en)` matching base JSON formatting (2-space indent, trailing newline). If
   nothing applies, output is byte-identical to base:

```json
{"src": "羁绊： 你受到的增益消减速度减慢 10%", "en": "Bonded: Buffs on you expire 10% slower", "origin": "agent"}
```

When `meta` is given, `_meta.json` appends `supplements` (data pins and counts only, no code digests so
refactors do not churn outputs) and, when `official` is used, an `official` block ahead of `supplements`
recording realm, source pins, optional `client` capture metadata (matched by hash, marking `game_patch`
and `realm` under `declared.not_verified`), reader stats, and counts.

`receipt.json` (`pobr-supplement-lines-receipt/v1`) logs requests, inputs, implementation digests
(`supplement-lines.mjs`, `display-supplements.mjs`, `official-lines.mjs`), counts, and per-row decisions.
Because parsing the ~200 MB CSD package takes ~9 s and ~1.3 GB RSS, both `pobr:supplement-lines` and
`release:regenerate` run with `--max-old-space-size=6144`.

## Replay

`mise run release:historical-replay` replays archived display files from the pinned `locale/0.5.5.8-1`
checkout and recipes, comparing outputs byte-for-byte against published Releases. Non-regenerable members
and exit conditions live in each historical recipe's `frozen` / `composed_evidence` entries.
