// release:build-facts — build a complete local PoBR language package candidate
// (pobr-locale-<patch>.zip, pobr-build-data-part/v1) directly from a pinned P1-D international
// facts ZIP, a pinned no-locale PoBR runtime target directory (zero i18n/ members), optional
// pinned China-derived text ZIPs, curation/display-supplements.json, and explicitly pinned base
// layer inputs. Never fetches from the network, never requires a historical game/* Release or an
// already-installed target locale snapshot, and never writes outside .cache/.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strictJson } from '../strict-json.mjs';
import {
  SCHEMA as SUPPLEMENTS_SCHEMA,
  monsterTargets,
  statTemplates,
  validateSupplements,
} from '../pobr/display-supplements.mjs';
import { projectDisplayTexts, readCatalog } from '../pobr/display-texts.mjs';
import {
  MAX_ZIP_BYTES,
  PATCH,
  REPOSITORY as REPOE_REPOSITORY,
  chinaSpec,
  comparePatches,
  englishTargets,
  readDisplayPair,
  validatePin,
} from '../pobr/facts-display.mjs';
import { officialLayer, readOfficialSource } from '../pobr/official-lines.mjs';
import {
  GEM_SCOPES,
  INTERNATIONAL_NAME_SCOPES,
  ITEM_CLASS_SCOPE,
  NAME_SCOPE,
  NAME_SCOPES,
  TABLE_SCOPES,
  gemTargets,
  pairOfficialTables,
} from '../pobr/official-tables.mjs';
import { HEX64, parseRequiredArgs, pinOf, readPinned, sha256 as digest } from '../pobr/pinned.mjs';
import { officialBlock, supplementLines } from '../pobr/supplement-lines.mjs';
import {
  REPOSITORY,
  ROOT,
  assetName,
  encoded,
  packageArchive,
  packageMembers,
  safeRelative,
  sha256sums,
} from './build.mjs';
import { localeIndex } from './package.mjs';
import { readZip } from './stored-zip.mjs';

export const REQUEST_SCHEMA = 'pobr-locale-facts-request/v1';
export const RECEIPT_SCHEMA = 'pobr-locale-facts-receipt/v1';

const CACHE = path.join(ROOT, '.cache');
const MAX_CATALOG_MEMBER_BYTES = 512 * 1024 * 1024;
const HEX40 = /^[0-9a-f]{40}$/u;
export const STATIC_MEMBERS = [
  ...['base_items', 'classes', 'mods', 'passive_names', 'rare_words', 'skills', 'words'].map(name => `i18n/zh-CN/${name}.json`),
  ...['base_items', 'mods', 'skills'].map(name => `i18n/zh-TW/${name}.json`),
];
const OVERLAY_NAMES = ['gem_descriptions', 'item_class_names', 'minions', 'spectres', 'stat_descriptions'];
const CHINA_CSD_MEMBER = 'stat-descriptions/china/';
const CHINA_TABLE_ONLY_SCOPES = [...GEM_SCOPES, NAME_SCOPE];
const BASE_NAME_SCOPE = 'BaseItemTypes.Name';
const REBUILT_MEMBERS = new Set([
  'i18n/zh-CN/_meta.json',
  'i18n/zh-CN/stat_lines.json',
  'i18n/zh-CN/display_texts.json',
  'i18n/zh-TW/display_texts.json',
]);

