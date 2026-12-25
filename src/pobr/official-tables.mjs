// Official display text from client tables (`official_tables` of pobr:display-texts): a pinned RePoE
// input package (repoe-release-input/v1) holds a default (English) and a localized table package
// (repoe-native-tables/v1, repoe-localized-tables/v1) decoded from one client. Per scope
// `<Table>.<Field>` and id (the table's Id column), newest source first:
// - pair the localized row and the default row of the same package by Id;
// - adopt the localized value only if the source's default English equals the target English of the
//   pinned game package byte for byte, the value is nonempty, differs from the English and has Han;
// - write [targetEnglishRaw, localizedRaw]; markup stays raw (the consumer renders it).
// Ids that fail are omitted, never written as null: in PoBR null means "show English", which would
// block zh-TW from falling back to converted zh-CN. Every reason is counted for the receipt.
// Realm is recorded apart from language: official zh-CN is China-client text, zh-TW international.
import { displayTemplate } from '../native-catalog.mjs';
import { canonical, nativeBytes } from '../native-localization.mjs';
import { readZip } from '../release/stored-zip.mjs';
import { strictJson } from '../strict-json.mjs';
import { HEX64, sha256 as digest } from './pinned.mjs';

export const INPUT_SCHEMA = 'repoe-release-input/v1';
export const GEM_DESCRIPTIONS_SCHEMA = 'repoe-gem-descriptions/v1';
export const NAME_SCOPE = 'MonsterVarieties.Name';
export const ITEM_CLASS_SCOPE = 'ItemClasses.Name';
export const GEM_SCOPES = ['GemEffects.SupportText', 'ActiveSkills.Description'];
export const TABLE_SCOPES = [...GEM_SCOPES, NAME_SCOPE, ITEM_CLASS_SCOPE];
export const NAME_SCOPES = ['BaseItemTypes.Name', 'Characters.Name', 'Ascendancy.Name', 'PassiveSkills.Name'];
export const INTERNATIONAL_NAME_SCOPES = [...NAME_SCOPES, 'ActiveSkills.DisplayedName'];
export const TABLE_REALMS = { 'zh-CN': 'china', 'zh-TW': 'international' };
const LANGUAGES = { 'zh-CN': 'Simplified Chinese', 'zh-TW': 'Traditional Chinese' };
const FORMATS = { default: 'repoe-native-tables/v1', localized: 'repoe-localized-tables/v1' };
const SPEC_KEYS = ['repository', 'tag', 'asset', 'bytes', 'sha256', 'default', 'default_manifest_sha256', 'localized',
  'localized_manifest_sha256', 'scopes'];
const DIRECTORY = /^(?:[A-Za-z0-9_.-]+\/)+$/u;
const require = (ok, message) => { if (!ok) throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const han = text => /\p{Script=Han}/u.test(text);
// Brackets of the [A|B] / [A] markup must pair up: a new form in the English fails loudly instead of
// shipping, a localized value that breaks them is not adopted.
// Contract 1.3 allows exactly [A] and [A|B] with a non-empty key A, so [A|B|C], [] and [|B] are
// problems too (the consumer would show "B|C").
// For target English only, tolerate a single-word `Key|Display]` client typo where GGG omitted
// the opening `[` (e.g. PoE2 1.0.1 `blazing_vortex`: `[Return|Returning] Projectile|Projectiles]`),
// while leaving intact `[...]` links (including multi-word keys like `[Two Words|Display]`)
// untouched and keeping localized strings strictly validated.
const MISSING_OPEN_LINK = /(^|[^[\]|A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]*)\|([^[\]|<>{}\r\n]+)\]/gu;

