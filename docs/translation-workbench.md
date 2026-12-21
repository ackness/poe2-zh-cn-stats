# Native Translation Workbench

(Note: the underlying module [`src/translation-workbench.mjs`](../src/translation-workbench.mjs) retains
its earlier Chinese heading inside emitted reports; documentation uses "native" and "translation
workbench" throughout.)

`curation/native-translations.json` stores manual or agent supplements while keeping the original
official catalog immutable. `reports/native-translation-worklist.json` is a committed human-readable
worklist snapshot recording the input catalog digest (not a full game locale pack).
`reports/native-regional-candidates.json` lists source entries missing from the target table; these may
reflect realm or version differences and must not be labeled China-exclusive solely from a Simplified
Chinese path.

Trade stat supplements still live in `curation/translations.json`. This workbench handles native names,
skill descriptions, and other entries with explicit `table`/`field`/`ID` identities—never conflating
trade IDs with native IDs and never generating gameplay values or affix relations.

## Inspecting and updating

Example request (replace paths and digests with real pinned inputs):

```json
{
  "schema": "poe2-translation-workbench-request/v1",
  "catalogs": [
    {"manifest": "/path/to/catalog/manifest.json", "sha256": "<full manifest SHA-256>"}
  ],
  "edits": "/path/to/repository/curation/native-translations.json",
  "previous": "/path/to/previous/workbench.json"
}
```

Omit `previous` on the initial run. You may supply `zh-CN`, `zh-TW`, and multiple realms in one run,
with at most one active catalog per realm/locale (merge multiple tables through the catalog producer
first rather than overwriting sequentially).

```sh
mise exec -- node src/cli.mjs workbench --config request.json --out .cache/workbench/new
mise exec -- node src/cli.mjs workbench-list --file .cache/workbench/new/workbench.json --status pending --locale zh-CN
mise exec -- node src/cli.mjs workbench-list --file .cache/workbench/new/workbench.json --status draft
mise exec -- node src/cli.mjs workbench-list --file .cache/workbench/new/workbench.json --status regional-review --limit 20
```

Outputs include `workbench.json`, `queues.json` (IDs by status), a concise `report.md`, `worklist.json`,
`regional-candidates.json`, a copy of the edits input, compact `supplements.json`, the request, and a
final manifest. The output directory must be inside this repository's `.cache` and must not yet exist;
the command makes no network calls, never overwrites prior directories, and never alters `CURRENT`.
Updated `worklist.json` and `regional-candidates.json` may be committed as
`reports/native-translation-worklist.json` and `reports/native-regional-candidates.json`, keeping heavy
evidence in `.cache` or a pinned data branch. Snapshots preserve input identity and do not claim
production adoption.

Sync data and evidence between hosts via Git; pass only commits, paths, and digests in messages. The
reader imposes no fixed JSON size cap while verifying manifest byte counts, SHA-256 digests, and
rejecting files whose size changes during reading.

v1/v2 catalog behavior is preserved. v3 manifests must also pin the sibling raw `verification.json`
whose `{bytes, sha256}` matches `fk_verification` in the catalog. The reader reads one raw `Buffer` per
input and passes it to `createCatalogLookup(catalog, {game_patch, realm, locale, verification})` to
verify FK structure and binding projections independently—never substituting re-stringified JSON or
blindly trusting an accepted flag. The sidecar stays in its input directory (`sources[].fk_verification`
records only filename/bytes/digest). Null observed source `patch`/`realm` fields are never backfilled
from target identity.

When a new catalog arrives, rerun with the same `edits` and `previous`. Temporarily absent realms,
changed English/context, and retired entries keep their history without emitting stale supplements.

## JSON fields

| Field | Meaning |
| --- | --- |
| `official_translation.status` | `available` (usable official translation), `missing` (matched native row still English/empty), `unverified` (unresolved source/template/pairing), `not-applicable` (empty English) |
| `official_translation.reason` | Exact catalog diagnostic; raw translation and physical row remain preserved |
| `translation` | Optional agent/human supplement with author, note, review, source catalog, and patch |
| `translation_review` | Draft, reviewed, rejected, or needs-review due to source/format change |
| `workflow_status` | `pending`, `draft`, `needs-review`, `supplemented`, `official`, `source-review`, `not-applicable`, `retired` |
| `agent_eligible` / `agent_blocker` | Whether the current English is eligible for independent supplementation, or why not |
| `regional_scope` | Target realm, observed source realm (nullable), source-difference reason; `exclusive` remains unverified `null` |
| `effective_translation` | Official text first, then a fully compliant reviewed supplement; otherwise `null` |
| `supplement_differs` | Whether a new official translation differs from a retained supplement |
| `seen_in` | Observation history of this exact English/context across catalogs |

"No usable translation" does not mean "official missing". Missing rows, FK-binding failures,
parameter/reference conflicts, and non-Han proper names go to `source-review` rather than asking agents
to guess facts. Internal placeholders (`[DNT…]`, `[UNUSED]`, `WIP`, `TBD`, `NAME`, `???`) are kept
verbatim and excluded from supplementation. Only explicitly supported parameter formats are eligible,
preserving reference keys, parameter counts/signs, and literal numbers.

## Agent supplements

Copy exact `entry_id`, `identity`, `english`, and `context` from the worklist and set `based_on` from
`current` into `entries` in `curation/native-translations.json`:

```text
entry_id: full digest from the worklist (never reuse after wording changes)
identity: {game, realm, locale, table, field, id}
english / context: preserved verbatim
based_on: {game_patch, catalog_sha256}
text: agent or human translation
origin: agent | human
author: actual author / model ID
note: translation basis and open questions
status: draft | reviewed | rejected
review: null or {by, note}
```

Agents translate only the supplied full English using established terminology for the same realm and
locale, preserving parameters and markup links. Never pass Traditional-to-Simplified conversion off as
official Simplified Chinese, and never infer game mechanics from display text. New agent translations
start as `draft` (visible for review, never returned by lookup APIs) and move to `reviewed` with an
explicit reviewer and note. The repository's two initial drafts translate historical `Freezing Pulse`
`WebsiteDescription` rows for `zh-CN` and `zh-TW` using each locale's `DisplayedName`, without claiming
applicability to current skill mechanics.

`createSupplementedLookup({bytes, sha256}, edits)` returns an explicit supplement-aware lookup requiring
`game_patch`, `realm`, `locale`, plus exact `table`/`field`/`id`/`english`/`context` for supplements,
returning `origin: 'official' | 'agent' | 'human' | null` without altering `createCatalogLookup`'s
official-only behavior. PoBR never silently loads drafts.

Official translations always take precedence while retaining historical agent text and diff flags.
Catalog digest/version changes trigger re-review; English or context changes produce a new `entry_id`
and retire the old entry rather than auto-applying it.

## Compact reviewed runtime interface (v1)

Display/scope consumers can import the standalone runtime interface from `src/translation-workbench.mjs`,
already wired into the [display-texts producer](pobr-locale-producers.md#display-texts-display_textsjson)
(PoBR imports published locale artifacts via `pipeline/data.lock.json` rather than running producers
directly):

```js
import { exportReviewedSupplements, createReviewedSupplementLookup } from './src/translation-workbench.mjs';

// `bytes` is the raw catalog Buffer; `sha256` must come from a trusted pinned manifest.
// Pass v3 `verification` raw sidecar Buffer (omit for v1/v2).
const inputs = [{ bytes: catalogBytes, sha256: catalogSha256, verification: originalVerificationBuffer }];
const runtime = exportReviewedSupplements(inputs, editsDocument);
// Wire format: JSON.stringify(runtime) + '\n' (UTF-8, compact).
const lookup = createReviewedSupplementLookup(inputs, { bytes: runtimeBytes, sha256: trustedRuntimeSha256 });
lookup({ game_patch: '0.5.5.5', realm: 'international', locale: 'zh-CN',
  table: 'ActiveSkills', field: 'WebsiteDescription', id: 'exact-native-id',
  english: 'Exact supplied English', context: { GrantedEffect: 'exact-context' } });
```

`inputs` must cover every source declared by the runtime bundle (at most one active catalog per
realm/locale). On load, catalog digests, runtime bundle SHA-256, and v3 sidecars are validated before
indexing. Exact runtime JSON shape (`source` is a 0-based index into `sources`, preserving original
string/number `id` types and full `context` objects including `null` values):

```json
{
  "schema": "poe2-reviewed-native-supplements/v1",
  "status": "candidate",
  "production_ready": false,
  "sources": [{
    "game": "poe2", "game_patch": "0.5.5.5", "realm": "international", "locale": "zh-CN",
    "catalog_sha256": "<64 lowercase hex>",
    "verification": {"bytes": 335031638, "sha256": "<64 lowercase hex>"}
  }],
  "records": [{
    "source": 0, "entry_id": "<64 lowercase hex>",
    "table": "ItemClasses", "field": "Name", "id": "synthetic-fixture",
    "english": "Flask", "context": {}, "text": "药剂",
    "origin": "agent", "author": "fixture-agent", "note": "Synthetic example only",
    "status": "reviewed", "review": {"by": "fixture-reviewer", "note": "Synthetic example review"}
  }]
}
```

v1/v2 sources set `verification: null`; empty `records: []` is valid. Any stale pin, unknown/duplicate
source, out-of-range index, duplicate identity, missing reviewer, draft record, digest mismatch,
parameter/number conflict, or unverified binding rejects the entire bundle. `entry_id` is the UTF-8
SHA-256 of recursively key-sorted JSON for `[identity, english, context]`.

Queries require explicit `game_patch`/`realm`/`locale` (cross-scope throws). Official text always wins
(`origin: 'official'`), followed by exact-match reviewed supplements (`reason: 'reviewed-supplement'`,
`origin: 'agent' | 'human'`), and otherwise the official fallback with `origin: null`.

Replay compact exports from the same pinned request:

```sh
mise exec -- node src/cli.mjs workbench-export --config request.json --out .cache/workbench/runtime-replay
```

This writes `supplements.json`, `request.json`, and `manifest.json`
(`poe2-reviewed-native-supplements-manifest/v1`) pinning file digests, edits SHA, and all seven producer
modules (ignoring `previous`). Output `supplements.json` matches the full workbench byte-for-byte.

## Display supplements and origin markers

Display texts outside the native catalog—plus line-level fixes to shipped `stat_lines.json`—live in
[`curation/display-supplements.json`](../curation/display-supplements.json)
(`poe2-display-supplements/v1`, validated by `src/pobr/display-supplements.mjs`):

- PoBR modifier templates (`kind: "stat-line"`): English templates present in game `stat_descriptions`
  but absent from both the trade catalog and `stat_lines.json`.
- Missing native names (`kind: "monster-name"`): `MonsterVarieties.Name` for minions, spectres, and
  companions.
- `corrections`: row-level fixes over the base `stat_lines.json` (e.g. English prefixes left in `src` or
  literal backslashes in official text that should be newlines).
- Reviewed patch-pinned display batches (`base_names`, `gem_text` including `commands`, and
  `display_labels` including `specific_skills`; see [RELEASING.md](../RELEASING.md#new-game-patch)).

Official text always takes precedence over project supplements. Every supplement carries `origin`
(`agent` or `human`); even verbatim reuse of official wording is paired by this project and never
labeled `official`. Only `reviewed` records enter locale packages. When official text arrives later, the
supplement stops shipping while retaining its record and origin; if upstream deletes the English, the
record becomes `retired`.

Record shape in `entries`:

```text
entry_id: SHA-256 of canonical JSON (sorted keys, compact, unescaped non-ASCII) of `identity`
identity: stat-line -> {game: "poe2", realm, locale, kind, english, stats} (sorted unique stat IDs)
          monster-name -> {game: "poe2", realm, locale, kind, table: "MonsterVarieties", field: "Name", english}
ids: null for stat-line; list of MonsterVarieties IDs for monster-name
based_on: {game_patch, game_package: {repository, tag, sha256}, stat_descriptions_sha256}
text: translation (nullable while unreviewed)
origin: agent | human        basis: see below        author: model ID, GitHub handle, or deterministic generator ID
note: rationale and remaining uncertainties
status: draft | reviewed | rejected          review: null for draft; {by, note} otherwise
confidence: optional high | medium | low (self-assessment, informational only)
```

`basis` values (informational provenance): `official-same-id-branch`, `official-same-text`,
`official-composed`, `official-terms`, `poe1-official`, `community`, `own`.

Each group in `corrections` has `correction_id` (lowercase slug), `locale`, `member: "stat_lines.json"`,
`rows: [{from: {src, en}, to: {src, en}}]` (`from` must match a base row exactly), `origin`, `basis`
(`official-terms`, `official-same-text`, `official-typo-format-fix` where replacing each `\` with `\n`
leaves `from` and `to` byte-identical, or `non-template-shadow-fix` keeping Chinese `src` byte-identical
while clearing/redirecting a non-template shadowing `from.en`), `author`, `note`, `evidence`, `status`,
and `review`. Corrected rows carry `origin` in the output because they are no longer verbatim base bytes.

Format checks on `reviewed` stat-line translations and corrected rows: placeholder tokens must match
English verbatim (`{0}`, `{0:+d}`), literal numbers outside placeholders must match, line count must
match (using real `\n`), no literal backslashes or leading/trailing whitespace, and no stray `{`, `}`,
or `#`. Monster names must contain Chinese text with no newlines or placeholders.

Review policy: `reviewed` requires `review.by` and `review.note`. An Opus-class model review may mark
records `reviewed` with `review.by` set to the model ID (e.g. `claude-opus-5-5`) and `review.note`
stating what was checked; drafts produced by translation models always start as `draft`; human rewrites
switch `origin` to `human`.

Producer behavior across events:

| Event | stat-line (`pobr:supplement-lines`) | monster-name (`pobr:display-texts` `names`) | corrections |
| --- | --- | --- | --- |
| Official text arrives later | Base already has that English: base wins (`official`) | Catalog row or official names/tables match target English: official wins, supplement `superseded` (`retired` if English changed) | Base already `to`: `already-in-base`; English-changing fix when base has `to.en`: `superseded` |
| Our correction already supplies that English | `covered-by-correction` (no duplicate row) | — | — |
| Official text exists elsewhere in the same locale pack | Base already has that English (`official`) | Present in `stat_lines`, `passive_names`, catalog official values, or another official monster name: `official-elsewhere` (omitted) | — |
| Official text disappears again | Supplement ships again | Supplement ships again | Applies again |
| Official name targets stale English | — | Official name skipped (`english-differs`); supplement ships if matching target English | — |
| English or context changes | `retired` (new English gets new `entry_id`) | Supplement English != target English: `retired` | English stays but translation changed: `superseded` (base wins) |
| Game removes English | `retired` | ID absent from game package: `retired` | `retired` |
| `based_on` differs from pinned game package | Still evaluated by English + stat IDs; flagged `needs_review` | Still evaluated by target English; flagged `needs_review` | — |

Output origin markers are documented in
[PoBR locale producers](pobr-locale-producers.md#supplements-and-corrections-supplement-lines):
supplemented/corrected rows in `stat_lines.json` carry `origin`, `display_texts.json` carries optional
`origins`, and `_meta.json` carries `supplements`. Rows without `origin` come from the base or official
sources (for instance, `vagrant-soul/poe2-en-cn-dict` originates from the WeGame China client unpack and
is treated as China-realm client text unless evidence shows otherwise).

Since `locale/0.5.5.5-4`, `zh-TW` `display_texts.json` (`GemEffects.SupportText`,
`ActiveSkills.Description`, `MonsterVarieties.Name`) comes from official international Traditional
Chinese tables. Remaining `zh-TW` text and missing IDs are converted from `zh-CN` via OpenCC inside PoBR
(converted supplements remain supplements; this repo does not emit `zh-TW` supplement rows).

Trade-ID gaps remain in `curation/translations.json` (see
[ongoing translation worklist](trade-dictionary.md#ongoing-translation-worklist)), using the same
`origin`/`status`/`review` fields with a `manual_` prefix.

## China-realm exclusive content

Realm and language are independent axes. `china/zh-CN`, `international/zh-CN`, and `international/zh-TW`
for the same ID/English are three distinct entries and must never be conflated. Confirmed China-realm
facts must come from a China catalog; never rewrite an international `target-missing-key` into a
China-realm claim.

Current Windows observations keep source `patch`/`realm` as `null`. Accepted text bound to an
international target proves only target applicability; source-only rows stay in `regional-candidates`
for review. Confirming "China-exclusive" requires independent realm/version evidence rather than script,
directory name, row counts, or absence from a single target. This workbench never changes item
usability, numeric stats, affix membership, or source approvals.
