// Build and stage the language package from verified facts and China-text Releases.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { validateSupplements } from '../pobr/display-supplements.mjs';
import { strictJson } from '../strict-json.mjs';
import {
  MAX_ZIP_BYTES,
  PATCH,
  REPOSITORY as REPOE_REPOSITORY,
  comparePatches,
} from '../pobr/facts-display.mjs';
import { HEX64, pinOf, readPinned, sha256 as digest } from '../pobr/pinned.mjs';
import {
  REPOSITORY,
  ROOT,
  encoded,
  git,
  log,
  readRegular,
  require,
  safeRelative,
  sha256sums,
} from './build.mjs';
import { buildFactsLocale, REQUEST_SCHEMA, STATIC_MEMBERS } from './build-facts.mjs';
import {
  BRANCH,
  REMOTE,
  TAG_PREFIX,
  defaultRunner,
  draftProblem,
  finishDraft,
  ghProblem,
  listRemoteTags,
  nextSequence,
  preflight,
  sequences,
  shellJoin,
  tagName,
} from './publish.mjs';
import { readZip } from './stored-zip.mjs';

export const BASE_CONFIG_SCHEMA = 'pobr-locale-base/v1';
export const DEFAULT_BASE_CONFIG = 'config/locale-base.json';
export const PUBLISH_PLAN_SCHEMA = 'pobr-locale-publish-plan/v1';
export const PUBLISH_RESULT_SCHEMA = 'pobr-locale-publish-result/v1';

const HEX40 = /^[0-9a-f]{40}$/u;
export const FACTS_TAG = /^facts\/([0-9]+\.[0-9]+(?:\.[0-9]+(?:\.[0-9]+)*[a-z]?)?)-([1-9][0-9]*)$/u;
export const LOCALE_TAG = /^locale\/([0-9]+\.[0-9]+(?:\.[0-9]+(?:\.[0-9]+)*[a-z]?)?)-([1-9][0-9]*)$/u;
const CHINA_TAG = /^(china-text|inputs)\/([0-9]+\.[0-9]+(?:\.[0-9]+(?:\.[0-9]+)*[a-z]?)?)-([1-9][0-9]*)$/u;
const SUMS_LINE = /^([0-9a-f]{64}) [ *]([A-Za-z0-9._-]+)$/u;
const BASE_TAG = /^(?:locale|handoff)\/[a-zA-Z0-9._-]+$/u;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const say = message => log('locale:publish', message);
const bullets = items => items.map(item => `  - ${item}`).join('\n');

// --- pure helpers & config validation ------------------------------------------------------------

export function parseSha256Sums(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
  require(Buffer.byteLength(text, 'utf8') <= 64 * 1024, 'SHA256SUMS exceeds size bound');
  const digests = Object.create(null);
  for (const line of text.replace(/\r?\n$/u, '').split(/\r?\n/u)) {
    if (!line) continue;
    const match = SUMS_LINE.exec(line);
    require(match, `Malformed SHA256SUMS line: ${JSON.stringify(line)}`);
    const [, hash, name] = match;
    require(!Object.hasOwn(digests, name), `SHA256SUMS repeats asset ${name}`);
    digests[name] = hash;
  }
  return digests;
}

function validateGitBlobPin(spec, label, { allowRepository = false } = {}) {
  const allowed = allowRepository
    ? ['repository', 'tag', 'revision', 'path', 'bytes', 'sha256']
    : ['tag', 'revision', 'path', 'bytes', 'sha256'];
  require(object(spec) && Object.keys(spec).every(k => allowed.includes(k))
    && typeof spec.tag === 'string' && BASE_TAG.test(spec.tag)
    && typeof spec.revision === 'string' && HEX40.test(spec.revision)
    && typeof spec.path === 'string' && spec.path.trim()
    && Number.isSafeInteger(spec.bytes) && spec.bytes > 0 && spec.bytes <= MAX_ZIP_BYTES
    && typeof spec.sha256 === 'string' && HEX64.test(spec.sha256),
  `${label}: expected pinned git blob {tag, revision, path, bytes, sha256}`);
  safeRelative(spec.path);
  if (allowRepository) require(spec.repository === REPOE_REPOSITORY, `${label}: expected repository ${REPOE_REPOSITORY}`);
}

export function loadBaseConfig(file = DEFAULT_BASE_CONFIG, repo = ROOT) {
  const resolved = path.resolve(repo, file);
  require(fs.realpathSync(resolved) === resolved, `Base config path contains a symlink: ${file}`);
  const raw = fs.readFileSync(resolved);
  const config = strictJson(raw);
  const allowed = ['schema', 'curation', 'stat_lines_base', 'meta_base', 'static_members',
    'catalog', 'compat_seed', 'target_compiler', 'historical_replay'];
  require(object(config) && config.schema === BASE_CONFIG_SCHEMA
    && Object.keys(config).every(k => allowed.includes(k)),
  `${file}: expected ${BASE_CONFIG_SCHEMA}`);
  require(object(config.curation) && typeof config.curation.path === 'string', `${file}: curation.path is required`);
  safeRelative(config.curation.path);
  validateGitBlobPin(config.stat_lines_base, `${file}: stat_lines_base`);
  validateGitBlobPin(config.meta_base, `${file}: meta_base`);
  require(object(config.static_members), `${file}: static_members must be an object`);
  const missing = STATIC_MEMBERS.filter(name => !Object.hasOwn(config.static_members, name));
  const extra = Object.keys(config.static_members).filter(name => !STATIC_MEMBERS.includes(name));
  require(!missing.length && !extra.length,
    `${file}: static_members must list exactly the ten base members (missing: ${missing}; extra: ${extra})`);
  for (const name of STATIC_MEMBERS) validateGitBlobPin(config.static_members[name], `${file}: static_members.${name}`);
  if (config.catalog !== undefined) {
    require(object(config.catalog) && object(config.catalog.archive)
      && Object.keys(config.catalog).every(k => ['archive', 'supplement'].includes(k)),
    `${file}: catalog expects {archive[, supplement]}`);
    validateGitBlobPin(config.catalog.archive, `${file}: catalog.archive`);
    if (config.catalog.supplement !== undefined) validateGitBlobPin(config.catalog.supplement, `${file}: catalog.supplement`);
  }
  validateGitBlobPin(config.compat_seed, `${file}: compat_seed`, { allowRepository: true });
  require(object(config.target_compiler) && config.target_compiler.repository === 'ackness/pobr'
    && (config.target_compiler.revision === null || (typeof config.target_compiler.revision === 'string' && HEX40.test(config.target_compiler.revision)))
    && config.target_compiler.crate === 'pobr-pack'
    && typeof config.target_compiler.rules_path === 'string' && config.target_compiler.rules_path.trim(),
  `${file}: invalid target_compiler`);
  safeRelative(config.target_compiler.rules_path);
  require(object(config.historical_replay) && config.historical_replay.repository === REPOSITORY
      && typeof config.historical_replay.tag === 'string' && BASE_TAG.test(config.historical_replay.tag)
      && typeof config.historical_replay.revision === 'string' && HEX40.test(config.historical_replay.revision),
    `${file}: invalid historical_replay`);
  return config;
}

