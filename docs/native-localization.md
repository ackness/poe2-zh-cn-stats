# Native Client Descriptions Intake

The `native` command generates `poe2-native-localization-candidate/v1` from a pinned
`repoe-native-descriptions/v1` package. Calculation stat IDs, original description context, and trade
IDs stay separate. It makes no API requests, reads neither `data/CURRENT` nor manual worklists, and
never activates snapshots. Output is written only to stdout; the caller chooses the destination file.

```sh
mkdir -p .cache/native
mise run native:candidate -- \
  --facts /path/to/repoe-description-package \
  --expected-manifest-sha256 <trusted-manifest-sha256> > .cache/native/candidate.json
mise run native:check -- \
  --facts /path/to/repoe-description-package \
  --expected-manifest-sha256 <same-trusted-manifest-sha256> \
  --candidate .cache/native/candidate.json
```

The external digest must come from a separately verified version record; hashing an untrusted package on
the spot does not authenticate its provenance. The reader validates the full file inventory and the size
and SHA-256 of all three payloads before parsing the retained bytes. It verifies raw `source-lock`
bytes, selected source, `game`/`realm`/`patch`, resource inventory, root files, record ranges, stat
index, language/handler summaries, and specific diagnostic branch references. Duplicate JSON keys,
invalid Unicode, out-of-range numbers, file symlinks, missing/cyclic/overly deep includes, unknown
branch fields, or inconsistent evidence fail reading immediately. File depth is checked as a graph so
repeated includes do not expand exponentially. Limits: at most 128 raw files, 64 MiB raw resources,
256 MiB package payload, and 64 JSON nesting levels. These checks verify integrity of the pinned facts
package only; they do not re-decode or certify raw client files. `producer` must be a non-empty
file/SHA-256 map. Candidate checking opens files non-blockingly and validates regular file type and size
via the file descriptor, immediately rejecting FIFOs without blocking on a writer. Non-serializable
values fail loudly.

Each description pairs only the implicit default language and explicit `Simplified Chinese` within the
same file and same record. Conditions, limits, ordered handlers, parameter indices/formats/occurrences,
and explicit signs must match; parameter reordering is permitted. Parameter numbering follows pinned
PyPoE `66d1` (`TranslationString._set_string`): each template starts `next_index` at `0`, explicit `{k}`
uses `k` and sets `next_index = k + 1`, and `{}` / `{:fmt}` takes `next_index` then increments it by `1`
(so `{}` after `{1}` refers to `2`). This projection is used solely for pairing comparison; emitted raw
templates, tokens, positions, and branch references are never rewritten—consumers render explicit
parameters via a shared renderer. Only default format, `d`, `-d`, and `+d` are accepted, with indices
verified `< stat_ids.length`. `d` / `-d` do not add `+` to positive numbers; `+d` denotes an explicit
plus sign. Parameters are never substituted and formatters are never evaluated here. `{{` / `}}` are
literal braces and do not consume automatic indices, while lexer syntax diagnostics from the native
package are preserved intact and block pairing rather than being patched away. Both ASCII `+`/`-` and
Unicode minus `−` are retained in explicit sign comparison so negative signs are never treated as
unsigned. Both sides must match uniquely; multiple branches are never paired positionally. Literal
number mismatches, missing Chinese text, duplicate candidates, unresolved placeholders, or declared
Chinese text without Han characters are retained in `excluded`, alongside original source diagnostics.
This establishes structurally consistent candidates only, not semantic proof of every translation.

Outputs preserve:

- `pairs`: ordered `stat_ids`, raw English and Chinese templates, conditions, limits, handlers, parameter
  formats, source file/record/language-group/branch coordinates on both sides, and raw UTF-16 byte spans.
- `excluded`: safely unpaired source locations, reasons, and related branches; no guessed translations,
  default qualities, or fabricated parameters.
- `input`: exact input manifest digest, source, and upstream producer fingerprint; numeric patch and
  realm are never inferred from language.
- `consumer`: fingerprints of root-level `src/` modules (command entry and native catalog library;
  subdirectories such as `src/trade/` loaded by `cli.mjs` are excluded), `package.json`,
  `package-lock.json`, and Node version, enabling pinned offline replay.

The implicit default language remains marked implicit default; treating it as English is a project
convention rather than claiming an explicit `lang "English"` in the client. International-client
Simplified Chinese remains international-realm text evidence and never proves China-realm values, patch,
or sheet outputs. Real-world verification covers both international candidates and a China client
capture: the 2026-11-05 owner China capture (`client:capture` receipt `e557ccbe…`, index `1fa59396…`,
executable `0.5.5.172`, declared patch `0.5.5.5`) produced 27 CSDs via RePoE `descriptions:candidate`
with realm `china` (`manifest.json` `4dfca51f…`), accepted verbatim by the frozen reader: 24,844 pairs
and 1,408 exclusions (`literal-number-mismatch` 625, `unmatched-branch-signature` 556,
`unresolved-template-syntax` 167, `missing-simplified-chinese-group` 40, `nonunique-branch-signature`
14, `no-han-in-declared-chinese` 6) in ~9 s and 1.3 GB RSS. The official layer of
`pobr:supplement-lines` consumes this package to produce official `zh-CN` stat lines (see
[PoBR locale producers](pobr-locale-producers.md#supplements-and-corrections-supplement-lines)). Reader
limits stay unchanged: `descriptions.json` is ~199 MB, close to the 256 MiB ceiling, so larger China
packages fail loudly if they exceed the cap.

`stat_ids` are native ID lists; file/record/branch coordinates are evidence addresses within that exact
manifest, not cross-version entity IDs. Full raw facts remain in the input RePoE package for offline
generation and traceability. Production builds select only the needed IDs, languages, and contexts
instead of shipping the full description archive to browser runtimes, while retaining complete input
digests and source addresses. Lookups must bind to actual description source and context rather than
collapsing into `Map(english, chinese)` or blindly taking the first entry: identical phrasing, multi-stat
lines, and local vs. inherited descriptions legitimately coexist with distinct meanings.

This exporter does not apply include overrides, `no_description` suppression, formatters, or quality
scope rules, does not run numeric handlers, and never invents mappings between trade IDs and native stat
IDs. `pairs` cannot be merged directly into legacy `generated/templates.json`, whose matching and
parameter contracts still apply. These candidates supply PoBR's native display integration while keeping
existing trade tables, manual overrides, and conflict workflows maintainable.

`native-check` re-exports and compares full candidate bytes, requiring identical inputs, scripts, and
Node version; script updates should yield fresh candidates. It never modifies input packages, worklists,
existing candidates, or active snapshots. All candidates declare `production_ready: false`; publication
still requires separate source, semantic, and consumer verification and respects GGG's rights over game
text.
