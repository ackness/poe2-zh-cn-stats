# Contributing

Thanks for helping. This page says what a pull request needs; [AGENTS.md](AGENTS.md) has the layout,
commands, validation and conventions, [docs/](docs/README.md) indexes the guides, and agent contributors
can use the [locale-workflow skill](.agents/skills/locale-workflow/SKILL.md).

## What fits this repository

- Translation fixes and reviewed additions for English, Simplified Chinese and Traditional Chinese:
  edit the files in [`curation/`](curation/) as the [trade dictionary guide](docs/trade-dictionary.md) and
  the [workbench guide](docs/translation-workbench.md) describe, with a source for every claim.
- Bug fixes in the producers, checks and release tooling.
- Not accepted: other languages, or functionality beyond producing this language data. Decoding, game
  facts and visual atlases belong to [RePoE](https://github.com/ackness/repoe); evergreen rules,
  `pobr-pack`, calculation and display wiring belong to [PoBR](https://github.com/ackness/pobr).

## Cross-repository changes (external contributors)

You do **not** need push or release permissions in any repository to verify a change end to end across
`repoe`, `poe2-zh-cn-stats`, and `pobr`:

1. Rehearse a local locale build against a published or local `repoe-facts-<patch>.zip` and a sibling
   PoBR checkout (writes only under `.cache/`; never tags or publishes):
   ```sh
   mise run locale:publish -- --facts /path/to/repoe-facts.zip --pobr-repo /path/to/pobr
   ```
   For fully offline rehearsal, pass `--offline --china-text <tag>=/path/to/china.zip --compat-seed /path/to/seed.zip` (or `--china-text none`). See [RELEASING.md](RELEASING.md#local-rehearsal).
2. Feed the resulting `.cache/release/locale-publish/.../pobr-locale-<patch>.zip` into your sibling
   PoBR checkout and run `mise run audit:display` in PoBR to verify runtime display. See PoBR's
   [cross-repo contributor guide](https://github.com/ackness/pobr/blob/master/docs/cross-repo-guide.md).
3. Open separate, cross-linked PRs in dependency order:
   - Land `ackness/repoe` first if new client facts are needed → maintainer publishes `facts/<patch>-<n>`.
   - Land `ackness/poe2-zh-cn-stats` next → maintainer publishes `locale/<patch>-<m>`.
   - Land `ackness/pobr` consumer updates (and maintainers adopt the new Release in `pipeline/data.lock.json`).

## Before you open a pull request

1. Install [mise](https://mise.jdx.dev/), then run `mise trust`, `mise install --locked` and `mise run setup`.
2. Run the checks for your change type (see [AGENTS.md](AGENTS.md#validation-by-change-type));
   `mise run check` is the minimum.
3. Keep one problem per pull request. Say why in the description and list what you ran.

`sources/` is a frozen provenance ledger (never edit it); published `locale/<patch>-<n>` Releases are
immutable and updated forward by maintainers via `mise run locale:publish` ([RELEASING.md](RELEASING.md)).

Game text, raw responses and web content belong to their owners; contributing does not grant new rights
to them.
