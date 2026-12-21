# Trade Dictionary: Collection, Curation, and Consumption

The GGG/Tencent trade catalogs, fractured-modifier reuse, and PoE2DB gap-filling form a standalone trade
dictionary. For native client language tables, name catalogs, and PoBR locale packages, see the
[documentation index](README.md).

## Usage

Local development runs through `mise`. `mise.toml` requests `node = "latest"` and `mise.lock` pins the
resolved stable version (aligned with PoBR); `npm` ships with that Node release. On a fresh clone, run
`mise trust` and `mise install --locked`. To upgrade explicitly, run
`mise lock --bump --platform linux-x64,macos-arm64 node` and commit the updated lock without implicitly
mutating `package-lock.json` or historical receipts. Use `npm run refresh` to generate a local trade
snapshot (historical snapshots live on `locale/0.5.5.8-1`).

```sh
mise run setup
mise run check
```

`setup` installs dependencies from `package-lock.json` with `--ignore-scripts` (needs network once).
`check` runs tests and verifies locale base pins and display curation offline. GitHub Actions uses the
same pinned Node version and tasks. Always invoke commands through `mise` (`mise run <task>` or
`mise exec -- <command>`).

Refresh official trade catalogs and configured PoE2DB pages:

```sh
mise exec -- npm run refresh
```

Fetch only the official trade catalogs without touching PoE2DB:

```sh
mise exec -- npm run refresh -- --trade-only
```

`--trade-only` builds a new snapshot without PoE2DB evidence (coverage may drop rather than silently
reusing older pages). Each successful refresh creates a new snapshot directory and switches
`data/CURRENT`. Older local snapshots remain available for comparison.

After editing matching rules or manual curation, rebuild offline from the saved raw responses:

```sh
mise exec -- npm run build
mise exec -- node src/cli.mjs check
mise run report
```

Published snapshots are never mutated in place. `build` creates a new candidate from the active (or
specified) `data/snapshots/<ID>`, preserves original fetch timestamps, records `rebuilt_from`, and
switches `CURRENT` only after every check succeeds. Builds targeting `.cache` candidates never
auto-activate.

Successful activation also syncs `curation/translations.json`: new gaps are appended while resolved and
retired items preserve their status and manual notes. A copy is stored inside the snapshot for
traceability; if the worklist was edited concurrently during publication, rebuild rather than overwriting
edits.

`mise exec -- node src/cli.mjs check` verifies SHA-256 and byte lengths of raw responses inside the local
snapshot, then regenerates outputs offline and compares them byte-for-byte.

### Resuming after interruption

Fetched candidates live in `.cache/candidate-<timestamp>/`. If either official catalog fails to fetch,
the candidate will not activate. If fetching succeeded but parsing/generation failed, fix rules and reuse
the exact saved responses without re-downloading:

```sh
mise exec -- npm run build -- --snapshot .cache/candidate-<timestamp>
mise exec -- node src/cli.mjs check --snapshot .cache/candidate-<timestamp>
mise exec -- node src/cli.mjs activate --snapshot .cache/candidate-<timestamp>
```

Activation accepts only verified candidates inside `.cache/` and switches `data/CURRENT` atomically.

## Data layout

```text
curation/trade-sources.json          Official endpoints and bounded PoE2DB page list
curation/overrides.json              High-priority sourced manual overrides
curation/translations.json           Editable ongoing translation worklist (open + history)
curation/curated.json                Hand-maintained numbered templates and rare-word patches
src/cli.mjs                          CLI entry (refresh / build / check / report / activate)
src/trade/                           Fetch, pairing, gap-filling, generation, verification
test/trade/                          Offline behavioral regression tests
data/CURRENT                         Active local snapshot directory name
data/snapshots/<timestamp>/
  manifest.json                      URLs, fetch times, response digests, checksums, failures
  raw/*.json.gz                      Verbatim GGG / Tencent responses (not re-serialized)
  raw/*.html.gz                      Successfully fetched PoE2DB raw HTML pages
  raw/*.txt.gz                       Fetched robots.txt
  generated/
    dictionary.json                  Primary table: one row per full ID + English branch
    pairs.json                       Deduplicated text pairs retaining IDs and methods
    coverage.json                    Per-stage, per-category coverage and diagnostics
    unresolved.json                  Unresolved ID / English branches with reasons
    conflicts.json                   Cross-source wording differences, conflicts, overrides
    source-issues.json               Download or HTML extraction diagnostics
    poe2db-evidence.json             Extracted bilingual candidates and structured evidence
    overrides.json                   Verbatim manual overrides used for this snapshot
    translations.json                Snapshot worklist, adoption decisions, manual records
    curated.json                     Verbatim curated templates used for this snapshot
    templates.json                   Numbered templates, provenance, conservative exclusions
```