function normalizeMissingOpenLinks(text) {
  let out = '';
  let plainStart = 0;
  let index = 0;
  while (index < text.length) {
    if (text[index] === '[') {
      const close = text.indexOf(']', index + 1);
      const nextOpen = text.indexOf('[', index + 1);
      if (close < 0 || (nextOpen >= 0 && nextOpen < close)) {
        return out + text.slice(plainStart);
      }
      out += text.slice(plainStart, index).replace(
        MISSING_OPEN_LINK,
        (_match, prefix, key, display) => `${prefix}[${key}|${display}]`,
      );
      out += text.slice(index, close + 1);
      index = close + 1;
      plainStart = index;
    } else {
      index++;
    }
  }
  out += text.slice(plainStart).replace(
    MISSING_OPEN_LINK,
    (_match, prefix, key, display) => `${prefix}[${key}|${display}]`,
  );
  return out;
}

export function markupProblem(text, { allowMissingOpenBracket = false } = {}) {
  const checked = allowMissingOpenBracket ? normalizeMissingOpenLinks(text) : text;
  let open = -1;
  for (let index = 0; index < checked.length; index++) {
    const character = checked[index];
    if (character === '[') {
      if (open >= 0) return 'nested-bracket';
      open = index;
    } else if (character === ']') {
      if (open < 0) return 'unmatched-bracket';
      const parts = checked.slice(open + 1, index).split('|');
      if (parts.length > 2) return 'extra-separator';
      if (!parts[0]) return 'empty-key';
      open = -1;
    }
  }
  return open >= 0 ? 'unmatched-bracket' : null;
}

/**
 * The fields of one official table source (a recipe job entry; a request adds `file`). Returns the
 * spec. When `{ exact: true }` is set, rejects unknown fields (the recipe form).
 */
export function validateTableSpec(spec, label, { exact = false } = {}) {
  require(object(spec) && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(spec.repository ?? '') && typeof spec.tag === 'string' && spec.tag
    && /^[A-Za-z0-9_.-]+\.zip$/u.test(spec.asset ?? '') && Number.isSafeInteger(spec.bytes) && HEX64.test(spec.sha256 ?? '')
    && ['default', 'localized'].every(side => DIRECTORY.test(spec[side] ?? '')
      && spec[side].split('/').slice(0, -1).every(part => part !== '.' && part !== '..') && HEX64.test(spec[`${side}_manifest_sha256`] ?? ''))
    && spec.default !== spec.localized,
  `${label}: needs repository, tag, asset (*.zip), bytes, sha256, default and localized (directories ending in /) with their manifest_sha256`);
  require(Array.isArray(spec.scopes) && spec.scopes.length && new Set(spec.scopes).size === spec.scopes.length
    && spec.scopes.every(scope => TABLE_SCOPES.includes(scope)), `${label}: scopes lists distinct scopes of ${TABLE_SCOPES.join(', ')}`);
  if (exact) require(Object.keys(spec).every(key => SPEC_KEYS.includes(key)), `${label}: fields are ${SPEC_KEYS.join(', ')}`);
  return spec;
}

// One table package of the input archive: exactly manifest.json plus the files it pins, each equal to
// the root manifest's pin; the manifest equals its pinned SHA-256 and has the expected format.
function tablePackage(archive, rootFiles, directory, manifestSha256, side, asset) {
  const manifestRaw = archive.get(`${directory}manifest.json`)?.raw;
  require(manifestRaw && digest(manifestRaw) === manifestSha256, `${asset}: ${directory}manifest.json differs from the pinned ${side}_manifest_sha256`);
  const manifest = strictJson(manifestRaw);
  require(object(manifest) && manifest.format === FORMATS[side] && object(manifest.files) && object(manifest.source_identity),
    `${asset}: ${directory} is not a ${FORMATS[side]} package`);
  const expected = ['manifest.json', ...Object.keys(manifest.files)].map(name => directory + name).sort();
  const present = [...archive.keys()].filter(name => name.startsWith(directory)).sort();
  require(JSON.stringify(present) === JSON.stringify(expected) && Object.keys(manifest.files).includes('tables.json'),
    `${asset}: ${directory} must hold manifest.json and exactly the files it pins (with tables.json)`);
  for (const name of present) {
    const raw = archive.get(name).raw, local = name.slice(directory.length);
    require(object(rootFiles[name]) && rootFiles[name].bytes === raw.length && rootFiles[name].sha256 === digest(raw),
      `${asset}: ${name} differs from its root manifest pin`);
    if (local !== 'manifest.json') require(manifest.files[local].bytes === raw.length && manifest.files[local].sha256 === digest(raw),
      `${asset}: ${name} differs from its ${directory}manifest.json pin`);
  }
  return { manifest, manifestSha256, tables: strictJson(archive.get(`${directory}tables.json`).raw) };
}