const require = (ok, message) => { if (!ok) throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function readGitBlob(repo, revision, filePath, expected, label) {
  require(HEX40.test(revision ?? ''), `${label}: revision must be a 40-hex commit SHA`);
  safeRelative(filePath);
  const result = spawnSync('git', ['--no-replace-objects', '-C', repo, 'cat-file', 'blob', `${revision}:${filePath}`],
    { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: MAX_ZIP_BYTES });
  if (result.error) throw result.error;
  require(result.status === 0, `${label}: ${revision}:${filePath} is not present in local git history`);
  const raw = result.stdout;
  const actual = pinOf(raw);
  require(actual.bytes === expected.bytes && actual.sha256 === expected.sha256,
    `${label}: ${revision}:${filePath} differs from its pin`);
  return { raw, pin: actual, provenance: { kind: 'git', repository: REPOSITORY, revision, path: filePath, ...actual } };
}

function readPinnedSource(spec, label, repo) {
  require(object(spec) && Number.isSafeInteger(spec.bytes) && spec.bytes >= 0 && spec.bytes <= MAX_ZIP_BYTES
    && typeof spec.sha256 === 'string' && HEX64.test(spec.sha256), `${label}: expected {bytes, sha256}`);
  const keys = Object.keys(spec);
  if (Object.hasOwn(spec, 'revision')) {
    require(keys.every(k => ['revision', 'path', 'bytes', 'sha256'].includes(k)) && typeof spec.path === 'string',
      `${label}: git pin expects {revision, path, bytes, sha256}`);
    return readGitBlob(repo, spec.revision, spec.path, spec, label);
  }
  require(keys.every(k => ['file', 'bytes', 'sha256'].includes(k)) && typeof spec.file === 'string' && spec.file.trim(),
    `${label}: file pin expects {file, bytes, sha256}`);
  const raw = readPinned(spec.file, spec.sha256, { bytes: spec.bytes, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label });
  const actual = pinOf(raw);
  return { raw, pin: actual, provenance: { kind: 'file', ...actual } };
}

function verifyItemClassOverlay(doc, target, facts) {
  const sameTarget = value => object(value) && ['game', 'game_patch', 'realm'].every(key => value[key] === target[key]);
  require(object(doc) && object(doc._meta) && doc._meta.schema === 'repoe-item-class-names/v1' && sameTarget(doc._meta),
    'target: overlay/item_class_names.json schema or target differs');
  require(object(doc.scopes) && Object.keys(doc.scopes).length === 1 && object(doc.scopes[ITEM_CLASS_SCOPE]),
    'target: overlay/item_class_names.json needs exactly the ItemClasses.Name scope');
  const entries = Object.entries(doc.scopes[ITEM_CLASS_SCOPE]);
  require(entries.every(([id, name]) => id.trim() && typeof name === 'string' && name.trim()),
    'target: ItemClasses.Name maps nonblank stable ids to nonblank English strings');
  const factsDefault = facts.scopes.get(ITEM_CLASS_SCOPE)?.english;
  require(factsDefault instanceof Map, 'facts: missing ItemClasses.Name default table');
  for (const [id, name] of entries) {
    require(factsDefault.get(id) === name,
      `target: overlay/item_class_names.json ${id} does not match facts display-tables/default`);
  }
  return new Map(entries);
}

function readNoLocaleTarget(spec, target, facts) {
  require(object(spec) && Object.keys(spec).every(k => ['dir', 'manifest'].includes(k))
    && typeof spec.dir === 'string' && spec.dir.trim()
    && object(spec.manifest) && Object.keys(spec.manifest).every(k => ['bytes', 'sha256'].includes(k))
    && Number.isSafeInteger(spec.manifest.bytes) && spec.manifest.bytes > 0
    && HEX64.test(spec.manifest.sha256 ?? ''), 'target: expected {dir, manifest: {bytes, sha256}}');
  const dir = path.resolve(spec.dir);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifestRaw = readPinned(manifestPath, spec.manifest.sha256, {
    bytes: spec.manifest.bytes, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: 'target.manifest',
  });
  const manifest = strictJson(manifestRaw);
  require(object(manifest) && manifest.schema_version === 3 && manifest.poe_version === target.game_patch
    && Array.isArray(manifest.languages) && manifest.languages.length === 0
    && object(manifest.files) && Array.isArray(manifest.domains?.overlay),
  `target: expected a schema v3 no-locale manifest for ${target.game_patch} with languages []`);
  require(!Object.keys(manifest.files).some(name => name.startsWith('i18n/')),
    'target: manifest must not include any i18n/ members');
  for (const name of OVERLAY_NAMES) {
    require(manifest.domains.overlay.includes(name), `target: manifest does not declare overlay/${name}`);
  }
  const docs = {}, overlays = {};
  for (const name of OVERLAY_NAMES) {
    const rel = `overlay/${name}.json`;
    const expectedSha = manifest.files[rel];
    require(typeof expectedSha === 'string' && HEX64.test(expectedSha), `target: manifest missing SHA256 for ${rel}`);
    const raw = readPinned(path.join(dir, rel), expectedSha, {
      maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: `target.${rel}`,
    });
    overlays[rel] = pinOf(raw);
    docs[name] = strictJson(raw);
  }
  // Cross-check the no-locale target overlays against the input facts ZIP root manifest.
  const factsFiles = facts.root.files;
  const factsManifestSha = factsFiles['facts/manifest.json']?.sha256;
  const descManifestSha = factsFiles['stat-descriptions/item-descriptions/manifest.json']?.sha256;
  const descSha = factsFiles['stat-descriptions/item-descriptions/descriptions.json']?.sha256;
  require(HEX64.test(factsManifestSha ?? '') && HEX64.test(descManifestSha ?? '') && HEX64.test(descSha ?? ''),
    'facts: root manifest must pin facts/manifest.json and stat-descriptions/item-descriptions/{manifest,descriptions}.json');
  require(docs.gem_descriptions?._meta?.facts_manifest_sha256 === factsManifestSha,
    'target: overlay/gem_descriptions.json facts_manifest_sha256 differs from facts ZIP');
  const actorFactsSha = doc => doc?._meta?.facts_manifest_sha256 ?? doc?._meta?.target_fields?.facts_manifest_sha256;
  require(actorFactsSha(docs.minions) === factsManifestSha,
    'target: overlay/minions.json facts_manifest_sha256 differs from facts ZIP');
  require(actorFactsSha(docs.spectres) === factsManifestSha,
    'target: overlay/spectres.json facts_manifest_sha256 differs from facts ZIP');
  require(docs.stat_descriptions?._meta?.facts_manifest_sha256 === factsManifestSha,
    'target: overlay/stat_descriptions.json facts_manifest_sha256 differs from facts ZIP');
  require(docs.stat_descriptions?._meta?.descriptions_manifest_sha256 === descManifestSha
    && docs.stat_descriptions?._meta?.descriptions_sha256 === descSha,
  'target: overlay/stat_descriptions.json description hashes differ from facts ZIP');

  const classes = verifyItemClassOverlay(docs.item_class_names, target, facts);
  const monsters = monsterTargets(docs.minions, docs.spectres);
  const targets = new Map([
    ...gemTargets(docs.gem_descriptions, target.game_patch),
    [NAME_SCOPE, monsters],
    [ITEM_CLASS_SCOPE, classes],
  ]);
  const templates = statTemplates(docs.stat_descriptions);
  const global = docs.stat_descriptions.scopes.stat_descriptions;
  const level = global?.descriptors?.['unique_jewel_specific_skill_level_+_level'];
  const usesSkillNames = level?.branches?.some(branch =>
    branch.template === '+{0} to Level of all {1} Skills' && branch.lookups?.[1] === 'specific_skill');
  return {
    manifestPin: pinOf(manifestRaw),
    overlays,
    targets,
    templates,
    levelSkills: usesSkillNames ? global.lookup_values?.specific_skill : undefined,
    crossCheck: {
      facts_manifest_sha256: factsManifestSha,
      descriptions_manifest_sha256: descManifestSha,
      descriptions_sha256: descSha,
    },
  };
}

async function readChinaCandidate(spec, sourcePatch, cacheDir) {
  const raw = readPinned(spec.file, spec.sha256, {
    bytes: spec.bytes, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: spec.tag,
  });
  const tables = readDisplayPair(spec, sourcePatch, 'zh-CN', { raw });
  const csdManifestPin = tables.root.files[`${CHINA_CSD_MEMBER}manifest.json`];
  require(object(csdManifestPin) && HEX64.test(csdManifestPin.sha256 ?? ''),
    `${spec.tag}: missing ${CHINA_CSD_MEMBER}manifest.json in root manifest`);
  const csd = await readOfficialSource(raw, {
    ...spec, member: CHINA_CSD_MEMBER, manifest_sha256: csdManifestPin.sha256,
  }, 'zh-CN', { workDir: cacheDir });
  require(csd.source.realm === 'china' && csd.source.source_identity.game_patch === sourcePatch,
    `${spec.tag}: stat-descriptions/china identity does not match patch ${sourcePatch} realm china`);
  return {
    tables,
    csd,
    hasItemClasses: tables.scopes.has(ITEM_CLASS_SCOPE),
  };
}

async function loadCatalog(spec, target, repo) {
  require(object(spec) && Object.keys(spec).every(k => ['archive', 'supplement', 'supplement_module'].includes(k))
    && object(spec.archive), 'catalog: expected {archive[, supplement, supplement_module]}');
  require(path.resolve(repo) === ROOT, 'catalog: v3 catalog closure must run against this repository checkout');
  const archiveSource = readPinnedSource(spec.archive, 'catalog.archive', repo);
  const supplementSource = spec.supplement ? readPinnedSource(spec.supplement, 'catalog.supplement', repo) : null;
  require(!spec.supplement_module || supplementSource,
    'catalog.supplement_module requires catalog.supplement');
  const work = fs.mkdtempSync(path.join(CACHE, 'facts-catalog-'));
  try {
    const extract = (raw, dir) => {
      fs.mkdirSync(dir, { recursive: true });
      const entries = readZip(raw, null, { maxMemberBytes: MAX_CATALOG_MEMBER_BYTES });
      for (const [name, { raw: bytes }] of entries) {
        safeRelative(name);
        const dest = path.join(dir, name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes, { flag: 'wx' });
      }
      const manifestRaw = entries.get('manifest.json')?.raw;
      require(manifestRaw, 'catalog archive missing manifest.json');
      return pinOf(manifestRaw);
    };
    const catalogDir = path.join(work, 'catalog');
    const catalogPin = extract(archiveSource.raw, catalogDir);
    const catalogReq = {
      game_patch: target.game_patch, realm: target.realm, locale: 'zh-CN',
      catalog: { manifest: path.join(catalogDir, 'manifest.json'), ...catalogPin },
    };
    if (supplementSource) {
      const supDir = path.join(work, 'supplement');
      const supPin = extract(supplementSource.raw, supDir);
      let modulePinSpec;
      if (spec.supplement_module) {
        require(object(spec.supplement_module), 'catalog.supplement_module must be {revision, path}');
        const modulePath = safeRelative(spec.supplement_module.path);
        const moduleRaw = fs.readFileSync(path.join(ROOT, modulePath));
        const modulePin = pinOf(moduleRaw);
        readGitBlob(repo, spec.supplement_module.revision, modulePath, modulePin, 'catalog.supplement_module');
        modulePinSpec = { file: modulePath, ...modulePin, revision: spec.supplement_module.revision };
      }
      catalogReq.supplement = {
        manifest: path.join(supDir, 'manifest.json'), ...supPin,
        ...(modulePinSpec ? { module: modulePinSpec } : {}),
      };
    }
    const reads = new Map();
    const loaded = await readCatalog(catalogReq, reads);
    return {
      ...loaded,
      provenance: {
        archive: archiveSource.provenance,
        ...(supplementSource ? { supplement: supplementSource.provenance } : {}),
      },
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export function projectChinaDisplay(target, targetData, china, catalogLoaded, { factsManifestSha, names, packageTexts, baseNames }) {
  const targets = new Map(targetData.targets);
  const hasBases = baseNames && china.some(item => item.tables.scopes.has(BASE_NAME_SCOPE));
  if (hasBases) targets.set(BASE_NAME_SCOPE, baseNames);
  const paired = pairOfficialTables(china.map(item => item.tables), targets, { candidate: true });
  const sources = china.map((item, index) => ({ ...item.tables.source, counts: paired.counts[index] }));
  const hasItemClasses = china.some(item => item.tables.scopes.has(ITEM_CLASS_SCOPE));
  // Ownership applies to scoped IDs. Catalog rows still participate in literal ambiguity checks.
  const owned = [...CHINA_TABLE_ONLY_SCOPES];
  if (hasItemClasses) owned.push(ITEM_CLASS_SCOPE);
  if (hasBases) owned.push(BASE_NAME_SCOPE);
  const catalog = catalogLoaded?.catalog ?? { game_patch: target.game_patch, realm: target.realm, locale: 'zh-CN', records: [] };
  const lookup = catalogLoaded?.lookup ?? (() => { throw new Error('No catalog lookup without a catalog'); });
  const catalogSha = catalogLoaded?.manifest.files['catalog.json'].sha256
    ?? sources.find(source => Object.values(source.counts).some(count => count.adopted))?.localized.manifest_sha256
    ?? factsManifestSha;
  const projected = projectDisplayTexts(catalog, lookup, catalogSha, {
    scopes: [...NAME_SCOPES, ...TABLE_SCOPES],
    literals: 'all-catalog-conflict-participants',
  }, {
    names,
    packageTexts,
    catalogIndexSha256: catalogLoaded?.manifest?.observed_client?.index_sha256 ?? null,
    gamePatch: target.game_patch,
    game: {
      sha256: targetData.manifestPin.sha256,
      targets: targetData.targets.get(NAME_SCOPE),
      itemClasses: targetData.targets.get(ITEM_CLASS_SCOPE),
    },
    tables: { scopes: new Map(owned.map(scope => [scope, paired.scopes.get(scope) ?? new Map()])), receipt: { sources } },
  });
  // Keep the historical ID dictionary intact for older imports. Only the scoped
  // name changes, and only while the target ID still has the reviewed English.
  const batch = names?.base_names;
  const supplemented = [];
  if (batch) require(PATCH.test(batch.game_patch), 'base_names: invalid game_patch');
  if (baseNames && batch?.status === 'reviewed' && comparePatches(batch.game_patch, target.game_patch) <= 0) {
    const sidecar = projected.sidecar;
    for (const [id, pair] of Object.entries(batch.rows).sort(([a], [b]) => compare(a, b))) {
      if (baseNames.get(id) !== pair[0]) continue;
      const current = sidecar.scopes[BASE_NAME_SCOPE]?.[id];
      if (current?.[0] === pair[0] && current[1]?.trim() && current[1] !== pair[0]
        && (hasBases || comparePatches(catalog.game_patch, batch.game_patch) >= 0)) continue;
      (sidecar.scopes[BASE_NAME_SCOPE] ??= {})[id] = pair;
      sidecar.origins ??= { entries: {}, scopes: {} };
      (sidecar.origins.scopes[BASE_NAME_SCOPE] ??= {})[id] = batch.origin;
      supplemented.push(id);
    }
  }
  return { projected, paired, hasItemClasses, supplemented };
}

// Capture-pinned batches (display_labels, gem_text.commands) must fail loudly when the same
// patch is rebuilt against a different facts capture instead of silently dropping the whole batch.
function capturePinMismatch(name, batch, patch, factsSha) {
  if (!batch || batch.status !== 'reviewed') return null;
  require(PATCH.test(batch.game_patch), `${name}: invalid game_patch`);
  if (batch.game_patch !== patch || batch.facts_sha256 === factsSha) return null;
  return `${name}: pinned facts_sha256 ${batch.facts_sha256} (patch ${batch.game_patch}) does not match current facts ${factsSha}`;
}

function assertCapturePins(curationDoc, patch, factsSha) {
  const mismatches = [
    curationDoc.gem_text?.commands && Object.keys(curationDoc.gem_text.commands).length
      ? capturePinMismatch('gem_text.commands', curationDoc.gem_text, patch, factsSha)
      : null,
    capturePinMismatch('display_labels', curationDoc.display_labels, patch, factsSha),
  ].filter(Boolean);
  require(!mismatches.length,
    `${mismatches.join('; ')}; review and update curation/display-supplements.json for the current facts package`);
}

// Older China catalogs used placeholder ascendancies on the same IDs.
// Recheck the live English and preserve any usable same-identity translation.
function addDisplayLabels(sidecar, batch, targets, patch, factsSha, levelSkills) {
  if (!batch || batch.status !== 'reviewed') return {};
  require(PATCH.test(batch.game_patch), 'display_labels: invalid game_patch');
  if (batch.game_patch !== patch) return {};
  const mismatch = capturePinMismatch('display_labels', batch, patch, factsSha);
  require(!mismatch, `${mismatch}; review and update curation/display-supplements.json for the current facts package`);
  const adopted = {};
  const cn = sidecar.locale === 'zh-CN';
  if (cn) for (const [scope, group] of Object.entries(batch.rows)) {
    for (const [id, pair] of Object.entries(group)) {
      if (targets.get(scope)?.get(id) !== pair[0]) continue;
      const current = sidecar.scopes[scope]?.[id];
      if (current?.[0] === pair[0] && current[1]?.trim() && current[1] !== pair[0]) continue;
      (sidecar.scopes[scope] ??= {})[id] = pair;
      sidecar.origins ??= { entries: {}, scopes: {} };
      (sidecar.origins.scopes[scope] ??= {})[id] = batch.origin;
      (adopted[scope] ??= []).push(id);
    }
  }
  const add = (english, text) => {
    if (!text || Object.hasOwn(sidecar.entries, english)) return;
    sidecar.entries[english] = text;
    sidecar.origins ??= { entries: {}, scopes: {} };
    sidecar.origins.entries[english] = batch.origin;
    (adopted.entries ??= []).push(english);
  };
  for (const [english, pair] of Object.entries(batch.literals)) add(english, pair[cn ? 0 : 1]);
  // UniqueJewelSpecificSkillLevelBonus1/2 roll 1–3 and 1–2. Resolve names
  // in the gem scope so unrelated skills with the same English stay separate.
  for (const [key, id] of Object.entries(batch.specific_skills ?? {})) {
    const name = levelSkills?.[key];
    if (!name || targets.get(BASE_NAME_SCOPE)?.get(id) !== name) continue;
    const pair = sidecar.scopes[BASE_NAME_SCOPE]?.[id] ?? sidecar.scopes['PoBR.BaseItemTypes.Name']?.[id];
    if (pair?.[0] !== name || !pair[1]?.trim() || pair[1] === name) continue;
    for (const roll of ['1', '2', '3', '(1-2)', '(1-3)']) {
      add(`+${roll} to Level of all ${name} Skills`, `所有${pair[1]}技能${cn ? '等级' : '等級'} +${roll}`);
    }
  }
  return Object.keys(adopted).length ? { supplemented_display_labels: adopted } : {};
}

// Display supplements never enter official tables or the reverse name index.
// Match the exact raw English, including whitespace, before shipping either script.
function addGemText(sidecar, batch, targets, patch, facts) {
  if (!batch || batch.status !== 'reviewed') return {};
  require(PATCH.test(batch.game_patch), 'gem_text: invalid game_patch');
  if (comparePatches(batch.game_patch, patch) > 0) return {};
  const adopted = {};
  for (const [scope, rows] of Object.entries(batch.rows).sort(([a], [b]) => compare(a, b))) {
    const key = `PoBR.${scope}`;
    for (const [id, [source, cn, tw]] of Object.entries(rows).sort(([a], [b]) => compare(a, b))) {
      if (targets.get(scope)?.get(id) !== source) continue;
      const current = sidecar.scopes[scope]?.[id];
      if (current?.[0] === source && current[1]?.trim() && current[1] !== source) continue;
      (sidecar.scopes[key] ??= {})[id] = [source, sidecar.locale === 'zh-CN' ? cn : tw];
      sidecar.origins ??= { entries: {}, scopes: {} };
      (sidecar.origins.scopes[key] ??= {})[id] = batch.origin;
      (adopted[scope] ??= []).push(id);
    }
  }
  // Unlike an exact text pair, a cross-table association cannot be carried
  // forward to a different capture without reviewing the links again.
  if (batch.commands && Object.keys(batch.commands).length && patch === batch.game_patch) {
    const mismatch = capturePinMismatch('gem_text.commands', batch, patch, facts.source.sha256);
    require(!mismatch, `${mismatch}; review and update curation/display-supplements.json for the current facts package`);
    const key = 'PoBR.Command.ShortDescription';
    for (const [variant, [id, cn]] of Object.entries(batch.commands).sort(([a], [b]) => compare(a, b))) {
      const source = facts.shortDescriptions?.english.get(id);
      const tw = facts.shortDescriptions?.localized.get(id);
      require(source?.trim() && tw?.trim() && /\p{Script=Han}/u.test(tw),
        `gem_text: missing ShortDescription pair for ${id}`);
      (sidecar.scopes[key] ??= {})[variant] = [source, sidecar.locale === 'zh-CN' ? cn : tw];
      sidecar.origins ??= { entries: {}, scopes: {} };
      (sidecar.origins.scopes[key] ??= {})[variant] = batch.origin;
      (adopted['Command.ShortDescription'] ??= []).push(variant);
    }
  }
  return Object.keys(adopted).length ? { supplemented_gem_text: adopted } : {};
}

function buildPackageTexts(statLines, passiveNamesRaw) {
  const passives = strictJson(passiveNamesRaw);
  require(object(passives) && Object.values(passives).every(text => typeof text === 'string'),
    'static_members[i18n/zh-CN/passive_names.json] must map English -> localized string');
  const map = new Map();
  for (const row of statLines) {
    if (!row.origin && row.src.trim() && !map.has(row.en)) map.set(row.en, { text: row.src, source: 'stat_lines' });
  }
  for (const [english, text] of Object.entries(passives)) {
    if (text.trim() && !map.has(english)) map.set(english, { text, source: 'passive_names' });
  }
  return map;
}

export async function buildFactsLocale(request, out, { repo = ROOT } = {}) {
  const allowedKeys = ['schema', 'game_patch', 'facts', 'target', 'china_text', 'curation', 'stat_lines_base',
    'meta_base', 'static_members', 'catalog'];
  require(object(request) && request.schema === REQUEST_SCHEMA
    && Object.keys(request).every(k => allowedKeys.includes(k))
    && typeof request.game_patch === 'string' && PATCH.test(request.game_patch),
  `expected ${REQUEST_SCHEMA} with a valid game_patch`);

  const patch = request.game_patch;
  const target = { game: 'poe2', game_patch: patch, realm: 'international' };
  validatePin(request.facts, ['file', 'bytes', 'sha256'], 'facts');
  require(object(request.static_members), 'static_members must map each carried-base member to a pin');
  const missingMembers = STATIC_MEMBERS.filter(name => !Object.hasOwn(request.static_members, name));
  const unexpectedMembers = Object.keys(request.static_members).filter(name => !STATIC_MEMBERS.includes(name)).sort(compare);
  require(!missingMembers.length && !unexpectedMembers.length,
    `static_members requires the ten carried-base members${missingMembers.length ? `; missing: ${missingMembers.join(', ')}` : ''}`
    + `${unexpectedMembers.length ? `; unexpected: ${unexpectedMembers.join(', ')}` : ''}`);

  const chinaInput = Object.hasOwn(request, 'china_text') ? request.china_text : [];
  require(Array.isArray(chinaInput), 'china_text must be an array of pinned sources');
  const rankedChina = chinaInput.map(chinaSpec);
  for (const key of ['sha256', 'tag']) {
    require(new Set(rankedChina.map(row => row.spec[key])).size === rankedChina.length, `china_text repeats ${key}`);
  }
  rankedChina.sort((a, b) => comparePatches(b.patch, a.patch) || compare(a.channel, b.channel) || compare(b.sequence, a.sequence));

  const output = path.resolve(out);
  const cacheDir = path.join(path.resolve(repo), '.cache');
  require(output.startsWith(cacheDir + path.sep) && fs.realpathSync(path.dirname(output)) === path.dirname(output)
    && !fs.existsSync(output), 'Output must be a fresh repository .cache candidate');

  // 1. Verify unified international facts ZIP and cross-check no-locale runtime target overlays.
  const factsAsset = `repoe-facts-${patch}.zip`;
  const facts = readDisplayPair({ ...request.facts, repository: REPOE_REPOSITORY, asset: factsAsset }, patch, 'zh-TW');
  const targetData = readNoLocaleTarget(request.target, target, facts);

  // 2. Filter future China packages without reading them; read and strictly verify eligible China packages.
  const china = [], excludedChina = [];
  for (const { spec, patch: sourcePatch } of rankedChina) {
    if (comparePatches(sourcePatch, patch) > 0) {
      const { tag, bytes, sha256, asset } = spec;
      excludedChina.push({ tag, bytes, sha256, asset, tag_patch: sourcePatch, reason: 'future-patch' });
    } else {
      china.push(await readChinaCandidate(spec, sourcePatch, cacheDir));
    }
  }

  // 3. Read pinned curation, base stat_lines/_meta, and static carried-base members.
  const curationRead = readPinnedSource(request.curation, 'curation', repo);
  const statLinesBase = readPinnedSource(request.stat_lines_base, 'stat_lines_base', repo);
  const metaBaseRead = readPinnedSource(request.meta_base, 'meta_base', repo);
  const staticMembers = new Map(), staticProvenance = {};
  for (const name of STATIC_MEMBERS) {
    const read = readPinnedSource(request.static_members[name], `static_members.${name}`, repo);
    staticMembers.set(name, read.raw);
    staticProvenance[name] = read.provenance;
  }

  const curationDoc = strictJson(curationRead.raw);
  validateSupplements(curationDoc);
  assertCapturePins(curationDoc, patch, request.facts.sha256);
  const baseLines = strictJson(statLinesBase.raw);
  const metaBase = strictJson(metaBaseRead.raw);
  require(object(metaBase) && !Object.hasOwn(metaBase, 'supplements') && !Object.hasOwn(metaBase, 'official'),
    'meta_base: base _meta.json already has a supplements or official block');

  // 4. Rebuild i18n/zh-CN/stat_lines.json and i18n/zh-CN/_meta.json from target stat_descriptions + China CSD + curation.
  let csdLayer = null, officialMeta = null;
  if (china.length) {
    csdLayer = officialLayer(baseLines, china.map(item => item.csd.texts), targetData.templates);
    officialMeta = officialBlock('zh-CN', china.map(item => item.csd.source), csdLayer);
  }
  const statDescPin = targetData.overlays['overlay/stat_descriptions.json'];
  const supResult = supplementLines(
    csdLayer ? csdLayer.lines : baseLines,
    curationDoc,
    targetData.templates,
    { ...target, locale: 'zh-CN' },
    { sha256: targetData.manifestPin.sha256, stat_descriptions_sha256: statDescPin.sha256 },
    csdLayer?.english ?? null,
  );
  const byCorrectionId = rows => [...new Set(rows.map(row => row.correction_id))].map(id => ({
    correction_id: id,
    rows: rows.filter(row => row.correction_id === id).length,
  }));
  const supplementsMeta = {
    schema: SUPPLEMENTS_SCHEMA,
    edits: curationRead.pin,
    base_stat_lines: statLinesBase.pin,
    facts: {
      asset: factsAsset, bytes: request.facts.bytes, sha256: request.facts.sha256,
      root_manifest_sha256: facts.source.root_manifest.sha256,
    },
    target_manifest: { ...targetData.manifestPin, stat_descriptions_sha256: statDescPin.sha256 },
    producer: 'release:build-facts',
    stat_lines: {
      corrected: byCorrectionId(supResult.corrections.filter(row => row.decision === 'applied')),
      ...(officialMeta ? { superseded_by_official: byCorrectionId(supResult.corrections.filter(row => row.decision === 'superseded-by-official')) } : {}),
      supplemented: supResult.entries.filter(entry => entry.lifecycle === 'supplemented').length,
      with_origin: supResult.counts.with_origin,
    },
    origin: "A stat_lines.json row with an origin field (agent or human) is this project's supplement or correction, never official text.",
  };
  const statLinesRaw = Buffer.from(JSON.stringify(supResult.lines, null, 2) + '\n');
  const metaRaw = Buffer.from(JSON.stringify({
    ...metaBase,
    // Keep historical packages reproducible. New international catalogs supply
    // the scoped names needed by the Simplified Chinese display fallback.
    ...(facts.scopes.has('Characters.Name') ? { fallback: ['zh-TW'] } : {}),
    ...(officialMeta ? { official: officialMeta } : {}),
    supplements: supplementsMeta,
  }, null, 2) + '\n');

  // 5. Rebuild i18n/zh-CN/display_texts.json using the official tables and the optional historical catalog.
  const catalogLoaded = request.catalog ? await loadCatalog(request.catalog, target, repo) : null;
  const { projected: cnProjected, paired: cnPaired, hasItemClasses: hasChinaItemClasses, supplemented } = projectChinaDisplay(
    target, targetData, china, catalogLoaded, {
      factsManifestSha: facts.source.default.manifest_sha256,
      names: curationDoc,
      baseNames: facts.scopes.get(BASE_NAME_SCOPE)?.english,
      packageTexts: buildPackageTexts(supResult.lines, staticMembers.get('i18n/zh-CN/passive_names.json')),
    },
  );

  const cnItemClassesShipped = Object.keys(cnProjected.sidecar.scopes[ITEM_CLASS_SCOPE] ?? {}).length;
  const itemClassesTargetCount = targetData.targets.get(ITEM_CLASS_SCOPE).size;
  const itemClassesSource = hasChinaItemClasses
    ? {
        kind: 'china-text-official-tables',
        adopted: cnItemClassesShipped,
        missing: itemClassesTargetCount - cnItemClassesShipped,
      }
    : catalogLoaded
      ? {
          kind: 'pinned-catalog-fallback',
          reason: china.length ? 'china-text-missing-ItemClasses-table' : 'no-eligible-china-text',
          catalog_identity: {
            schema: catalogLoaded.catalog.schema,
            game_patch: catalogLoaded.catalog.game_patch,
            realm: catalogLoaded.catalog.realm,
            locale: catalogLoaded.catalog.locale,
          },
          catalog_sha256: catalogLoaded.manifest.files['catalog.json'].sha256,
          adopted: cnItemClassesShipped,
          missing: itemClassesTargetCount - cnItemClassesShipped,
          observed_client: {
            game_patch: catalogLoaded.catalog.observed_client.game_patch,
            realm: catalogLoaded.catalog.observed_client.realm,
          },
          note: 'Historical Simplified Chinese v3 catalog bound to an international target. The observed client patch and realm are uncertified. Scoped rows require a stable ID and byte-exact target English.',
        }
      : {
          kind: 'none',
          reason: china.length ? 'china-text-missing-ItemClasses-table-and-no-catalog' : 'no-eligible-china-text-and-no-catalog',
          adopted: 0,
          missing: itemClassesTargetCount,
        };

  // 6. Rebuild i18n/zh-TW/display_texts.json directly from the pinned international facts ZIP.
  const twTargets = new Map(targetData.targets);
  for (const scope of INTERNATIONAL_NAME_SCOPES) {
    const pair = facts.scopes.get(scope);
    if (pair) twTargets.set(scope, englishTargets(scope, pair));
  }
  const twPaired = pairOfficialTables([facts], twTargets, { candidate: true });
  const twTableReceipts = [{ ...facts.source, counts: twPaired.counts[0] }];
  const twProjected = projectDisplayTexts(
    { game_patch: patch, realm: target.realm, locale: 'zh-TW', records: [] },
    () => { throw new Error('No catalog lookup without a catalog'); },
    facts.source.localized.manifest_sha256,
    { scopes: [...twTargets.keys()], literals: 'all-catalog-conflict-participants' },
    {
      game: {
        sha256: targetData.manifestPin.sha256,
        targets: targetData.targets.get(NAME_SCOPE),
        itemClasses: targetData.targets.get(ITEM_CLASS_SCOPE),
      },
      tables: { scopes: twPaired.scopes, receipt: { sources: twTableReceipts } },
    },
  );
  const cnGemText = addGemText(cnProjected.sidecar, curationDoc.gem_text, twTargets, patch, facts);
  const twGemText = addGemText(twProjected.sidecar, curationDoc.gem_text, twTargets, patch, facts);
  const labelsFor = sidecar => addDisplayLabels(sidecar, curationDoc.display_labels, twTargets,
    patch, request.facts.sha256, targetData.levelSkills);
  const cnLabels = labelsFor(cnProjected.sidecar);
  const twLabels = labelsFor(twProjected.sidecar);
  const zhCnDisplayRaw = Buffer.from(JSON.stringify(cnProjected.sidecar) + '\n');
  const zhTwDisplayRaw = Buffer.from(JSON.stringify(twProjected.sidecar) + '\n');

  // 7. Assemble all i18n members and package as a deterministic pobr-build-data-part/v1 ZIP.
  const allI18n = new Map([
    ...staticMembers,
    ['i18n/zh-CN/_meta.json', metaRaw],
    ['i18n/zh-CN/stat_lines.json', statLinesRaw],
    ['i18n/zh-CN/display_texts.json', zhCnDisplayRaw],
    ['i18n/zh-TW/display_texts.json', zhTwDisplayRaw],
  ]);
  const { members } = packageMembers(target, { directory: 'facts-candidate', files: allI18n });
  const partSource = {
    repository: REPOSITORY,
    channel: 'facts-candidate',
    facts: {
      asset: factsAsset,
      bytes: request.facts.bytes,
      sha256: request.facts.sha256,
      root_manifest_sha256: facts.source.root_manifest.sha256,
    },
    target_manifest: targetData.manifestPin,
  };
  const { zip, manifestRaw, expanded } = packageArchive(target, partSource, members);
  const asset = assetName(patch);

  const memberInventory = Object.fromEntries([...allI18n.keys()].sort(compare).map(name => {
    const raw = allI18n.get(name);
    const role = REBUILT_MEMBERS.has(name) ? 'rebuilt' : 'carried-base';
    return [name, {
      role,
      ...pinOf(raw),
      ...(role === 'carried-base' ? { source: staticProvenance[name] } : {}),
    }];
  }));

  const targetRejected = decisions => Object.fromEntries(Object.entries(decisions)
    .map(([scope, d]) => [scope, d.rejected.filter(row => row.reason !== 'not-in-game')]));

  const receipt = {
    schema: RECEIPT_SCHEMA,
    adoption: 'not-adopted',
    production_ready: false,
    target,
    package: { asset, ...pinOf(zip), expanded_bytes: expanded, part_manifest: pinOf(manifestRaw), index: localeIndex(allI18n) },
    inputs: {
      facts: facts.source,
      target: {
        manifest: targetData.manifestPin,
        overlays: targetData.overlays,
        cross_check: targetData.crossCheck,
      },
      curation: curationRead.provenance,
      stat_lines_base: statLinesBase.provenance,
      meta_base: metaBaseRead.provenance,
      ...(catalogLoaded ? { catalog: catalogLoaded.provenance } : {}),
      china_text: {
        eligible: china.map(item => ({
          tag: item.tables.source.tag,
          asset: item.tables.source.asset,
          realm: item.tables.source.realm,
          game_patch: item.tables.source.localized.source_identity.game_patch,
          bytes: item.tables.source.bytes,
          sha256: item.tables.source.sha256,
          root_manifest: item.tables.source.root_manifest,
          table_scopes: item.tables.source.scopes,
          has_item_classes_table: item.hasItemClasses,
          csd_manifest_sha256: item.csd.source.manifest_sha256,
        })),
        excluded: excludedChina,
      },
    },
    members: memberInventory,
    rebuilt: {
      'i18n/zh-CN/stat_lines.json': {
        official_csd_sources: china.length,
        official: officialMeta ? officialMeta.counts : null,
        supplements: supResult.counts,
      },
      'i18n/zh-CN/display_texts.json': {
        status: china.length === 0 ? 'no-eligible-china-text'
          : cnPaired.scopes.size ? 'china-text-matched' : 'no-compatible-china-table-row',
        item_classes_source: itemClassesSource,
        ...(supplemented.length ? { supplemented_base_names: supplemented } : {}),
        ...cnGemText,
        ...cnLabels,
        scopes: Object.fromEntries(Object.entries(cnProjected.sidecar.scopes).map(([k, v]) => [k, Object.keys(v).length])),
        entries: Object.keys(cnProjected.sidecar.entries).length,
        carried_from: cnProjected.sidecar.carried_from ?? [],
        official_tables: {
          adopted: Object.fromEntries(Object.keys(cnPaired.missing).map(scope => [scope, cnPaired.scopes.get(scope)?.size ?? 0])),
          missing: cnPaired.missing,
          owned_catalog_rows: cnProjected.owned_catalog_rows,
          counts: cnPaired.counts,
          target_rejected: targetRejected(cnPaired.decisions),
        },
        ...(cnProjected.names ? { names: cnProjected.names.counts } : {}),
      },
      'i18n/zh-TW/display_texts.json': {
        ...twGemText,
        ...twLabels,
        scopes: Object.fromEntries(Object.entries(twProjected.sidecar.scopes).map(([k, v]) => [k, Object.keys(v).length])),
        carried_from: twProjected.sidecar.carried_from ?? [],
        official_tables: {
          adopted: Object.fromEntries([...twTargets.keys()].map(scope => [scope, twPaired.scopes.get(scope)?.size ?? 0])),
          missing: twPaired.missing,
          counts: twPaired.counts,
          target_rejected: targetRejected(twPaired.decisions),
        },
      },
    },
  };

  const receiptRaw = encoded(receipt);
  const sums = sha256sums({ [asset]: digest(zip), 'receipt.json': digest(receiptRaw) });

  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, asset), zip, { flag: 'wx' });
  fs.writeFileSync(path.join(output, 'manifest.json'), manifestRaw, { flag: 'wx' });
  fs.writeFileSync(path.join(output, 'receipt.json'), receiptRaw, { flag: 'wx' });
  fs.writeFileSync(path.join(output, 'SHA256SUMS'), sums, { flag: 'wx' });

  return { out: output, asset, zip, manifestRaw, receipt, receiptRaw };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const usage = 'Usage: --request file.json --out .cache/fresh';
  try {
    const { request, out } = parseRequiredArgs(process.argv.slice(2), ['request', 'out'], {
      invalidMessage: usage, missingMessage: usage,
    });
    const built = await buildFactsLocale(strictJson(fs.readFileSync(request)), out);
    console.log(JSON.stringify({
      target: built.receipt.target,
      package: { asset: built.receipt.package.asset, bytes: built.receipt.package.bytes, sha256: built.receipt.package.sha256 },
      receipt: pinOf(built.receiptRaw),
      members: Object.fromEntries(Object.entries(built.receipt.members).map(([k, v]) => [k, v.role])),
    }));
  } catch (error) {
    console.error(`release:build-facts: ${error.message}`);
    process.exitCode = 1;
  }
}