Example primary record:

```json
{
  "id": "explicit.stat_3299347043",
  "category": "explicit",
  "english": "# to maximum Life",
  "chinese": "# 生命上限",
  "method": "trade",
  "reason": null,
  "evidence": [
    {
      "source": "trade-cn",
      "id": "explicit.stat_3299347043",
      "text": "# 生命上限"
    }
  ]
}
```

**The primary key is the full `(id, english)` pair, never `id` alone.** One trade ID can have multiple
English branches, and one English string can translate differently across categories. Never collapse the
table into `Map(id, chinese)` or blindly take the first translation.

Unresolved rows have `chinese: null`, `method: "unresolved"`, and an explicit `reason` (never empty
strings or guessed fallbacks). `#` is the trade placeholder; the primary table does not convert it to
game stat IDs or `{0}` numbered templates (see numbered templates below).

## Consuming from other repositories

This is a version-pinnable **JSON data dependency**, not an npm SDK or runtime translation service.
Consumers need none of this repository's Node dependencies—read generated JSON at build time, bundle
what you need, and never hit the network at runtime.

### Pin a commit and read

Read `data/CURRENT` and the snapshot it names from the same pinned commit or historical tag (such as
`locale/0.5.5.8-1`); production builds must never track floating `main`. This section covers only the
standalone trade dictionary; PoBR's full language delivery uses `locale/<patch>-<n>` GitHub Releases
([RELEASING.md](../RELEASING.md)).

Save as `example.mjs` in your consumer repo and run `node example.mjs third_party/poe2-zh-cn-stats`:

```js
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
const snapshot = fs.readFileSync(path.join(root, 'data/CURRENT'), 'utf8').trim();
const dictionary = JSON.parse(fs.readFileSync(
  path.join(root, 'data/snapshots', snapshot, 'generated/dictionary.json'), 'utf8',
));
if (dictionary.schema_version !== 1 || dictionary.snapshot !== snapshot) {
  throw new Error('Unsupported or inconsistent dictionary');
}
const normalize = text => text.replace(/\s+/gu, ' ').trim();
const key = (id, english) => JSON.stringify([id, normalize(english)]);
const index = new Map(dictionary.entries
  .filter(row => row.chinese !== null)
  .map(row => [key(row.id, row.english), row.chinese]));
const translate = (id, english) => index.get(key(id, english)) ?? english;

console.log(translate('explicit.stat_3299347043', '# to maximum Life'));
// # 生命上限
```

This looks up templates only and does not substitute `#` with game values. Keep English on misses; never
match approximate wording or stat suffixes. Callers without a trade ID must verify an English string has
only one Chinese candidate across categories (`pairs.json` preserves multi-candidate groups and IDs).

Public consumption needs no token. For a private fork, use a read-only deploy key, fine-grained
`Contents: read` token, or GitHub App in CI—never embed credentials in frontend bundles. Bundling
translations remains subject to upstream source terms.

### Numbered templates export and curated entries

Consumers needing `{0}` numbered templates can read `generated/templates.json` directly:

```text
schema_version: 1
snapshot: current snapshot ID
templates: [{src, en, kind: "curated" | "trade", provenance}]
words: [{english, chinese, note, source_url}]
excluded: records excluded from safe auto-conversion with reasons
curated_sha256: SHA-256 of curated template input
```

- `src` is the Chinese numbered template and `en` is the English numbered template. Auto-conversion
  accepts only zero or one `#`, emitting `{0:d}` while keeping signs, literal numbers, and conditions;
  ambiguous bidirectional pairs, numeric mismatches, multi-slot templates, and unsupported bracket syntax
  land in `excluded`.
- `kind: "trade"` comes from the trade table and does not guarantee an official source (full provenance
  is preserved). Whitespace-distinct matchable templates are kept distinct.
- `kind: "curated"` holds hand-reviewed numbered templates supporting multiple parameters, strings, and
  nested captures. `words` provides fallback rare-name word patches (`rareWords[english] ??= chinese`).

[`curation/curated.json`](../curation/curated.json) currently contains 15 curated templates and 1
rare-word patch (`Maelstrom -> 漩涡`), each with original wording, parameter numbering, and immutable
source URLs (passive point singular/plural, weapon-set skill points, jewel socket effects, Bonded
prefixes, granted skills, radius/connected jewel conditions, plus four line aliases for Shaman Mantle
flask blocks without auto-splitting other multiline blocks).

Curation file responsibilities:

| File | Purpose |
| --- | --- |
| `curation/translations.json` | Fill missing translations for existing trade ID + English branches; automatically yields when a reliable source catches up |
| `curation/overrides.json` | Explicit high-priority overrides for existing trade entries |
| `curation/curated.json` | Non-trade text, reviewed multi-parameter/string templates, and rare-word patches |

