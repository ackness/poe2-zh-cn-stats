# Simplified Chinese Dictionary Generation (`locale-producer`)

`src/pobr/locale-producer.mjs` projects a pinned community dictionary and this repository's template
bundle into PoBR's Simplified Chinese dictionary files (`base_items`, `classes`, `mods`,
`passive_names`, `rare_words`, `skills`, `stat_lines`, `words`, and `_meta.json` under `i18n/zh-CN/`).
It is an offline projection only: it makes no network calls, modifies no trade snapshot or published
directory, and does not certify source acceptance. Dependencies are limited to
`src/pobr/legacy-translation-merge.mjs`, `src/strict-json.mjs`, and Node built-in modules.

## Example (0.5.5.5): pinned generation

The following shows how `0.5.5.5` was built; manifests and counts differ for other patches.

The `zh-cn-dictionary` job in `release/regenerate/0.5.5.5.json` pins the generation manifest used for
`0.5.5.5` (`handoff/locale-generation-shaman-mantle-20261103/input-manifest.json` at `9aba3687`).
Historical replay regenerates those 9 files and compares them byte-for-byte against
`inputs/locale-0.5.5.5/`. To inspect the exact inputs locally:

```sh
mise run release:historical-replay
```

The command prints the historical checkout path; `.cache/regenerate/` stores each recipe's regeneration
receipt and ZIP.

## Direct invocation

```sh
mise exec -- node src/pobr/locale-producer.mjs \
  --manifest <input-manifest.json> --manifest-sha256 <manifest-sha256> \
  --input-dir <input-dir> --out <new-output-dir>
```

All four flags are required; the output directory must not exist yet and its parent directory must exist.

The `poe2-locale-generation-input/v1` manifest records `profile`, `target`, `identity` (repository and
commit of the community dictionary and template bundle), `inputs`, and optional `expected_files`. Keys
under `inputs` are paths **relative to `--input-dir`**, not relative to the manifest. Each entry has
`bytes`, `sha256`, and `source`:

- `source.url`: fetched from that URL (containing a full commit SHA, never a floating `HEAD`);
- `source.repository` + `source.path` with `source.revision: "producer-commit"`: read from a separately
  pinned producer commit.

The caller places each input in `--input-dir` and verifies byte length and SHA-256. The producer then
re-verifies the manifest, complete input list, every input pin, source identity, projection/layering,
and `expected_files` (when present) before writing outputs; on failure, any newly created output
directory is removed.

Two `profile` modes are supported:

- `legacy`: requires only `dictionary/<file>` (the ten dictionary files) and `templates.json`, writing
  a new `_meta.json` from the supplied dictionary and template identities. It is reusable for another
  pinned source, without claiming patch acceptance.
- `retained-selected`: requires four additional pinned evidence inputs. It verifies generated counts and
  identities against separately pinned legacy metadata, verifies input and intermediate pins for the 140
  native-paired additions, then layers selected literal translations and checks final pins. Original
  metadata and the three original selection blocks are preserved verbatim rather than re-labeled as
  freshly generated. Example (`0.5.5.5`): 27,896 historical pairs + 140 native pairs + 6 selected
  literal translations (two existing plus four Shaman Mantle aliases from `curation/curated.json`),
  totaling 28,042 entries.

Pins for the 9 output `i18n/zh-CN/*.json` files and `generated/translation-audit.json` are written to
`files` in `receipt.json`; the receipt also records schema, `target`, `profile`, manifest digest, input
pins, source identity, and per-layer counts, with no host paths or timestamps.

`projectLegacy`, `layerSelectedPairs`, and `produceLocale` are also exported as functions. Selecting new
native translations from actual CSD branches uses a separate entry point (`pobr:stat-lines`; see
[PoBR locale producers](pobr-locale-producers.md#stat-line-translations-stat_linesjson)); feeding an
older selection receipt into this pinned profile only composes it and does not re-select. Traditional
Chinese files and `display_texts.json` are not generated here.

For current locale publication and base file references, see [RELEASING.md](../RELEASING.md#new-game-patch).