function ensureBaseObjects(repo, config, { offline }) {
  const pins = [config.stat_lines_base, config.meta_base, ...Object.values(config.static_members),
    config.catalog?.archive, config.catalog?.supplement].filter(Boolean);
  for (const [tag, revision] of new Map(pins.map(pin => [pin.tag, pin.revision]))) {
    const ref = `refs/tags/${tag}`;
    if (!offline && git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status !== 0) {
      const fetched = git(repo, ['fetch', '--quiet', '--no-tags', `https://github.com/${REPOSITORY}.git`, `${ref}:${ref}`], { online: true });
      require(fetched.status === 0, `Cannot fetch base ${tag}: ${fetched.stderr}`);
    }
    require(git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).stdout.trim() === revision,
      `Base tag ${tag} must point to ${revision}`);
  }
  for (const { revision, path: file, bytes, sha256 } of pins) {
    const found = spawnSync('git', ['--no-replace-objects', '-C', repo, 'cat-file', 'blob', `${revision}:${file}`],
      { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: MAX_ZIP_BYTES });
    require(found.status === 0 && found.stdout.length === bytes && digest(found.stdout) === sha256,
      `Base ${revision}:${file} differs from its pin or is unavailable`);
  }
}

function ensureCacheDirectory(repo, dir) {
  require(fs.realpathSync(repo) === repo, 'Repository path contains a symlink');
  const parts = path.relative(repo, dir).split(path.sep);
  require(parts[0] === '.cache', `Output directory must be under .cache/: ${dir}`);
  let current = repo;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      fs.mkdirSync(current, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    require(fs.lstatSync(current).isDirectory(), `Expected a directory without symlinks: ${current}`);
  }
  return dir;
}

function stripTag(spec) {
  return { revision: spec.revision, path: spec.path, bytes: spec.bytes, sha256: spec.sha256 };
}

// --- release discovery & verification ------------------------------------------------------------

// Query paginated public GitHub Releases of `repository`. Errors throw loudly (never empty).
export function listPublicReleases(run, repository = REPOE_REPOSITORY) {
  const result = run([
    'gh', 'api', '--paginate', `repos/${repository}/releases`,
    '--jq', '.[] | {tag_name,draft,prerelease,published_at,assets:[.assets[].name]}',
  ], { capture: true });
  require(result.status === 0,
    `Failed to query ${repository} Releases: ${result.stderr.toString().trim() || `exit ${result.status}`}`);
  const text = result.stdout.toString('utf8').trim();
  if (!text) return [];
  const rows = text.split('\n').map(line => strictJson(Buffer.from(line)));
  return rows
    .filter(row => object(row) && row.draft === false && row.prerelease === false
      && typeof row.published_at === 'string' && row.published_at.length > 0
      && typeof row.tag_name === 'string')
    .map(({ tag_name, assets }) => {
      require(Array.isArray(assets) && assets.every(item => typeof item === 'string'), `Invalid assets for ${tag_name}`);
      return { tag_name, assets };
    });
}

export function discoverFactsRelease(releases, patch) {
  require(PATCH.test(patch), `Invalid patch: ${patch}`);
  const expectedAsset = `repoe-facts-${patch}.zip`;
  const candidates = [];
  for (const rel of releases) {
    const match = FACTS_TAG.exec(rel.tag_name);
    if (!match || match[1] !== patch) continue;
    candidates.push({ tag: rel.tag_name, sequence: BigInt(match[2]), assets: rel.assets });
  }
  candidates.sort((a, b) => compare(b.sequence, a.sequence));
  require(candidates.length, `No published facts/${patch}-<n> Release found on ${REPOE_REPOSITORY}`);
  const { tag, assets } = candidates[0];
  require(assets.includes(expectedAsset) && assets.includes('SHA256SUMS'),
    `${REPOE_REPOSITORY}@${tag}: expected ${expectedAsset} and SHA256SUMS`);
  return { tag, asset: expectedAsset };
}

export function discoverChinaTextReleases(releases, targetPatch) {
  require(PATCH.test(targetPatch), `Invalid target patch: ${targetPatch}`);
  const eligible = [], excluded = [];
  for (const rel of releases) {
    const match = CHINA_TAG.exec(rel.tag_name);
    if (!match || !PATCH.test(match[2])) continue;
    const [, channel, sourcePatch, seq] = match;
    const asset = channel === 'china-text'
      ? `repoe-china-text-${sourcePatch}.zip`
      : `repoe-input-china_text-${sourcePatch}.zip`;
    if (channel === 'inputs' && !rel.assets.includes(asset)) continue;
    const entry = { tag: rel.tag_name, channel, patch: sourcePatch, sequence: BigInt(seq), asset };
    if (comparePatches(sourcePatch, targetPatch) > 0) {
      excluded.push({ tag: entry.tag, asset: entry.asset, tag_patch: sourcePatch, reason: 'future-patch' });
    } else {
      require(rel.assets.includes(asset) && rel.assets.includes('SHA256SUMS'),
        `${REPOE_REPOSITORY}@${entry.tag}: expected ${asset} and SHA256SUMS`);
      eligible.push(entry);
    }
  }
  eligible.sort((a, b) => comparePatches(b.patch, a.patch) || compare(a.channel, b.channel) || compare(b.sequence, a.sequence));
  excluded.sort((a, b) => comparePatches(b.tag_patch, a.tag_patch) || compare(a.tag, b.tag));
  return { eligible, excluded };
}

function safeCacheWrite(cacheDir, sha256, raw) {
  require(fs.lstatSync(cacheDir).isDirectory(), 'Input cache must be a directory without symlinks');
  const dest = path.join(cacheDir, sha256);
  if (fs.existsSync(dest)) {
    const existing = readPinned(dest, sha256, { bytes: raw.length, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true });
    require(existing.equals(raw), `Cached asset ${sha256} differs from verified download`);
    return dest;
  }
  const tmp = path.join(cacheDir, `.tmp-${sha256}-${process.pid}-${Math.random().toString(16).slice(2, 10)}`);
  fs.writeFileSync(tmp, raw, { flag: 'wx' });
  try {
    fs.renameSync(tmp, dest);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    if (!fs.existsSync(dest)) throw error;
    readPinned(dest, sha256, { bytes: raw.length, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true });
  }
  return dest;
}

export function readReleaseState(run, repository, tag) {
  const args = ['gh', 'release', 'view', tag, '--repo', repository, '--json', 'tagName,isDraft,isPrerelease,publishedAt,assets'];
  const result = run(args, { capture: true });
  if (result.status !== 0 && /^release not found$/iu.test(result.stderr.toString().trim())) return null;
  require(result.status === 0, `Cannot query ${repository}@${tag}: ${result.stderr.toString().trim()}`);
  const release = strictJson(result.stdout);
  require(release.tagName === tag && typeof release.isDraft === 'boolean' && typeof release.isPrerelease === 'boolean'
    && Array.isArray(release.assets), `Invalid Release metadata for ${repository}@${tag}`);
  return release;
}

