# Documentation Index

Choose an entry point by task. `mise.toml` is authoritative for commands; code and regression tests are
authoritative for formats and behavior. Layout, editable vs. frozen boundaries, validation, and PR
conventions live in [AGENTS.md](../AGENTS.md).

## Locale packages (PoBR `locale/<patch>-<n>` Releases)

| Goal | Guide |
| --- | --- |
| Publish a new patch locale package, rehearse locally, or replace published files | [RELEASING.md](../RELEASING.md) |
| Inspect legacy v1/v2 release configs, regeneration recipes, and receipt fields | [Historical release config reference](release-config.md) |
| Produce PoBR display texts, `zh-TW` name sidecars, stat lines, and supplements | [PoBR locale producers](pobr-locale-producers.md) |
| Add non-trade stat-line/monster supplements or correct shipped stat lines | [Display supplements and origin markers](translation-workbench.md#display-supplements-and-origin-markers) |
| Generate or replay the Simplified Chinese base dictionary | [Simplified Chinese dictionary generation](locale-generation.md) |
| Inspect accepted language source records | [Language source ledger](../sources/README.md) |

## Local trade dictionary

| Goal | Guide |
| --- | --- |
| Refresh trade catalogs, fill missing translations, or refine templates | [Trade dictionary guide](trade-dictionary.md) |
| Consume trade modifier translations from another repository | [Consuming from other repositories](trade-dictionary.md#consuming-from-other-repositories) |

## Native client text

| Goal | Guide |
| --- | --- |
| Pair native names, skill descriptions, and display fields | [Native display catalog](native-catalog.md) |
| Pair native stat descriptions (CSD) | [Native client descriptions intake](native-localization.md) |
| Review native-text supplements and realm differences | [Native translation workbench](translation-workbench.md) |

## Cross-repository

The three-repository split (`ackness/repoe`, `ackness/poe2-zh-cn-stats`, `ackness/pobr`), Release
formats, local three-repo testing, and PoBR adoption live once in PoBR's
[cross-repo contributor guide](https://github.com/ackness/pobr/blob/master/docs/cross-repo-guide.md)
and [data architecture](https://github.com/ackness/pobr/blob/master/docs/data-architecture.md); open
gaps live in [PoBR data status](https://github.com/ackness/pobr/blob/master/docs/data-status.md).