// Map id -> field value (string or null) of one table; an Id seen twice maps to undefined (ambiguous).
function column(tables, table, field, label) {
  const body = tables[table];
  require(object(body) && Array.isArray(body.rows), `${label}: no ${table} table`);
  const values = new Map();
  for (const row of body.rows) {
    const { Id: id } = row?.values ?? {};
    require(typeof id === 'string' && Object.hasOwn(row.values, field), `${label}: ${table} rows need Id and ${field}`);
    const value = row.values[field];
    values.set(id, values.has(id) ? undefined : typeof value === 'string' ? value : null);
  }
  return values;
}

/**
 * Read one pinned input package. Returns {source (provenance for the receipt), scopes: Map scope ->
 * {english: Map id -> value, localized: Map id -> value}}. The localized package must be the
 * locale's language and realm (zh-CN: china; zh-TW: international); the default package the same realm.
 */
export function readOfficialTables(zipRaw, spec, locale) {
  const archive = readZip(zipRaw, name => name === 'manifest.json' || name.startsWith(spec.default) || name.startsWith(spec.localized));
  return readOfficialTablePair(archive, spec, locale);
}

// Check the selected-source binding as well as the shared lock hash. The default and localized
// source entries name different resources in that lock; matching realm labels alone is not enough.
// RePoE's default source may omit the language or declare English explicitly.
const defaultEnglish = source => !Object.hasOwn(source, 'language') || source.language === 'English';

function verifyTableSource(raw, identity, directory, language) {
  require(raw && digest(raw) === identity.source_lock_sha256, `${directory}: source-lock.json does not match the capture`);
  const lock = strictJson(raw);
  const selected = lock?.schema_version === 1 && object(lock.sources) && Object.hasOwn(lock.sources, identity.source)
    ? lock.sources[identity.source] : null;
  require(object(selected) && selected.kind === 'official-client-resource-candidate'
    && ['game', 'realm', 'game_patch'].every(key => selected[key] === identity[key])
    && (language === 'English' ? defaultEnglish(selected) : selected.language === language)
    && canonical(selected.acquisition) === canonical(identity.acquisition)
    && digest(nativeBytes(selected)) === identity.selected_source_sha256,
  `${directory}: selected source in source-lock.json does not match the table identity`);
}