export function readReleaseSums(run, repository, tag) {
  return parseSha256Sums(command(run, ['gh', 'release', 'download', tag, '--repo', repository,
    '--pattern', 'SHA256SUMS', '--output', '-'], `Read ${repository}@${tag} SHA256SUMS`));
}

export function downloadVerifiedReleaseAsset(run, { repository, tag, asset, workDir, cacheDir }) {
  const meta = readReleaseState(run, repository, tag);
  require(meta && !meta.isDraft && !meta.isPrerelease && meta.publishedAt,
    `${repository}@${tag}: expected a published non-draft, non-prerelease Release`);
  require(meta.assets.some(item => item.name === asset && item.state === 'uploaded'
    && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= MAX_ZIP_BYTES),
  `${repository}@${tag}: missing or oversized ${asset}`);
  const sums = readReleaseSums(run, repository, tag);
  const expected = meta.assets.find(item => item.name === asset);
  require(!expected.digest || expected.digest === `sha256:${sums[asset]}`,
    `${repository}@${tag}: ${asset} digest differs from SHA256SUMS`);

  const fresh = fs.mkdtempSync(path.join(workDir, 'dl-'));
  try {
    const expectedSha = sums[asset];
    require(typeof expectedSha === 'string' && HEX64.test(expectedSha),
      `${repository}@${tag}: SHA256SUMS does not list ${asset}`);

    const cachedPath = path.join(cacheDir, expectedSha);
    if (fs.existsSync(cachedPath)) {
      const existing = readPinned(cachedPath, expectedSha, {
        bytes: expected.size, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: `${tag}/${asset}(cache)`,
      });
      const actual = pinOf(existing);
      require(actual.bytes > 0, `${repository}@${tag}: cached ${asset} is empty`);
      return { file: cachedPath, bytes: actual.bytes, sha256: actual.sha256, repository, tag, asset, trusted: true };
    }

    const dlAsset = run([
      'gh', 'release', 'download', tag, '--repo', repository, '--dir', fresh,
      '--pattern', asset,
    ], { capture: true });
    require(dlAsset.status === 0, `gh release download ${tag} (${asset}) failed: ${dlAsset.stderr.toString().trim()}`);
    const raw = readPinned(path.join(fresh, asset), expectedSha, {
      bytes: expected.size, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: `${tag}/${asset}`,
    });
    const actual = pinOf(raw);
    require(actual.bytes > 0, `${repository}@${tag}: ${asset} is empty`);
    const cached = safeCacheWrite(cacheDir, actual.sha256, raw);
    return { file: cached, bytes: actual.bytes, sha256: actual.sha256, repository, tag, asset, trusted: true };
  } finally {
    fs.rmSync(fresh, { recursive: true, force: true });
  }
}

function readLocalFactsZip(filePath, expectedPatch = null) {
  const resolved = path.resolve(filePath);
  require(fs.realpathSync(resolved) === resolved, `Local facts path contains a symlink: ${filePath}`);
  const stat = fs.lstatSync(resolved);
  require(stat.isFile() && stat.size > 0 && stat.size <= MAX_ZIP_BYTES, `Invalid local facts file: ${filePath}`);
  const raw = fs.readFileSync(resolved);
  const actual = pinOf(raw);
  const archive = readZip(raw, name => name === 'manifest.json', { maxMemberBytes: 16 * 1024 * 1024 });
  const manifestRaw = archive.get('manifest.json')?.raw;
  require(manifestRaw, `${filePath}: missing manifest.json`);
  const manifest = strictJson(manifestRaw);
  const patch = manifest?.target?.game_patch;
  require(typeof patch === 'string' && PATCH.test(patch), `${filePath}: manifest missing valid target.game_patch`);
  require(!expectedPatch || patch === expectedPatch,
    `--patch ${expectedPatch} differs from local facts target.game_patch ${patch}`);
  return { file: resolved, ...actual, patch, asset: `repoe-facts-${patch}.zip`, trusted: false, source: 'local-file' };
}

function readLocalChinaSpec(value) {
  const eq = value.indexOf('=');
  require(eq > 0, `Local --china-text must have the form <tag>=<path> (got ${JSON.stringify(value)})`);
  const tag = value.slice(0, eq), filePath = value.slice(eq + 1);
  const match = CHINA_TAG.exec(tag);
  require(match, `Invalid China-text tag in --china-text: ${tag}`);
  const resolved = path.resolve(filePath);
  require(fs.realpathSync(resolved) === resolved, `Local china_text path contains a symlink: ${filePath}`);
  const stat = fs.lstatSync(resolved);
  require(stat.isFile() && stat.size > 0 && stat.size <= MAX_ZIP_BYTES, `Invalid local china_text file: ${filePath}`);
  const raw = fs.readFileSync(resolved);
  return { file: resolved, ...pinOf(raw), tag, trusted: false, source: 'local-file' };
}

// --- compat-seed & target projection -------------------------------------------------------------

export function resolveCompatSeed(seedSpec, { compatSeedFile, compatSeedRepo, cacheDir, workDir, run, offline }) {
  if (compatSeedFile) {
    const resolved = path.resolve(compatSeedFile);
    readPinned(resolved, seedSpec.sha256, {
      bytes: seedSpec.bytes, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: 'compat_seed',
    });
    return resolved;
  }
  const cached = path.join(cacheDir, seedSpec.sha256);
  if (fs.existsSync(cached)) {
    readPinned(cached, seedSpec.sha256, {
      bytes: seedSpec.bytes, maxBytes: MAX_ZIP_BYTES, rejectSymlinkPath: true, label: 'compat_seed(cache)',
    });
    return cached;
  }
  const readBlobFromGit = gitDir => {
    const res = spawnSync('git', ['--no-replace-objects', '-C', gitDir, 'cat-file', 'blob', `${seedSpec.revision}:${seedSpec.path}`],
      { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: MAX_ZIP_BYTES });
    if (res.error || res.status !== 0) return null;
    const raw = res.stdout;
    const actual = pinOf(raw);
    require(actual.bytes === seedSpec.bytes && actual.sha256 === seedSpec.sha256,
      `compat_seed from ${gitDir} differs from pinned {bytes, sha256}`);
    return safeCacheWrite(cacheDir, seedSpec.sha256, raw);
  };
  if (compatSeedRepo) {
    const resolvedRepo = path.resolve(compatSeedRepo);
    const file = readBlobFromGit(resolvedRepo);
    require(file, `compat_seed ${seedSpec.revision}:${seedSpec.path} not found in ${resolvedRepo}`);
    return file;
  }
  require(!offline, 'Offline compat_seed missing; provide --compat-seed or --compat-seed-repo');
  // Fetch the immutable tag into a bare repo under workDir and verify exact bytes + sha256.
  const bare = path.join(workDir, 'repoe-seed.git');
  command(run, ['git', 'init', '--bare', '--quiet', bare], 'Initialize compat_seed store');
  const ref = `refs/tags/${seedSpec.tag}`;
  command(run, ['git', '-C', bare, 'fetch', '--quiet', '--depth=1', `https://github.com/${seedSpec.repository}.git`, `${ref}:${ref}`],
    'Fetch pinned compat_seed');
  require(git(bare, ['rev-parse', `${ref}^{commit}`]).stdout.trim() === seedSpec.revision, 'compat_seed tag differs from its pinned revision');
  const file = readBlobFromGit(bare);
  require(file, `compat_seed ${seedSpec.revision}:${seedSpec.path} missing after fetching ${seedSpec.tag}`);
  return file;
}