After editing `curation/curated.json`, run `mise exec -- npm run build` and `mise run check`. Parameter
index sets and formats must match between Chinese and English, numbered contiguously from `0` (reordering
with evidence allowed; supports `{0}` string/nested and `{0:d}` numeric captures only).

Consumer guidelines:
- Pin a commit at build time (same commit for `data/CURRENT` and exports), recording commit, snapshot,
  and SHA-256; never query GitHub at runtime.
- Validate `schema_version === 1`, snapshot match, and parameter index parity before use; fail closed.
- Check conflicts using your own matching rules when merging into an existing dictionary; prefer
  replacing only Chinese wording while keeping your English template/parameter format, and log
  replacements/exclusions. Never stitch together `excluded` entries manually.

Trade snapshots do not provide full base item, skill, class, passive, or affix names, and trade stat IDs
are not engine calculation stat IDs. Translation coverage is not parser or calculation coverage.

## Pairing and source precedence

Native client stat descriptions enter separately via the
[native client descriptions intake](native-localization.md) and never alter the trade pairing precedence
or trade worklists below:

1. **Direct official pairing (`trade`)**: identical full ID (including `|` enum suffixes), unique
   distinct text on both sides, Han characters in Chinese, matching placeholder count. Duplicate
   identical rows deduplicate; distinct branches are never paired by array index. `pseudo` aggregate
   stats are excluded.
2. **Explicit-affix reuse (`explicit-reuse`)**: used only when Tencent lacks the full `fractured.*` ID
   and a directly paired `explicit.*` with the same stat suffix and identical English exists without an
   existing fractured conflict. Records stay `fractured.*` while pointing evidence to `explicit.*`.
3. **PoE2DB gap-filling (`poe2db`)**: extracted from embedded JSON modifier pools or detail cards
   carrying underlying Stats (never executing remote JavaScript), paired by non-localized structure,
   mod family, level, type, tags, value ranges, keywords, and scope—never display names, page order, or
   locale cache hashes. Replaces only explicitly marked numeric segments.
4. **Manual fallback (`manual-fallback`)**: from `curation/translations.json`, used only when the stages
   above leave an entry unresolved; yields automatically when reliable sources catch up without deleting
   the manual record.
5. **Explicit manual override (`manual`)**: from `curation/overrides.json`, overriding all other stages
   with a required reason and source (logged in `conflicts.json`).

PoE2DB candidates apply only on exact whitespace-normalized English match, unique Chinese candidate, and
matching placeholder count; they never overwrite resolved official translations. Source wording conflicts
stay reported rather than flattened by majority vote. Structural pairing is not full semantic proof,
especially with repeated numeric slots.

## Maintaining remaining gaps

Native names and descriptions use the [translation workbench](translation-workbench.md)
([`reports/native-translation-worklist.json`](../reports/native-translation-worklist.json),
[`curation/native-translations.json`](../curation/native-translations.json),
[`reports/native-regional-candidates.json`](../reports/native-regional-candidates.json)).
`curation/translations.json` below handles trade IDs exclusively.

### Ongoing translation worklist

[`curation/translations.json`](../curation/translations.json) is the everyday maintenance table (initial
265 gaps; check `mise run report` for live counts). Resolved entries remain in the table so manual notes
can be audited against new upstream sources.

Edit only these fields (plus the optional provenance fields below); never edit `id`/`english` to move a
translation:

- `manual_chinese`: manual translation (`null` or empty string means none).
- `manual_note`: verification rationale (required whenever `manual_chinese` is provided; may hold
  research notes while pending).
- `manual_source_url`: optional HTTPS source URL (`null` when translated without an external link; never
  fabricate URLs).

Optional provenance and review fields (when omitted, defaults to reviewed human translation):

- `manual_origin`: `agent` or `human` (default `human`; `agent` rows require `manual_status` and
  `manual_author`).
- `manual_basis`: `official-same-id-branch`, `official-same-text`, `official-composed`,
  `official-terms`, `official-same-stat-other-category`, `client-dictionary-same-line`, `poe1-official`,
  `community`, or `own`.
- `manual_author`: model ID, GitHub handle, or deterministic generator ID (e.g.
  `zh-supp-plan generator (deterministic)`).
- `manual_status`: `draft`, `reviewed`, or `rejected` (default `reviewed`). Only `reviewed` entries are
  adopted; drafts and rejected rows remain `pending` (rejected rows skip translation format checks).