// The facts candidate has already bounded the ZIP read and checked its root identity.
export function readOfficialTablePair(archive, spec, locale, { strictIdentity = false } = {}) {
  const realm = TABLE_REALMS[locale];
  require(realm, `official_tables: no official table source for ${locale}`);
  const rootRaw = archive.get('manifest.json')?.raw;
  require(rootRaw, `${spec.asset}: no root manifest.json`);
  const root = strictJson(rootRaw);
  require(object(root) && root.schema === INPUT_SCHEMA && object(root.files), `${spec.asset}: expected a ${INPUT_SCHEMA} manifest`);
  if (strictIdentity) for (const directory of [spec.default, spec.localized]) {
    const expected = ['manifest.json', 'source-lock.json', 'tables.json'].map(name => directory + name);
    const inventory = names => JSON.stringify([...names].filter(name => name.startsWith(directory)).sort());
    require(inventory(Object.keys(root.files)) === JSON.stringify(expected) && inventory(archive.keys()) === JSON.stringify(expected),
      `${spec.asset}: ${directory} ZIP and root manifest must list exactly manifest.json, source-lock.json and tables.json`);
  }
  const english = tablePackage(archive, root.files, spec.default, spec.default_manifest_sha256, 'default', spec.asset);
  const localized = tablePackage(archive, root.files, spec.localized, spec.localized_manifest_sha256, 'localized', spec.asset);
  const identity = localized.manifest.source_identity;
  require(identity.language === LANGUAGES[locale], `${spec.asset}: ${spec.localized} is ${identity.language}, not ${LANGUAGES[locale]}`);
  require(identity.realm === realm, `${spec.asset}: ${spec.localized} is realm ${identity.realm}; official ${locale} needs realm ${realm}`);
  const defaultIdentity = english.manifest.source_identity;
  require(defaultIdentity.realm === realm && (strictIdentity ? defaultEnglish(defaultIdentity) : defaultIdentity.language == null),
    `${spec.asset}: ${spec.default} must be the default (English) tables of the same realm`);
  // Both sides are decoded from one client capture: the same patch and the same source lock. Rows are
  // paired by Id, so a localized package of another version would pair with the wrong English.
  require(HEX64.test(identity.source_lock_sha256 ?? '') && english.manifest.source_identity.source_lock_sha256 === identity.source_lock_sha256
    && typeof identity.game_patch === 'string' && english.manifest.source_identity.game_patch === identity.game_patch
    && (!object(root.target) || root.target.game_patch === undefined || root.target.game_patch === identity.game_patch),
  `${spec.asset}: ${spec.default} and ${spec.localized} must share one game_patch and source_lock_sha256 (one client capture)`);
  if (strictIdentity) {
    require(root.target?.realm === realm && identity.game === 'poe2' && english.manifest.source_identity.game === 'poe2',
      `${spec.asset}: table identity does not match the capture`);
    for (const [directory, sideIdentity, language] of [[spec.default, defaultIdentity, 'English'], [spec.localized, identity, LANGUAGES[locale]]]) {
      verifyTableSource(archive.get(`${directory}source-lock.json`)?.raw, sideIdentity, directory, language);
    }
  }
  // Older facts contain only the original display tables. New facts add all four
  // name tables as one English/Traditional Chinese pair under the same lock.
  const withNames = strictIdentity && realm === 'international' && NAME_SCOPES.some(scope => {
    const table = scope.split('.')[0];
    return Object.hasOwn(english.tables, table) || Object.hasOwn(localized.tables, table);
  });
  const scopes = new Map();
  for (const scope of withNames ? [...spec.scopes, ...INTERNATIONAL_NAME_SCOPES] : spec.scopes) {
    const [table, field] = scope.split('.');
    if (strictIdentity && realm === 'china' && !Object.hasOwn(english.tables, table) && !Object.hasOwn(localized.tables, table)) continue;
    scopes.set(scope, { english: column(english.tables, table, field, `${spec.asset} ${spec.default}`),
      localized: column(localized.tables, table, field, `${spec.asset} ${spec.localized}`) });
  }
  const side = (directory, pkg) => ({ member: directory, manifest_sha256: pkg.manifestSha256, format: pkg.manifest.format,
    source_identity: { realm: pkg.manifest.source_identity.realm, game_patch: pkg.manifest.source_identity.game_patch,
      source: pkg.manifest.source_identity.source, ...(pkg.manifest.source_identity.language ? { language: pkg.manifest.source_identity.language } : {}),
      source_lock_sha256: pkg.manifest.source_identity.source_lock_sha256, acquisition: pkg.manifest.source_identity.acquisition,
      ...(strictIdentity ? { selected_source_sha256: pkg.manifest.source_identity.selected_source_sha256 } : {}) } });
  return {
    source: { realm, repository: spec.repository, tag: spec.tag, asset: spec.asset, bytes: spec.bytes, sha256: spec.sha256,
      ...(object(root.target) ? { package_target: root.target } : {}),
      default: side(spec.default, english), localized: side(spec.localized, localized), scopes: [...spec.scopes] },
    scopes,
    // Command gems share an empty Description. The reviewed variant links
    // refer to the commanded skill's ShortDescription in the same capture.
    ...(strictIdentity && realm === 'international' && [english, localized].every(pkg =>
      pkg.tables.ActiveSkills?.rows?.every(row => Object.hasOwn(row.values, 'ShortDescription')))
      ? { shortDescriptions: {
        english: column(english.tables, 'ActiveSkills', 'ShortDescription', spec.asset),
        localized: column(localized.tables, 'ActiveSkills', 'ShortDescription', spec.asset),
      } } : {}),
  };
}