function command(run, args, label) {
  const result = run(args, { capture: true });
  require(result.status === 0, `${label}: ${result.stderr.toString().trim() || result.stdout.toString().trim() || `exit ${result.status}`}`);
  return result.stdout;
}

function compilePinnedPobr(compiler, workDir, run) {
  const comparison = strictJson(command(run, ['gh', 'api', `repos/${compiler.repository}/compare/${compiler.revision}...master`],
    'Verify the pinned PoBR compiler is on master'));
  require(['ahead', 'identical'].includes(comparison.status) && comparison.merge_base_commit?.sha === compiler.revision,
    'Pinned PoBR compiler revision must be on ackness/pobr master');
  const checkout = path.join(workDir, 'pobr');
  command(run, ['git', 'init', '--quiet', checkout], 'Initialize PoBR compiler checkout');
  command(run, ['git', '-C', checkout, 'fetch', '--quiet', '--depth=1', '--no-tags',
    `https://github.com/${compiler.repository}.git`, compiler.revision], 'Fetch pinned PoBR compiler');
  command(run, ['git', '-C', checkout, 'checkout', '--quiet', '--detach', compiler.revision], 'Check out pinned PoBR compiler');
  require(git(checkout, ['rev-parse', 'HEAD']).stdout.trim() === compiler.revision, 'PoBR compiler checkout differs from its pin');
  const target = path.join(workDir, 'cargo-target');
  // A fresh target directory binds the executable to this checkout and its Cargo.lock.
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const build = spawnSync('cargo', ['build', '--locked', '--release', '--package', compiler.crate, '--target-dir', target],
    { cwd: checkout, env, stdio: 'inherit' });
  if (build.error) throw build.error;
  require(build.status === 0, `Build pinned pobr-pack failed: exit ${build.status}`);
  return { bin: path.join(target, 'release', compiler.crate), rules: path.join(checkout, compiler.rules_path) };
}

export function prepareTargetProjection({
  patch, factsFile, baseConfig, targetDir, pobrRepo, pobrPack, pobrRules,
  compatSeedFile, compatSeedRepo, workDir, cacheDir, run, offline,
}) {
  const t0 = performance.now();
  if (targetDir) {
    const dir = path.resolve(targetDir);
    require(fs.realpathSync(dir) === dir, `--target-dir contains a symlink: ${targetDir}`);
    const manifestPath = path.join(dir, 'manifest.json');
    require(fs.existsSync(manifestPath), `--target-dir missing manifest.json: ${manifestPath}`);
    const raw = fs.readFileSync(manifestPath);
    return {
      dir,
      manifest: pinOf(raw),
      mode: 'external-target-dir',
      trusted: false,
      compat_seed: null,
      compiler: null,
      elapsed_ms: Math.round(performance.now() - t0),
    };
  }

  const compiler = baseConfig.target_compiler;
  const localCompiler = Boolean(pobrRepo || pobrPack);
  const repoDir = pobrRepo ? path.resolve(pobrRepo) : null;
  let packBin, rulesDir;
  if (localCompiler) {
    packBin = path.resolve(pobrPack ?? path.join(repoDir, 'target/release/pobr-pack'));
    rulesDir = path.resolve(pobrRules ?? path.join(repoDir, compiler.rules_path));
  } else {
    require(compiler.revision && !offline, 'Pin target_compiler.revision or supply a local preview compiler');
    ({ bin: packBin, rules: rulesDir } = compilePinnedPobr(compiler, workDir, run));
  }
  require(fs.existsSync(packBin) && fs.realpathSync(packBin) === packBin && fs.statSync(packBin).isFile(),
    `pobr-pack binary not found or is a symlink: ${packBin}`);
  require(fs.existsSync(rulesDir) && fs.realpathSync(rulesDir) === rulesDir && fs.statSync(rulesDir).isDirectory(),
    `pobr rules directory not found or is a symlink: ${rulesDir}`);

  const seed = resolveCompatSeed(baseConfig.compat_seed, { compatSeedFile, compatSeedRepo, cacheDir, workDir, run, offline });

  fs.mkdirSync(workDir, { recursive: true });
  const outRoot = fs.mkdtempSync(path.join(workDir, 'target-proj-'));
  const res = run([
    packBin, 'build',
    '--facts', factsFile,
    '--compat-seed', seed,
    '--rules', rulesDir,
    '--out', outRoot,
  ], { capture: true });
  require(res.status === 0,
    `pobr-pack build failed (exit ${res.status}): ${res.stderr.toString().trim() || res.stdout.toString().trim()}`);
  const patchDir = path.join(outRoot, patch);
  const manifestPath = path.join(patchDir, 'manifest.json');
  require(fs.existsSync(manifestPath), `pobr-pack build did not produce ${manifestPath}`);
  const manifestRaw = fs.readFileSync(manifestPath);
  return {
    dir: patchDir,
    manifest: pinOf(manifestRaw),
    mode: 'pobr-pack',
    trusted: !localCompiler,
    compat_seed: baseConfig.compat_seed,
    compiler: { repository: compiler.repository, revision: localCompiler ? null : compiler.revision },
    binarySha256: digest(fs.readFileSync(packBin)),
    elapsed_ms: Math.round(performance.now() - t0),
  };
}

// --- multi-sequence release planning (supports same HEAD -> locale/<patch>-2) --------------------

