# Native Display Catalog

`src/native-catalog.mjs` exports `poe2-native-catalog/v1` on top of RePoE's physical table readers. Its
input is `poe2-native-catalog-request/v1`, sharing `language`, `localized`, and `english` with
[native names](#native-names-native-names) below. Optional `tables` restricts the run to the tables
acquired so far; when omitted, all nine tables are required. `english[].tables` must own the selected
scope with exactly one owner per table, allowing real Simplified Chinese sources to start with a narrow
Words/Ascendancy subset without claiming coverage of the remaining tables.

```sh
mise exec -- node src/native-catalog.mjs --config /absolute/catalog-request.json --out .cache/catalog/fresh
mise exec -- node --test test/native/
```

All native catalog modules under `src/` are covered by offline unit tests and verification checks; update
them as needed and record implementation digests (see [AGENTS.md](../AGENTS.md#layout)).

Exports write only to a fresh `.cache` directory inside this checkout. `manifest.json` pins the byte
length and SHA-256 of `catalog.json` and `request.json`; pin the consumer commit and external manifest
digest before reading a catalog rather than treating a locally recomputed hash as source approval.

The 18 explicit display columns are:

| Table | Columns |
| --- | --- |
| BaseItemTypes | Name, Inflection |
| ActiveSkills | DisplayedName, Description, ShortDescription, WebsiteDescription |
| Mods | Name |
| Words | Text2, Inflection |
| Characters | Name, Description, TraitDescription |
| Ascendancy | Name, FlavourText |
| PassiveSkills | Name, FlavourText |
| ItemClasses | Name |
| AlternateQualityTypes | Description |

Asset paths, AI scripts, stable IDs, and arbitrary string columns are never treated as translations.
Some translated columns in the schema still declare `localized: false`; the export preserves that
original declaration and determines language from the pinned manifest's explicit language and actual raw
resource path. Per-table `bindings.english/localized` preserve independent source manifests, raw
resources, original digests, and full `source_column`, `physical_fields`, and schema metadata. Both
sides must share the same game, patch, realm, and schema; differing client identities require explicit
correspondence evidence first.

`records` retains one complete record per source identity and display field across selected tables,
including nulls, missing rows, and conflicts. The primary key is `[table, key_field, id, field]`;
physical rows serve only as intra-package evidence. `Words` uses its per-patch unique `HASH32` while
verifying matching `Text` and `Wordlist` on both sides, without assuming hash permanence across patches.
`context` preserves raw disambiguation fields (`Words` `Text`/`Wordlist`, mod `Domain`/`GenerationType`,
character `IntegerId`/`BaseClass`, ascendancy `ClassNo`/`Character`, passive `PassiveSkillGraphId`);
foreign-key row indices remain for PoBR to resolve against its facts package. Display metadata never
becomes calculation rules, usability, or stat values.

`templates` retains parameter indices, raw formats, signs, occurrence counts, UTF-16 spans, raw bracket
markup and keys, literal numbers, and `#` slots. Parameter reordering is allowed; mismatches in format,
repeat count, sign, referenced key, or literal numbers keep both sides' raw text, mark the record
`unresolved`, and fall back to English on lookup. Unknown format strings are stored as lexical metadata
for shared renderers rather than silently rewritten to `{0:d}`. Bracket contents stay lexical evidence;
scripts do not execute game links or dev notes. Empty, one-sided, or untranslated inflections are stored
verbatim without inferring grammatical forms.

`createCatalogLookup(catalog, {game_patch, realm, locale})` validates scope, duplicate identities, full
physical-row coverage, translation status, and template metadata before returning a lookup function:

```js
const lookup = createCatalogLookup(catalog, {
  game_patch: '0.5.5.5', realm: 'international', locale: 'zh-TW',
});
const result = lookup({
  table: 'Words', field: 'Text2', id: 4053401100, english: 'Dire',
});
// result = {status: 'translated' | 'fallback', text, reason, ids}
```

The supplied English must still match the current identity. Without an ID, callers may query by exact
table/field/English plus optional exact disambiguation `context` (such as `context: {Wordlist: 1}`);
every matching record must be usable and yield one unique translation. Even a single untranslated
homonym blocks choosing another translation; `conflicts` records both multi-translation and partially
untranslated groups. Lookups do not normalize case, whitespace, branches, or IDs and never substitute
parameters; consumers must not drop these constraints to perform fuzzy matches.

Existing `poe2-native-names/v1` continues providing the original nine name columns and exclusion/conflict
contract. Stricter checks in the newer catalog never rewrite old sidecars; PoBR decides display adoption
and upgrades separately. Generating or testing a catalog does not prove app loading, full Chinese
coverage, China-realm values, source approval, or production adoption.

## Observed client and target binding (v2)

`poe2-native-catalog-request/v2` uses the same `language` / `tables` / `localized` / `english` fields
while explicitly reading `repoe-localized-tables/v2`. This path currently requires index paths declaring
`Simplified Chinese`, keeps `game_patch` and `realm` as `null` in the source, and retains v1's
same-patch/same-realm constraints. v2 inputs carry full-column Simplified Chinese rows in `tables.json`
and full-column default rows from the same observation in `default-tables.json`. Both payloads plus
`target_binding.json`, `transfer-receipt.json`, `target-lock.json`, and `wire-observations.json` must be
verified against an external pinned manifest (at most 128 MiB per payload, 256 MiB total). The input
decoder method is `stdlib-memory-schema-decoder/v2`; Mac ingest method and receipts stay separate and
never claim re-decoding via the legacy PyPoE producer. Original index paths are preserved verbatim,
checked case-insensitively only for canonical path equivalence, rejecting duplicate case aliases and
never migrating raw pins onto rewritten paths.

Target English packages are still explicitly specified and pinned per table. Standalone `target_binding`
uses `stable-key-current-english-all-nontext/v1`, declaring the known target `game`/`patch`/`realm` and
per-table manifest, payload, raw resource, schema, and raw column-definition digests (`columns[].schema`,
including uninterpreted schema attributes). The lexical `localized` flag does not govern the 18 mutable
display columns; all other physical fields (including `Words.Text`, `Wordlist`, and unknown fields) are
explicit non-text comparison fields.

The reader recomputes physical columns, typed values, row bounds, and all target pins across all three
sides to derive the full accept/reject set independently rather than trusting booleans in a receipt:

- Identical default raw and target raw bytes establish a `resource-bound` correspondence while still
  checking all decoded rows, unique keys, and Simplified Chinese non-text columns.
- Otherwise, matching keys, all required current target English text, and all explicit non-text/structural
  values establish a `record-bound` correspondence.
- Duplicate keys never pick the first row; missing keys, changed current English, non-text differences,
  or inconsistent receipts never produce a target translation. Rejected groups, all physical row
  references on every side, and text/context candidates are preserved; forged receipts, missing records,
  or pin mismatches fail generation.

Output `poe2-native-catalog/v2` (and `manifest/v2`) puts the explicit target runtime identity in
top-level `game_patch` / `realm`, while `observed_client` and raw source provenance remain `null` and
the full `target_binding` receipt stays separate. Matching foreign-key row indices provide physical
evidence for this display rule only; they do not infer referenced-object semantics, China-realm stats,
or whole-client version equivalence.

`createCatalogLookup(catalog, {game_patch, realm, locale})(query)` keeps the same API and return shape.
Rejected v2 records become `unresolved` with reason `target-binding-rejected`, preserving detailed
`applicability.reason_codes` and full duplicate/missing candidates under `candidates.default/localized/english`.
Accepted unique records do not duplicate identical English three times (row references live in the
binding receipt); when `candidates` is absent, original single `text`/`context` fields remain intact.
English lookups treat every current English candidate of a duplicate target key as an unresolved blocker
even when `row.english === null`; scope/literalMap projections must preserve these null blockers and
markup-stripped aliases.

The initial pinned v2 module closure is five files under `src/`: `native-catalog.mjs`,
`native-names.mjs`, `strict-json.mjs`, `native-catalog-binding.mjs`, and `native-localization.mjs` (Node
stdlib only, adding no CSD renderer or DAT decoder). Replaying that historical v2 batch requires pinning
and verifying all five files before importing the lookup API. The current six-module closure is
described below; older v1 three-module evidence must be replayed with its own pinned source rather than
mixing closures. Synthetic fixtures prove interfaces only; formal Simplified Chinese coverage is
verified against the real nine-table package.

## Current Simplified Chinese FK binding (v3)

Current published catalogs use `poe2-native-catalog-request/v3`, `poe2-native-catalog/v3`, and
`poe2-native-catalog-manifest/v3`. The entry point remains `native-catalog.mjs`; adding
`native-catalog-fk-binding.mjs` forms the six-module producer/lookup closure (historical replay uses the
original checkout). The v3 reader validates both data and FK bindings, and the producer digest records
provenance.

v3 reads `repoe-localized-tables/v3` under `stable-key-pinned-fk-structure/v1`, verifying reference
closures across three isolated namespaces: source default, source localized, and target. Covered
relations involve `BaseItemTypes`, `Mods`, `Characters`, `AlternateQualityTypes`, and their
`ItemVisualIdentity` / `ModType` / `Stats` dependencies—not generic semantic inference over arbitrary
foreign keys. Physical columns, types, stable keys, list order/duplicates, nulls, non-text scalars, and
full reachable constraints must match, and cycles must pass closure verification before acceptance; a
matching key, matching row number, or partial match never substitutes for structural binding. The policy
uses the pinned community reader's language fallback interpretation and keeps
`official_client_semantics_verified: false`.

Output adds `verification.json` storing the full three-sided inputs required for re-verification.
Manifest file pins must match `fk_verification` in the catalog, and the lookup entry requires its raw
`Buffer`:

```js
const lookup = createCatalogLookup(catalog, {
  game_patch: '0.5.5.5', realm: 'international', locale: 'zh-CN',
  verification: originalVerificationBuffer,
});
```

On load, raw byte length and SHA-256 are verified first, then FK bindings are independently rebuilt and
compared against the catalog projection; missing/wrong sidecars or forged accepted projections are
rejected. Rejected records, English homonym null blockers, full context, and lookup fallbacks are
retained; re-stringified JSON must never replace raw-file verification.

In the pinned `0.5.5.5` Simplified Chinese artifact (58,588 fields across 18 columns), lookup yields
25,097 `translated` and 33,491 `fallback`—a measurement of that pinned catalog, not whole-game
localization coverage. Observed client patch/realm remain `null`, and binding to `0.5.5.5/international`
does not certify the observed client or China-realm numeric values. PoBR consumes `display_texts.json`
projected from this catalog (see
[PoBR locale producers](pobr-locale-producers.md#display-texts-display_textsjson)); large sidecars stay
build-time/offline verification inputs and never ship to player bundles.

## Native names (`native-names`)

`src/native-names.mjs` pairs English facts and explicit language facts offline (same game, patch, realm,
and schema) to produce `poe2-native-names/v1` without modifying trade snapshots or `CURRENT`:

```sh
mise exec -- node src/native-names.mjs --config /absolute/name-request.json --out .cache/names/fresh
```

Request schema is `poe2-native-name-request/v1`: `language` is `Traditional Chinese` or
`Simplified Chinese`; `localized: {manifest, sha256}` points to RePoE `repoe-localized-tables/v1`;
`english` is an array of `{manifest, sha256, tables}` supporting `repoe-native-facts/v4` or
`repoe-native-tables/v1` with exactly one owner per table across `BaseItemTypes`, `ActiveSkills`,
`Mods`, `Words`, `Characters`, `Ascendancy`, `PassiveSkills`, `ItemClasses`, and
`AlternateQualityTypes`. Every manifest and payload is checked against its external digest before
parsing and re-checked afterward to ensure inputs did not change.

`names.json` preserves English, translated text, physical rows on both sides, and source manifests per
table, field, and original identity. Eight tables pair by exact `Id`; because `Words.Text` has
duplicates, `Words` pairs by per-patch unique `HASH32` plus exact `Text` and `Wordlist` rather than
treating physical row indices as stable IDs. Nulls, missing rows, untranslated strings, and conflicting
translations for the same English string are separated into `excluded` / `conflicts`; English-only
consumers must not pick arbitrarily among conflicts. This command never fetches network data, guesses
translations, converts between Simplified and Traditional Chinese, or certifies numeric applicability.
Traditional Chinese names enter PoBR via `pobr:names` (see
[PoBR locale producers](pobr-locale-producers.md#traditional-chinese-names-three-zh-tw-id-files)).