// The target English of the gem scopes: overlay/gem_descriptions.json of the game package.
export function gemTargets(doc, gamePatch) {
  require(object(doc) && object(doc._meta) && doc._meta.schema === GEM_DESCRIPTIONS_SCHEMA && object(doc.scopes),
    `game_package: gem_descriptions.json is not ${GEM_DESCRIPTIONS_SCHEMA}`);
  require(doc._meta.game_patch === undefined || doc._meta.game_patch === gamePatch, `gem_descriptions.json is for ${doc._meta.game_patch}`);
  const targets = new Map();
  for (const scope of GEM_SCOPES) {
    const rows = doc.scopes[scope];
    require(object(rows) && Object.values(rows).every(value => typeof value === 'string'), `gem_descriptions.json: ${scope} maps id -> English`);
    targets.set(scope, new Map(Object.entries(rows)));
  }
  return targets;
}

// Only requested class names require this optional member and its root/snapshot declarations.
export function itemClassTargets(archive, target) {
  const rootRaw = archive.get('manifest.json')?.raw;
  require(rootRaw, 'game_package: missing root manifest.json for ItemClasses.Name');
  const root = strictJson(rootRaw), prefix = `data/${target.game_patch}/`;
  const sameTarget = value => object(value) && ['game', 'game_patch', 'realm'].every(key => value[key] === target[key]);
  require(object(root) && root.schema === 'pobr-build-data-part/v1' && root.kind === 'game' && object(root.files),
    'game_package: invalid game manifest for ItemClasses.Name');
  require(sameTarget(root.target), 'game_package: ItemClasses.Name game target differs from request');
  const pinnedMember = name => {
    const raw = archive.get(prefix + name)?.raw, expected = root.files[prefix + name];
    require(raw && object(expected) && expected.bytes === raw.length && expected.sha256 === digest(raw),
      `game_package: ${prefix + name} is missing or differs from its root manifest pin`);
    return { raw, document: strictJson(raw) };
  };
  const snapshot = pinnedMember('manifest.json').document;
  require(object(snapshot) && snapshot.schema_version === 3 && snapshot.poe_version === target.game_patch
    && Array.isArray(snapshot.domains?.overlay) && snapshot.domains.overlay.includes('item_class_names'),
  'game_package: snapshot does not declare the item_class_names overlay for the target patch');
  const member = pinnedMember('overlay/item_class_names.json'), doc = member.document;
  require(snapshot.files?.['overlay/item_class_names.json'] === digest(member.raw),
    'game_package: item_class_names.json differs from its snapshot manifest pin');
  require(object(doc) && object(doc._meta) && doc._meta.schema === 'repoe-item-class-names/v1'
    && sameTarget(doc._meta), 'game_package: item_class_names.json schema or target differs');
  require(object(doc.scopes) && Object.keys(doc.scopes).length === 1 && object(doc.scopes[ITEM_CLASS_SCOPE]),
    'game_package: item_class_names.json needs exactly the ItemClasses.Name scope');
  const entries = Object.entries(doc.scopes[ITEM_CLASS_SCOPE]);
  require(entries.every(([id, name]) => id.trim() && typeof name === 'string' && name.trim()),
    'game_package: ItemClasses.Name maps nonblank stable ids to nonblank English strings');
  return new Map(entries);
}

const emptyCounts = () => ({ adopted: 0, shadowed: 0, 'not-in-game': 0, 'ambiguous-target': 0, 'ambiguous-id': 0, 'no-default-row': 0,
  'english-differs': 0, untranslated: 0, 'no-han': 0, 'broken-markup': 0 });