export function planLocaleRelease({
  repo, patch, commit, staged, tags, run, repository = REPOSITORY,
}) {
  if (tags === null) {
    return {
      action: null,
      sequence: null,
      tag: tagName(patch, '<n>'),
      problems: [`the remote's ${TAG_PREFIX}${patch}-* tags could not be listed, so <n> is unknown`],
    };
  }
  const remote = sequences(tags, patch);
  const seqNums = Object.keys(remote).map(Number).sort((a, b) => b - a);
  const problems = [];

  // 1. Check existing remote tags from newest to oldest for incomplete/draft Releases or identical bytes.
  for (const seq of seqNums) {
    const tag = remote[seq];
    const tagCommit = tags[tag];
    const state = readReleaseState(run, repository, tag);
    if (!state) {
      if (seq === seqNums[0] && tagCommit === commit) {
        const problem = remoteTagProblem(run, repository, staged, tag, commit);
        return { action: problem ? null : 'resume-release', sequence: seq, tag, problems: problem ? [problem] : [] };
      }
      problems.push(`${tag} exists on ${REMOTE} (${tagCommit.slice(0, 12)}) without a Release; finish or inspect it before publishing`);
      return { action: null, sequence: seq, tag, problems };
    }
    if (state.isDraft) {
      if (seq === seqNums[0] && tagCommit === commit) {
        const dp = remoteTagProblem(run, repository, staged, tag, commit) ?? draftProblem(state, staged, tag, repository);
        if (!dp) return { action: 'finish-draft', sequence: seq, tag, problems: [] };
        problems.push(dp);
        return { action: null, sequence: seq, tag, problems };
      }
      problems.push(`${tag} is a draft Release on ${tagCommit.slice(0, 12)}; resolve it before publishing`);
      return { action: null, sequence: seq, tag, problems };
    }
    require(!state.isPrerelease && state.publishedAt, `${tag} must be a published Release`);
    const sums = readReleaseSums(run, repository, tag);
    const asset = state.assets.find(item => item.name === staged.asset && item.state === 'uploaded');
    require(asset && HEX64.test(sums[staged.asset] ?? '') && (!asset.digest || asset.digest === `sha256:${sums[staged.asset]}`),
      `${tag} has no verified ${staged.asset} in SHA256SUMS`);
    if (sums[staged.asset] === staged.assets[staged.asset].sha256) {
      require(asset.size === staged.assets[staged.asset].bytes, `${tag} asset size differs from the staged ZIP`);
      return {
        action: 'already-published',
        sequence: seq,
        tag,
        problems: [],
        note: `${tag} already publishes identical ${staged.asset} (${staged.assets[staged.asset].sha256})`,
      };
    }
  }

  // 2. Different bytes (or first Release for this patch): allocate the next sequence number.
  //    Multiple locale/<patch>-<n> tags may point to the same main commit when china-text updates asynchronously.
  const sequence = nextSequence(tags, patch);
  const tag = tagName(patch, sequence);
  const localRef = git(repo, ['rev-parse', '--quiet', '--verify', `refs/tags/${tag}^{commit}`]);
  if (localRef.status === 0) {
    const localCommit = localRef.stdout.trim();
    const message = git(repo, ['for-each-ref', '--format=%(contents)', `refs/tags/${tag}`]).stdout;
    if (localCommit === commit && message.trimEnd() === buildTagMessage(staged, tag).trimEnd()) {
      return { action: 'resume-push', sequence, tag, problems: [] };
    }
    problems.push(`local ${tag} does not match the staged assets or producer commit`);
    return { action: null, sequence, tag, problems };
  }
  return { action: 'new', sequence, tag, problems: [] };
}

export function publishCommands(staged, tag, commit, action, repository = REPOSITORY) {
  const dir = staged.directory;
  const assetArgs = Object.keys(staged.assets).map(name => path.join(dir, 'assets', name));
  const tagCmd = ['git', 'tag', '--annotate', '--no-sign', tag, '-F', path.join(dir, 'tag-message.txt'), commit];
  // Never pass --force: concurrent publishers racing for the same sequence fail atomically.
  const pushCmd = ['git', 'push', REMOTE, `refs/tags/${tag}`];
  const createCmd = [
    'gh', 'release', 'create', tag, ...assetArgs,
    '--repo', repository,
    '--title', `PoBR locale ${staged.target.game_patch} (${tag})`,
    '--notes-file', path.join(dir, 'release-notes.md'),
    '--verify-tag',
  ];
  if (action === 'new') return [tagCmd, pushCmd, createCmd];
  if (action === 'resume-push') return [pushCmd, createCmd];
  if (action === 'resume-release') return [createCmd];
  if (action === 'finish-draft') return [finishDraft(tag, repository)];
  return [];
}

function buildReleaseNotes(staged) {
  const { target, receipt } = staged;
  const zipPin = staged.assets[staged.asset];
  const chinaTags = receipt.inputs.china_text.eligible.map(item => `${item.tag} (${item.game_patch})`);
  const lines = [
    `PoBR language package for ${target.game} ${target.game_patch} (${target.realm}).`,
    '',
    `- \`${staged.asset}\`: ${zipPin.bytes} bytes, SHA-256 \`${zipPin.sha256}\``,
    `- \`receipt.json\`: ${staged.assets['receipt.json'].bytes} bytes, SHA-256 \`${staged.assets['receipt.json'].sha256}\``,
    `- Facts input: \`${receipt.inputs.facts.tag ?? receipt.inputs.facts.asset}\` (\`${receipt.inputs.facts.sha256}\`)`,
    `- China text inputs: ${chinaTags.length ? chinaTags.join(', ') : 'none (degraded mode)'}`,
    `- Producer commit: \`${receipt.producer.commit}\` (dirty: ${receipt.producer.dirty})`,
    '',
    'Generated by `mise run locale:publish`.',
    '',
  ];
  return lines.join('\n');
}

function buildTagMessage(staged, tag) {
  const sums = sha256sums(Object.fromEntries(
    Object.entries(staged.assets).filter(([name]) => name !== 'SHA256SUMS').map(([name, p]) => [name, p.sha256]),
  ));
  return `PoBR locale ${staged.target.game_patch} (${tag})\n\n${sums}`;
}

function remoteTagProblem(run, repository, staged, tag, commit) {
  const ref = `refs/tags/${tag}`;
  const raw = command(run, ['git', 'ls-remote', '--refs', REMOTE, ref], `Read ${tag} from ${REMOTE}`).toString();
  const [oid, name] = raw.trim().split('\t');
  require(HEX40.test(oid) && name === ref, `Cannot verify annotated ${tag} on ${REMOTE}`);
  const tagged = strictJson(command(run, ['gh', 'api', `repos/${repository}/git/tags/${oid}`], `Verify annotated ${tag}`));
  if (tagged.tag !== tag || tagged.object?.type !== 'commit' || tagged.object.sha !== commit
    || tagged.message?.trimEnd() !== buildTagMessage(staged, tag).trimEnd()) {
    return `${tag} does not match the staged assets or producer commit; recover the original inputs before resuming`;
  }
  return null;
}

function requireMainProducer(repo, commit, run) {
  const producer = checkoutStatus(repo);
  require(!producer.dirty && producer.commit === commit, 'producer checkout changed or is dirty');
  const expected = `https://github.com/${REPOSITORY}`;
  for (const flags of [[], ['--push']]) {
    const remote = git(repo, ['remote', 'get-url', ...flags, '--all', REMOTE]);
    require(remote.status === 0 && [expected, `${expected}.git`, `git@github.com:${REPOSITORY}.git`].includes(remote.stdout.trim()),
      `${REMOTE} must resolve to ${REPOSITORY} for fetch and push`);
  }
  const ref = `refs/heads/${BRANCH}`;
  const raw = command(run, ['git', 'ls-remote', '--exit-code', REMOTE, ref], `Verify current ${REMOTE}/${BRANCH}`);
  const [tip, name] = raw.toString().trim().split('\t');
  require(HEX40.test(tip) && name === ref && git(repo, ['merge-base', '--is-ancestor', commit, tip]).status === 0,
    `HEAD must be on current ${REMOTE}/${BRANCH}; fetch it first if its tip is unavailable locally`);
}

