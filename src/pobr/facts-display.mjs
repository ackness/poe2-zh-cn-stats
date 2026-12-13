// Local display candidates from P1-D facts and explicitly pinned China-derived text ZIPs.
// This compares client table rows, not PoBR runtime membership. It never writes a Release ZIP.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strictJson } from '../strict-json.mjs';
import { readZip } from '../release/stored-zip.mjs';
import { projectDisplayTexts } from './display-texts.mjs';
import { INPUT_SCHEMA, NAME_SCOPE, ITEM_CLASS_SCOPE, TABLE_SCOPES, pairOfficialTables, readOfficialTablePair } from './official-tables.mjs';
import { HEX64, parseRequiredArgs, pinOf, readPinned } from './pinned.mjs';

const REQUEST_SCHEMA = 'pobr-facts-display-request/v1';
const CACHE = fileURLToPath(new URL('../../.cache', import.meta.url));
const TABLE_ROOT = 'display-tables/';
const DEFAULT = `${TABLE_ROOT}default/`;
const TW = `${TABLE_ROOT}traditional-chinese/`;
const CN = `${TABLE_ROOT}simplified-chinese/`;
export const REPOSITORY = 'ackness/repoe';
const MIB = 1024 * 1024;
export const MAX_ZIP_BYTES = 256 * MIB;
export const PATCH = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))*[a-z]?)?$/u;
const CHINA_TAG = /^(china-text|inputs)\/([0-9]+\.[0-9]+(?:\.[0-9]+(?:\.[0-9]+)*[a-z]?)?)-([1-9]\d*)$/u;
const require = (ok, message) => { if (!ok) throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function splitPatch(value) {
  const suffix = /[a-z]$/u.test(value) ? value.slice(-1) : '';
  const numeric = suffix ? value.slice(0, -1) : value;
  return { parts: numeric.split('.').map(BigInt), suffix };
}

export function comparePatches(a, b) {
  const left = splitPatch(a), right = splitPatch(b);
  for (let i = 0; i < Math.min(left.parts.length, right.parts.length); i++) {
    const order = compare(left.parts[i], right.parts[i]);
    if (order) return order;
  }
  return compare(left.parts.length, right.parts.length) || compare(left.suffix, right.suffix);
}

export function validatePin(spec, keys, label) {
  require(object(spec) && Object.keys(spec).every(key => keys.includes(key)) && typeof spec.file === 'string'
    && spec.file.trim() && Number.isSafeInteger(spec.bytes) && spec.bytes > 0 && spec.bytes <= MAX_ZIP_BYTES
    && typeof spec.sha256 === 'string' && HEX64.test(spec.sha256), `${label}: invalid file pin`);
}

export function chinaSpec(spec, index) {
  const label = `china_text[${index}]`;
  validatePin(spec, ['file', 'bytes', 'sha256', 'tag'], label);
  const match = typeof spec.tag === 'string' && CHINA_TAG.exec(spec.tag);
  require(match && PATCH.test(match[2]), `${label}: expected a china-text/<patch>-<n> or historical inputs/<patch>-<n> tag`);
  const [, channel, patch, sequence] = match;
  const asset = channel === 'inputs' ? `repoe-input-china_text-${patch}.zip` : `repoe-china-text-${patch}.zip`;
  return { spec: { ...spec, repository: REPOSITORY, asset }, patch, channel, sequence: BigInt(sequence) };
}

export function readDisplayPair(spec, patch, locale, { raw: providedRaw = null } = {}) {
  const intl = locale === 'zh-TW', localized = intl ? TW : CN, realm = intl ? 'international' : 'china';
  const label = spec.tag ?? spec.asset;
  const raw = providedRaw ?? readPinned(spec.file, spec.sha256, { bytes: spec.bytes, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true });
  const tableMembers = new Set([DEFAULT, localized].flatMap(dir => ['manifest.json', 'source-lock.json', 'tables.json'].map(name => dir + name)));
  const archive = readZip(raw, name => {
    if (name.startsWith(DEFAULT) || name.startsWith(localized)) require(tableMembers.has(name), `${label}: unexpected display table member ${name}`);
    return name === 'manifest.json' || tableMembers.has(name);
  }, { maxMemberBytes: 64 * MIB });
  for (const [name, { mode }] of archive) require(!(mode & 0o170000) || (mode & 0o170000) === 0o100000, `${label}: ${name} is not a regular ZIP member`);
  const manifestRaw = archive.get('manifest.json')?.raw;
  require(manifestRaw, `${label}: missing root manifest.json`);
  const root = strictJson(manifestRaw);
  require(root?.schema === INPUT_SCHEMA && root.name === (intl ? 'facts' : 'china_text') && object(root.files)
    && root.target?.game === 'poe2' && root.target?.game_patch === patch && root.target?.realm === realm,
  `${label}: expected ${intl ? 'facts' : 'china_text'} for poe2 ${patch} realm ${realm}`);
  const manifestPin = dir => {
    const member = archive.get(`${dir}manifest.json`)?.raw;
    require(member, `${label}: missing ${dir}manifest.json`);
    return pinOf(member).sha256;
  };
  const source = readOfficialTablePair(archive, { ...spec, default: DEFAULT, localized,
    scopes: intl ? TABLE_SCOPES : [...TABLE_SCOPES, 'BaseItemTypes.Name'],
    default_manifest_sha256: manifestPin(DEFAULT), localized_manifest_sha256: manifestPin(localized) }, locale, { strictIdentity: true });
  return { ...source, root, source: { ...source.source, root_manifest: pinOf(manifestRaw), scopes: [...source.scopes.keys()] } };
}

export function englishTargets(scope, pair) {
  const targets = new Map([...pair.english].flatMap(([id, value]) =>
    value === undefined ? [[id, null]] : value?.trim() ? [[id, value]] : []));
  // Class selectors have only English names. Check uniqueness before missing
  // translations are filtered out, or a duplicate can appear unambiguous.
  if (scope === 'Characters.Name') {
    const seen = new Map();
    for (const [id, english] of targets) {
      if (english === null) continue;
      if (seen.has(english)) {
        targets.set(seen.get(english), null);
        targets.set(id, null);
      } else seen.set(english, id);
    }
  }
  return targets;
}

export function createFactsDisplayCandidate(request, out) {
  require(object(request) && request.schema === REQUEST_SCHEMA
    && Object.keys(request).every(key => ['schema', 'game_patch', 'facts', 'china_text'].includes(key))
    && typeof request.game_patch === 'string' && PATCH.test(request.game_patch), `expected ${REQUEST_SCHEMA} with a game_patch`);
  const patch = request.game_patch;
  validatePin(request.facts, ['file', 'bytes', 'sha256'], 'facts');
  const candidates = Object.hasOwn(request, 'china_text') ? request.china_text : [];
  require(Array.isArray(candidates), 'china_text must list pinned sources');
  const ranked = candidates.map(chinaSpec);
  for (const key of ['sha256', 'tag']) require(new Set(ranked.map(row => row.spec[key])).size === ranked.length, `china_text repeats ${key}`);
  // Release sequence numbers are only comparable within their own channel.
  ranked.sort((a, b) => comparePatches(b.patch, a.patch) || compare(a.channel, b.channel) || compare(b.sequence, a.sequence));
  const output = path.resolve(out);
  require(output.startsWith(CACHE + path.sep) && fs.realpathSync(path.dirname(output)) === path.dirname(output) && !fs.existsSync(output),
    'Output must be a fresh repository cache candidate');

  const facts = readDisplayPair({ ...request.facts, repository: REPOSITORY, asset: `repoe-facts-${patch}.zip` }, patch, 'zh-TW');
  const targets = new Map([...facts.scopes].map(([scope, pair]) => [scope, englishTargets(scope, pair)]));
  const china = [], excluded = [];
  for (const { spec, patch: sourcePatch } of ranked) {
    if (comparePatches(sourcePatch, patch) > 0) {
      const { tag, bytes, sha256, asset } = spec;
      excluded.push({ tag, bytes, sha256, asset, tag_patch: sourcePatch, reason: 'future-patch' });
    } else china.push(readDisplayPair(spec, sourcePatch, 'zh-CN'));
  }

  const files = new Map(), locales = {};
  for (const [locale, sources] of [['zh-CN', china], ['zh-TW', [facts]]]) {
    const paired = pairOfficialTables(sources, targets, { candidate: true });
    const receipts = sources.map(({ source }, i) => ({ ...source, counts: paired.counts[i] }));
    const adopted = Object.fromEntries([...targets.keys()].map(scope => [scope, paired.scopes.get(scope)?.size ?? 0]));
    const first = receipts.find(source => Object.values(source.counts).some(count => count.adopted));
    locales[locale] = { sources: receipts, adopted, missing: paired.missing, decisions: paired.decisions,
      ...(locale === 'zh-CN' ? { excluded, status: first ? 'matched' : receipts.length ? 'no-compatible-row' : 'no-eligible-china-text' } : {}) };
    if (!first) continue;
    const emptyCatalog = { game_patch: patch, realm: 'international', locale, records: [] };
    const projection = { scopes: [...targets.keys()], literals: 'all-catalog-conflict-participants' };
    const { sidecar } = projectDisplayTexts(emptyCatalog, () => {}, first.localized.manifest_sha256, projection, {
      game: { sha256: facts.source.sha256, targets: targets.get(NAME_SCOPE), itemClasses: targets.get(ITEM_CLASS_SCOPE) },
      tables: { scopes: paired.scopes, receipt: { sources: receipts } },
    });
    files.set(`i18n/${locale}/display_texts.json`, Buffer.from(JSON.stringify(sidecar) + '\n'));
  }

  const receipt = { schema: 'pobr-facts-display-receipt/v1', adoption: 'not-adopted', production_ready: false,
    target: { game: 'poe2', game_patch: patch, realm: 'international' }, target_scope: 'client-display-tables',
    facts: facts.source, locales, files: Object.fromEntries([...files].map(([name, raw]) => [name, pinOf(raw)])) };
  fs.mkdirSync(output);
  for (const [name, raw] of [...files, ['receipt.json', JSON.stringify(receipt, null, 2) + '\n']]) {
    const file = path.join(output, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw, { flag: 'wx' });
  }
  return receipt;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const usage = 'Usage: --request file.json --out .cache/fresh';
    const { request, out } = parseRequiredArgs(process.argv.slice(2), ['request', 'out'], { invalidMessage: usage, missingMessage: usage });
    const receipt = createFactsDisplayCandidate(strictJson(fs.readFileSync(request)), out);
    console.log(JSON.stringify({ target: receipt.target, files: receipt.files, coverage: Object.fromEntries(
      Object.entries(receipt.locales).map(([locale, { adopted, missing }]) => [locale, { adopted, missing }])) }));
  } catch (error) { console.error(`pobr:facts-display: ${error.message}`); process.exitCode = 1; }
}