// Display tables are not rendered by the CSD template engine. Keep explicit slot identities and
// signs (including repeated slots), and don't accept an unsupported change in template syntax.
function slotProblem(english, text) {
  const en = displayTemplate(normalizeMissingOpenLinks(english)), localized = displayTemplate(text);
  if (!en.syntax_valid || !localized.syntax_valid) return 'unresolved-template-syntax';
  const slots = template => template.placeholders.map(({ index_raw, format_raw, sign_raw }) =>
    JSON.stringify([index_raw, format_raw, sign_raw])).sort();
  if (en.hash_slots !== localized.hash_slots || JSON.stringify(slots(en)) !== JSON.stringify(slots(localized))) return 'placeholder-mismatch';
  if ([...en.placeholders, ...localized.placeholders].some(slot => slot.index_raw === '')) return 'implicit-placeholder';
  return null;
}

/**
 * Pure core. sources: readOfficialTables() results, newest first; targets: Map scope -> Map id ->
 * target English (null when ambiguous). Returns {scopes, counts, missing}, where `scopes` is
 * Map scope -> Map id -> [english, localized], `counts` records per-source reason tallies per
 * scope, and `missing` counts unambiguous target ids not adopted by any source.
 * Throws on unpaired markup in the target English of a row it would adopt; a localized value with
 * unpaired markup is omitted ('broken-markup').
 */
export function pairOfficialTables(sources, targets, { candidate = false } = {}) {
  const scopes = new Map(), counts = sources.map(() => ({})), missing = {}, decisions = {};
  const selectedScopes = candidate ? targets.keys() : new Set(sources.flatMap(source => [...source.scopes.keys()]));
  for (const scope of selectedScopes) {
    const rows = new Map(), target = targets.get(scope);
    require(target instanceof Map, `official_tables: no target English for ${scope}`);
    const adoptedFrom = new Map(), rejected = [];
    sources.forEach((source, index) => {
      const pair = source.scopes.get(scope);
      if (!pair) return;
      const tally = counts[index][scope] = emptyCounts();
      const ids = candidate ? new Set([...target.keys(), ...pair.localized.keys()]) : pair.localized.keys();
      for (const id of ids) {
        const english = target.get(id), own = pair.english.get(id), text = pair.localized.get(id);
        let reason;
        if (rows.has(id)) reason = 'shadowed';
        else if (english === undefined) reason = 'not-in-game';
        else if (english === null) reason = 'ambiguous-target';
        else if (!pair.english.has(id)) reason = 'no-default-row';
        else if (!pair.localized.has(id)) reason = 'no-localized-row';
        else if (text === undefined || own === undefined) reason = 'ambiguous-id';
        else if (own !== english) reason = 'english-differs';
        else if (typeof text !== 'string' || !text.trim() || text === english) reason = 'untranslated';
        else if (!han(text)) reason = 'no-han';
        else {
          const problem = markupProblem(english, { allowMissingOpenBracket: true });
          if (!candidate) require(!problem, `official_tables: ${scope} ${id} has ${problem} markup in its English: ${JSON.stringify(english)}`);
          reason = problem ? 'broken-target-markup' : markupProblem(text) ? 'broken-markup' : candidate ? slotProblem(english, text) : null;
          if (!reason) {
            rows.set(id, [english, text]);
            if (candidate) adoptedFrom.set(id, index);
            reason = 'adopted';
          }
        }
        tally[reason] = (tally[reason] ?? 0) + 1;
        if (candidate && !['adopted', 'shadowed'].includes(reason)) rejected.push({ id, source: index, reason });
      }
    });
    // Historical mode must not silently replace a catalog scope with an empty official layer.
    if (!candidate) require(rows.size > 0, `official_tables: ${scope} adopts no row (wrong package, scope or game package?)`);
    if (rows.size || !candidate) scopes.set(scope, new Map([...rows].sort(([a], [b]) => compare(a, b))));
    const missingIds = [...target.keys()].filter(id => target.get(id) !== null && !rows.has(id));
    missing[scope] = missingIds.length;
    if (candidate) decisions[scope] = { adopted_from: Object.fromEntries([...adoptedFrom].sort(([a], [b]) => compare(a, b))),
      missing: missingIds.sort(compare), ambiguous_target: [...target.keys()].filter(id => target.get(id) === null).sort(compare), rejected };
  }
  return { scopes, counts, missing, ...(candidate ? { decisions } : {}) };
}