export function executePublish(steps, run) {
  for (const args of steps) {
    say(`running: ${shellJoin(args)}`);
    command(run, args, `Publish step failed (${shellJoin(args)})`);
  }
}

function checkoutStatus(repo) {
  const head = git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']);
  require(head.status === 0, `${repo}: no HEAD commit`);
  const status = git(repo, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']);
  require(status.status === 0, `git status failed: ${status.stderr}`);
  const dirtyPaths = status.stdout.split('\0').filter(Boolean).map(line => line.slice(3));
  return { commit: head.stdout.trim(), dirty: dirtyPaths.length > 0, dirty_paths: dirtyPaths };
}

function stagePublishArtifacts(built, outDir, { producer, trusted, targetProjection, factsMeta }) {
  const resolved = outDir;
  const assetsDir = path.join(resolved, 'assets');
  fs.mkdirSync(resolved);
  fs.mkdirSync(assetsDir);

  const receipt = {
    ...built.receipt,
    adoption: trusted ? 'release-candidate' : 'preview-only',
    production_ready: trusted,
    producer: { repository: REPOSITORY, ...producer },
    package: {
      ...built.receipt.package,
      manifest: built.receipt.package.part_manifest,
    },
    inputs: {
      ...built.receipt.inputs,
      facts: {
        ...built.receipt.inputs.facts,
        ...(factsMeta.tag ? { tag: factsMeta.tag } : {}),
      },
      target_projection: {
        mode: targetProjection.mode,
        trusted: targetProjection.trusted,
        ...(targetProjection.compat_seed ? { compat_seed: targetProjection.compat_seed } : {}),
        ...(targetProjection.compiler ? { compiler: targetProjection.compiler } : {}),
      },
    },
  };
  const receiptRaw = encoded(receipt);
  const sumsRaw = Buffer.from(sha256sums({
    [built.asset]: digest(built.zip),
    'receipt.json': digest(receiptRaw),
  }));

  fs.writeFileSync(path.join(assetsDir, built.asset), built.zip, { flag: 'wx' });
  fs.writeFileSync(path.join(assetsDir, 'receipt.json'), receiptRaw, { flag: 'wx' });
  fs.writeFileSync(path.join(assetsDir, 'SHA256SUMS'), sumsRaw, { flag: 'wx' });
  fs.writeFileSync(path.join(resolved, 'manifest.json'), built.manifestRaw, { flag: 'wx' });

  const assets = Object.fromEntries([
    [built.asset, pinOf(built.zip)],
    ['receipt.json', pinOf(receiptRaw)],
    ['SHA256SUMS', pinOf(sumsRaw)],
  ].sort(([a], [b]) => compare(a, b)));

  return { directory: resolved, asset: built.asset, target: built.receipt.target, receipt, receiptRaw, assets };
}

// --- main orchestrator ---------------------------------------------------------------------------

export async function runLocalePublish({
  repo = ROOT,
  patch: requestedPatch = null,
  facts: factsArg = null,
  chinaText: chinaArgs = [],
  targetDir = null,
  pobrRepo = null,
  pobrPack = null,
  pobrRules = null,
  compatSeed = null,
  compatSeedRepo = null,
  baseConfigFile = DEFAULT_BASE_CONFIG,
  out = null,
  resultOut = null,
  yes = false,
  runner = null,
  offline = false,
} = {}) {
  const tStart = performance.now();
  const repoDir = path.resolve(repo);
  const run = runner ?? defaultRunner(repoDir);
  const isDefaultBase = path.resolve(repoDir, baseConfigFile) === path.resolve(repoDir, DEFAULT_BASE_CONFIG);
  const base = loadBaseConfig(baseConfigFile, repoDir);

  // Classify untrusted / preview-only sources BEFORE any write or download.
  const trustBlockers = [];
  if (!isDefaultBase) trustBlockers.push(`non-default --base ${baseConfigFile} is preview-only`);
  const factsIsTag = typeof factsArg === 'string' && FACTS_TAG.test(factsArg);
  const factsIsLocal = typeof factsArg === 'string' && !factsIsTag;
  if (factsIsLocal) trustBlockers.push(`local --facts (${factsArg}) is preview-only; formal --yes requires a published facts/<patch>-<n> Release`);

  const chinaMode = chinaArgs.length === 0 ? ['auto'] : chinaArgs;
  for (const entry of chinaMode) {
    if (entry === 'auto') continue;
    if (entry === 'none') {
      trustBlockers.push('--china-text none overrides public China-text discovery (preview-only)');
    } else if (!CHINA_TAG.test(entry)) {
      trustBlockers.push(`local --china-text (${entry}) is preview-only; formal --yes requires published Releases`);
    }
  }

  if (targetDir || pobrRepo || pobrPack || pobrRules) trustBlockers.push('local target or compiler overrides are preview-only');
  if (compatSeed || compatSeedRepo) trustBlockers.push('local compat_seed overrides are preview-only');
  if (!base.target_compiler.revision) trustBlockers.push('target_compiler.revision is not pinned in config/locale-base.json');
  if (offline) trustBlockers.push('--offline is preview-only');

  require(requestedPatch || factsArg, 'Provide --patch <patch> or --facts <facts/<patch>-<n> | /local/repoe-facts.zip>');
  if (requestedPatch) require(PATCH.test(requestedPatch), `Invalid --patch: ${requestedPatch}`);
  if (factsIsTag) {
    const tagPatch = FACTS_TAG.exec(factsArg)[1];
    require(PATCH.test(tagPatch) && (!requestedPatch || requestedPatch === tagPatch), '--patch differs from the facts tag or the tag has an invalid patch');
  }
  require(!pobrRules || pobrRepo || pobrPack, '--pobr-rules needs --pobr-repo or --pobr-pack');
  require(!pobrPack || pobrRepo || pobrRules, '--pobr-pack needs --pobr-repo or --pobr-rules');
  require(chinaMode.length === 1 || !chinaMode.some(item => item === 'auto' || item === 'none'),
    'Cannot mix auto/none with explicit --china-text sources');
  if (yes) require(!trustBlockers.length, `refusing to publish (no files written):\n${bullets(trustBlockers)}`);
  if (offline) {
    require(factsIsLocal && chinaMode.every(item => item === 'none' || item.includes('=')) && (targetDir || pobrRepo || pobrPack),
      '--offline needs local --facts, a local target or compiler, and --china-text none or tag=path');
  }

  const pre = preflight(repoDir, { fetch: false });
  const problems = [...pre.problems];
  const warnings = [...trustBlockers];
  const ghIssue = offline ? null : ghProblem(run);
  if (ghIssue) problems.push(ghIssue);
  if (yes) {
    require(!problems.length, `refusing to publish (no files written):\n${bullets(problems)}`);
    requireMainProducer(repoDir, pre.commit, run);
  }

  const stageOut = out ? path.resolve(repoDir, out) : null;
  if (stageOut) {
    ensureCacheDirectory(repoDir, path.dirname(stageOut));
    require(!fs.lstatSync(stageOut, { throwIfNoEntry: false }), `Output directory must be fresh: ${stageOut}`);
  }
  const resolvedResultOut = resultOut ? path.resolve(repoDir, resultOut) : null;
  if (resolvedResultOut) {
    ensureCacheDirectory(repoDir, path.dirname(resolvedResultOut));
    require(!fs.lstatSync(resolvedResultOut, { throwIfNoEntry: false }),
      `Result file must be fresh: ${resolvedResultOut}`);
  }
  const cacheRoot = ensureCacheDirectory(repoDir, path.join(repoDir, '.cache', 'locale-publish'));
  const inputCacheDir = ensureCacheDirectory(repoDir, path.join(cacheRoot, 'inputs'));
  const workDir = fs.mkdtempSync(path.join(cacheRoot, 'work-'));

  try {
    // 1. Resolve & verify facts input.
    const tFacts0 = performance.now();
    let releasesCache = null;
    const getRepoeReleases = () => {
      if (releasesCache === null) releasesCache = listPublicReleases(run, REPOE_REPOSITORY);
      return releasesCache;
    };

    let patch = requestedPatch;
    let factsResolved;
    if (factsIsLocal) {
      factsResolved = readLocalFactsZip(factsArg, requestedPatch);
      patch = factsResolved.patch;
    } else if (factsIsTag) {
      const match = FACTS_TAG.exec(factsArg);
      patch = match[1];
      factsResolved = downloadVerifiedReleaseAsset(run, {
        repository: REPOE_REPOSITORY, tag: factsArg, asset: `repoe-facts-${patch}.zip`, workDir, cacheDir: inputCacheDir,
      });
    } else {
      const found = discoverFactsRelease(getRepoeReleases(), patch);
      factsResolved = downloadVerifiedReleaseAsset(run, {
        repository: REPOE_REPOSITORY, tag: found.tag, asset: found.asset, workDir, cacheDir: inputCacheDir,
      });
    }
    ensureBaseObjects(repoDir, base, { offline });
    const factsMs = Math.round(performance.now() - tFacts0);

    // 2. Discover / resolve & verify compatible China-text inputs.
    const tChina0 = performance.now();
    const chinaResolved = [];
    const chinaExcluded = [];
    if (chinaMode.length === 1 && chinaMode[0] === 'auto') {
      const { eligible, excluded } = discoverChinaTextReleases(getRepoeReleases(), patch);
      chinaExcluded.push(...excluded);
      for (const item of eligible) {
        chinaResolved.push(downloadVerifiedReleaseAsset(run, {
          repository: REPOE_REPOSITORY, tag: item.tag, asset: item.asset, workDir, cacheDir: inputCacheDir,
        }));
      }
    } else if (!(chinaMode.length === 1 && chinaMode[0] === 'none')) {
      for (const entry of chinaMode) {
        const match = CHINA_TAG.exec(entry);
        if (match) {
          const [, channel, sourcePatch] = match;
          const asset = channel === 'china-text'
            ? `repoe-china-text-${sourcePatch}.zip`
            : `repoe-input-china_text-${sourcePatch}.zip`;
          if (comparePatches(sourcePatch, patch) > 0) {
            chinaExcluded.push({ tag: entry, asset, tag_patch: sourcePatch, reason: 'future-patch' });
          } else {
            chinaResolved.push(downloadVerifiedReleaseAsset(run, {
              repository: REPOE_REPOSITORY, tag: entry, asset, workDir, cacheDir: inputCacheDir,
            }));
          }
        } else {
          chinaResolved.push(readLocalChinaSpec(entry));
        }
      }
    }
    const chinaMs = Math.round(performance.now() - tChina0);

    const seenChina = new Set();
    const uniqueChina = chinaResolved.filter(item => {
      if (seenChina.has(item.sha256)) return false;
      seenChina.add(item.sha256);
      return true;
    });

    // 3. Prepare no-locale target projection (auto via pobr-pack or preview --target-dir).
    const targetProjection = prepareTargetProjection({
      patch,
      factsFile: factsResolved.file,
      baseConfig: base,
      targetDir,
      pobrRepo,
      pobrPack,
      pobrRules,
      compatSeedFile: compatSeed,
      compatSeedRepo,
      workDir,
      cacheDir: inputCacheDir,
      run,
      offline,
    });

    // 4. Assemble request from evergreen config + live curation and build via buildFactsLocale.
    const tBuild0 = performance.now();
    const curationPath = path.join(repoDir, base.curation.path);
    require(fs.realpathSync(curationPath) === curationPath, `Curation path contains a symlink: ${base.curation.path}`);
    const curationRaw = readRegular(repoDir, base.curation.path);
    const request = {
      schema: REQUEST_SCHEMA,
      game_patch: patch,
      facts: { file: factsResolved.file, bytes: factsResolved.bytes, sha256: factsResolved.sha256 },
      target: { dir: targetProjection.dir, manifest: targetProjection.manifest },
      china_text: uniqueChina.map(item => ({ file: item.file, bytes: item.bytes, sha256: item.sha256, tag: item.tag })),
      curation: { file: curationPath, ...pinOf(curationRaw) },
      stat_lines_base: stripTag(base.stat_lines_base),
      meta_base: stripTag(base.meta_base),
      static_members: Object.fromEntries(STATIC_MEMBERS.map(name => [name, stripTag(base.static_members[name])])),
      ...(base.catalog ? {
        catalog: {
          archive: stripTag(base.catalog.archive),
          ...(base.catalog.supplement ? { supplement: stripTag(base.catalog.supplement) } : {}),
        },
      } : {}),
    };
    const buildDir = path.join(workDir, 'built');
    const built = await buildFactsLocale(request, buildDir, { repo: repoDir });
    const buildMs = Math.round(performance.now() - tBuild0);

    // 5. Stage deterministic Release assets.
    const stageParent = stageOut ? null : ensureCacheDirectory(repoDir, path.join(repoDir, '.cache/release/locale-publish'));
    const destination = stageOut ?? path.join(fs.mkdtempSync(path.join(stageParent, `${patch}-`)), 'stage');
    const producer = checkoutStatus(repoDir);
    const trusted = !trustBlockers.length && !producer.dirty && producer.commit === pre.commit && !problems.length;
    if (yes) require(trusted, 'refusing to publish: producer checkout changed during the build');
    const staged = stagePublishArtifacts(built, destination, {
      producer, trusted, targetProjection, factsMeta: factsResolved,
    });

    const tags = offline ? null : listRemoteTags(repoDir);
    const decision = offline || ghIssue
      ? { action: 'preview', tag: tagName(patch, '<n>'), problems: [] }
      : planLocaleRelease({ repo: repoDir, patch, commit: producer.commit, staged, tags, run });
    problems.push(...decision.problems);

    const tag = decision.tag;
    fs.writeFileSync(path.join(staged.directory, 'release-notes.md'), buildReleaseNotes(staged));
    fs.writeFileSync(path.join(staged.directory, 'tag-message.txt'), buildTagMessage(staged, tag));

    const steps = trusted && !problems.length ? publishCommands(staged, tag, producer.commit, decision.action) : [];
    const metrics = {
      patch,
      compiler_binary_sha256: targetProjection.binarySha256 ?? null,
      timings_ms: {
        facts: factsMs,
        china_text: chinaMs,
        target_projection: targetProjection.elapsed_ms,
        locale_build: buildMs,
        total: Math.round(performance.now() - tStart),
      },
    };
    const planDoc = {
      schema: PUBLISH_PLAN_SCHEMA,
      mode: yes ? 'publish' : 'dry-run',
      publishable: trusted && problems.length === 0,
      trusted,
      action: decision.action,
      tag,
      commit: producer.commit,
      package: staged.assets[staged.asset],
      assets: staged.assets,
      inputs: {
        facts: { tag: factsResolved.tag ?? null, asset: factsResolved.asset, bytes: factsResolved.bytes, sha256: factsResolved.sha256, trusted: factsResolved.trusted },
        china_text: uniqueChina.map(c => ({ tag: c.tag, bytes: c.bytes, sha256: c.sha256, trusted: c.trusted })),
        china_excluded: chinaExcluded,
        target_projection: { mode: targetProjection.mode, trusted: targetProjection.trusted, manifest: targetProjection.manifest },
      },
      commands: steps.map(shellJoin),
      problems,
      warnings,
      ...(decision.note ? { note: decision.note } : {}),
    };
    fs.writeFileSync(path.join(staged.directory, 'publish-plan.json'), encoded(planDoc));
    fs.writeFileSync(path.join(staged.directory, 'run-metrics.json'), encoded(metrics));

    if (yes) {
      if (!planDoc.publishable || warnings.length > 0) {
        throw new Error(`refusing to publish:\n${bullets([...problems, ...warnings])}`);
      }
      if (decision.action !== 'already-published') {
        requireMainProducer(repoDir, producer.commit, run);
        executePublish(steps, run);
      }
      if (resolvedResultOut) {
        require(typeof factsResolved.tag === 'string' && FACTS_TAG.test(factsResolved.tag),
          'Formal publish result requires a verified facts/<patch>-<n> tag');
        const handoff = {
          schema: PUBLISH_RESULT_SCHEMA,
          published: true,
          repository: REPOSITORY,
          tag,
          patch,
          commit: producer.commit,
          action: decision.action,
          asset: staged.asset,
          package: staged.assets[staged.asset],
          facts: {
            repository: REPOE_REPOSITORY,
            tag: factsResolved.tag,
            asset: factsResolved.asset,
            bytes: factsResolved.bytes,
            sha256: factsResolved.sha256,
          },
        };
        fs.writeFileSync(resolvedResultOut, encoded(handoff), { flag: 'wx' });
      }
    }

    return { staged, plan: planDoc, metrics, steps };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// --- CLI -----------------------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2), { repo = ROOT, runner = null } = {}) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      patch: { type: 'string' },
      facts: { type: 'string' },
      'china-text': { type: 'string', multiple: true },
      'target-dir': { type: 'string' },
      'pobr-repo': { type: 'string' },
      'pobr-pack': { type: 'string' },
      'pobr-rules': { type: 'string' },
      'compat-seed': { type: 'string' },
      'compat-seed-repo': { type: 'string' },
      base: { type: 'string' },
      out: { type: 'string' },
      'result-out': { type: 'string' },
      'dry-run': { type: 'boolean' },
      offline: { type: 'boolean' },
      check: { type: 'boolean' },
      yes: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help) {
    console.log([
      'usage: locale:publish [--patch <patch>] [--facts <facts/<patch>-<n> | /local.zip>]',
      '                      [--china-text auto|none|<tag>|<tag>=/local.zip]...',
      '                      [--pobr-repo <dir> | --pobr-pack <bin> --pobr-rules <dir> | --target-dir <dir>]',
      '                      [--compat-seed <zip> | --compat-seed-repo <dir>]',
      '                      [--base config/locale-base.json] [--out .cache/FRESH] [--dry-run | --yes] [--offline] [--json]',
      '       locale:publish --check',
    ].join('\n'));
    return 0;
  }

  if (values.check) {
    require(argv.length === 1, '--check takes no other options');
    const config = loadBaseConfig(DEFAULT_BASE_CONFIG, repo);
    ensureBaseObjects(repo, config, { offline: true });
    validateSupplements(strictJson(readRegular(repo, config.curation.path)));
    console.log('Locale base pins and display curation verified.');
    return 0;
  }

  require(!(values.yes && values['dry-run']), '--dry-run and --yes are mutually exclusive');
  const result = await runLocalePublish({
    repo,
    patch: values.patch ?? null,
    facts: values.facts ?? null,
    chinaText: values['china-text'] ?? [],
    targetDir: values['target-dir'] ?? null,
    pobrRepo: values['pobr-repo'] ?? null,
    pobrPack: values['pobr-pack'] ?? null,
    pobrRules: values['pobr-rules'] ?? null,
    compatSeed: values['compat-seed'] ?? null,
    compatSeedRepo: values['compat-seed-repo'] ?? null,
    baseConfigFile: values.base ?? DEFAULT_BASE_CONFIG,
    out: values.out ?? null,
    resultOut: values['result-out'] ?? null,
    yes: Boolean(values.yes),
    offline: Boolean(values.offline),
    runner,
  });

  if (values.json) {
    console.log(JSON.stringify({ plan: result.plan, metrics: result.metrics, staged: result.staged.directory }, null, 2));
  } else {
    const { plan, metrics, staged } = result;
    console.log(`staged: ${staged.directory}`);
    console.log(`${staged.asset}: ${plan.package.bytes} bytes sha256 ${plan.package.sha256}`);
    console.log(`action: ${plan.action} (${plan.tag}) | publishable: ${plan.publishable}`);
    console.log(`timings_ms: ${JSON.stringify(metrics.timings_ms)}`);
    if (plan.note) console.log(`note: ${plan.note}`);
    if (plan.warnings.length) console.log(`warnings:\n${bullets(plan.warnings)}`);
    if (plan.problems.length) console.log(`problems:\n${bullets(plan.problems)}`);
    if (plan.commands.length && !values.yes) console.log(`plan:\n${plan.commands.map(c => `  ${c}`).join('\n')}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    say(error.message);
    process.exitCode = 1;
  });
}