- `manual_review`: `null` or `{by, note}` (required for `reviewed` and `rejected`; Opus-class model
  reviews may record their model ID such as `claude-opus-5-5`—see
  [display supplements and origin markers](translation-workbench.md#display-supplements-and-origin-markers)).

Adopted rows record `{source: "manual-fallback", reason, url, origin[, basis, author, review]}` in
`evidence` and `templates.json` `provenance`. Official or PoE2DB translations still win, keeping the
manual row with `manual_differs: true`.

`status`, `chinese`, `method`, `reason`, `manual_differs`, and `evidence` are recomputed by the
generator. `chinese` is an output field—put manual translations in `manual_chinese`:

```json
{
  "id": "crafted.stat_1301765461",
  "english": "#% to Maximum Chaos Resistance",
  "manual_chinese": "#% 混沌抗性上限",
  "manual_note": "Verified meaning, percentage sign, and placeholder order",
  "manual_source_url": null
}
```

| `status` | Meaning |
| --- | --- |
| `pending` | No usable translation yet |
| `manual` | Using manual fallback (`method: "manual-fallback"`) |
| `automatic` | Resolved by GGG/Tencent pairing, fractured reuse, or PoE2DB |
| `override` | Using an explicit entry from `curation/overrides.json` |
| `retired` | This exact ID + English pair no longer exists in the English catalog (archived, not applied) |

Update rules:
- `mise exec -- npm run refresh` reconciles against fresh sources (CI runs offline checks only and never
  scrapes on a schedule).
- New upstream translations take precedence; disagreements set `manual_differs: true` and log into
  `conflicts.json` without erasing manual notes.
- If an upstream source disappears later, matching manual entries resume automatically (stale automatic
  translations never act as silent fallback).
- If English wording changes for an ID, the old row retires and a new `pending` row is created.
- Duplicate rows, non-Chinese text, missing notes, or placeholder mismatches fail generation before
  switching `CURRENT`. Commit reviewed `curation/` edits; keep generated snapshots local.

### Expanding sources and explicit overrides

Inspect `unresolved.json`, `conflicts.json`, and `source-issues.json` first so missing categories or
duplicate branches are not mistaken for missing translations.

- **Add supplementary pages**: edit `poe2db.pages` in `curation/trade-sources.json` (each slug maps to
  `/us/<slug>` and `/cn/<slug>` on confirmed public pages), then run `mise exec -- npm run refresh`.
- **Override an official or supplementary translation**: add an entry to `curation/overrides.json` with
  exact ID, English branch, Chinese text, matching placeholder count, reason, and HTTPS source, then run
  `mise exec -- npm run build` and `mise run check`:

```json
[
  {
    "id": "explicit.stat_3299347043",
    "english": "# to maximum Life",
    "chinese": "# 生命上限",
    "reason": "Verified wording and placeholder order against official trade catalog",
    "source_url": "https://poe.game.qq.com/api/trade2/data/stats"
  }
]
```

## Coverage metrics

- `entries`: total full `(id, english)` records.
- `fully_resolved_ids`: IDs whose English branches all have candidate translations.
- `distinct_english` / `covered_english`: deduplicated English strings across trade categories and how
  many have candidates.
- `stages`: cumulative coverage across official trade, fractured reuse, PoE2DB, `overrides`, and
  `manual`.

Fractured reuse raises ID coverage without adding distinct English strings. Trade coverage excludes full
skill descriptions, passive names, and quest text; native catalogs and pinned locale packs are tracked
separately.

## Sources and access boundaries

- GGG: <https://www.pathofexile.com/api/trade2/data/stats>
- Tencent: <https://poe.game.qq.com/api/trade2/data/stats>
- PoE2DB: <https://poe2db.tw/> (`/us/` and `/cn/` paths)

Requests run serially with at least a 1-second delay for PoE2DB and an identifiable `User-Agent`. Only
configured bounded pages are fetched—no site crawling, no login credentials, no redirect following, no
CAPTCHA bypass, and no automatic retries on HTTP `403` or `429`. On refusal, stop further page fetches
and record diagnostics in the snapshot.

Each run reads PoE2DB's `robots.txt`; if its rules change from the reviewed baseline, supplementary
fetching stops for maintainer review (`robots.txt` is not a license, nor does wiki licensing grant
whole-dataset redistribution rights).

PoE2DB is optional: access failures are logged while allowing snapshot generation from complete official
catalogs. Conversely, a missing official catalog, zero non-`pseudo` entries, or unparseable embedded JSON
fails the candidate without switching `CURRENT`.

Official trade endpoints carry no numeric game patch (`Last-Modified` and fetch times are not patch
versions, so `game_patch` is `null`; never assume China, international, and PoE2DB are on the same
patch). Raw HTML is stored compressed as evidence only and scripts are never executed. Game text and
assets remain property of their respective owners; this project is unaffiliated with GGG, Tencent, or
PoE2DB.
