import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, REPOSITORY, sha256sums } from '../../src/release/build.mjs';
import { pinOf } from '../../src/pobr/pinned.mjs';
import {
  DEFAULT_BASE_CONFIG, discoverChinaTextReleases, discoverFactsRelease, downloadVerifiedReleaseAsset,
  executePublish, listPublicReleases, loadBaseConfig, parseSha256Sums, planLocaleRelease,
  prepareTargetProjection, publishCommands, runLocalePublish,
} from '../../src/release/locale-publish.mjs';
import { bytes, commitAll, fixture, gitIn, write } from './fixture.mjs';

const result = (status, stdout = '', stderr = '') => ({ status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });
const unexpected = args => assert.fail(`Unexpected command: ${args}`);
const publishedAt = '2026-11-15T10:12:09Z';
const patch = '0.5.5.10';
const asset = `pobr-locale-${patch}.zip`;
const refs = [1, 2].map(n => `locale/${patch}-${n}`);

function checkout(t) {
  const context = fixture('facts-locale-publish');
  t.after(() => fs.rmSync(context.root, { recursive: true, force: true }));
  return context;
}

test('current base pins validate and malformed, missing or unsafe pins fail', t => {
  const { repo } = checkout(t);
  const config = loadBaseConfig();
  assert.equal(Object.keys(config.static_members).length, 10);
  const reject = (edit, expected) => {
    const changed = structuredClone(config);
    edit(changed);
    write(repo, DEFAULT_BASE_CONFIG, bytes(changed));
    assert.throws(() => loadBaseConfig(DEFAULT_BASE_CONFIG, repo), expected);
  };
  reject(conf => { conf.stat_lines_base.sha256 = 'f'.repeat(63); }, /stat_lines_base/u);
  reject(conf => { delete conf.static_members['i18n/zh-CN/rare_words.json']; }, /ten base members/u);
  reject(conf => { conf.compat_seed.path = '../seed.zip'; }, /Unsafe path/u);
  reject(conf => { conf.target_compiler.repository = 'other/pobr'; }, /target_compiler/u);
  assert.throws(() => parseSha256Sums(`${'a'.repeat(64)}  package.zip\n`.repeat(2)), /repeats asset/u);
});

test('Release discovery checks published state, orders target and older China text and propagates errors', () => {
  const row = (tag_name, assetName, more = {}) => ({ tag_name, draft: false, prerelease: false,
    published_at: publishedAt, assets: [assetName, 'SHA256SUMS'], ...more });
  const facts = `repoe-facts-${patch}.zip`;
  const china = `repoe-china-text-${patch}.zip`;
  const rows = [
    row(`facts/${patch}-11`, facts, { draft: true }), row(`facts/${patch}-10`, facts), row(`facts/${patch}-9`, facts),
    row(`facts/${patch}-12`, facts, { prerelease: true }), row(`facts/${patch}-13`, facts, { published_at: null }),
    row('facts/0.5.5.8-99', 'repoe-facts-0.5.5.8.zip'),
    row('china-text/0.5.5.11-1', 'repoe-china-text-0.5.5.11.zip'),
    row('inputs/0.5.5.8-8', 'repoe-input-china_text-0.5.5.8.zip'),
    row(`inputs/${patch}-14`, `repoe-input-china_text-${patch}.zip`),
    row(`china-text/${patch}-2`, china), row(`china-text/${patch}-3`, china),
    row(`china-text/${patch}-4`, china, { draft: true }),
    row('inputs/0.5.5.9-1', 'repoe-input-intl_text-0.5.5.9.zip'),
  ];
  const releases = listPublicReleases(args => {
    assert.deepEqual(args.slice(0, 4), ['gh', 'api', '--paginate', 'repos/ackness/repoe/releases']);
    return result(0, rows.map(item => JSON.stringify(item)).join('\n'));
  });
  assert.equal(discoverFactsRelease(releases, patch).tag, `facts/${patch}-10`);
  assert.throws(() => discoverFactsRelease(releases, '0.5.5.9'), /No published/u);
  assert.throws(() => discoverFactsRelease([...releases, { tag_name: `facts/${patch}-14`, assets: [] }], patch),
    /facts\/0\.5\.5\.10-14: expected/u);
  assert.throws(() => discoverChinaTextReleases([...releases, { tag_name: `china-text/${patch}-5`, assets: [] }], patch),
    /china-text\/0\.5\.5\.10-5: expected/u);
  const { eligible, excluded } = discoverChinaTextReleases(releases, patch);
  assert.deepEqual(eligible.map(item => item.tag), [`china-text/${patch}-3`, `china-text/${patch}-2`,
    `inputs/${patch}-14`, 'inputs/0.5.5.8-8']);
  assert.deepEqual(excluded.map(item => [item.tag, item.reason]), [['china-text/0.5.5.11-1', 'future-patch']]);
  assert.throws(() => listPublicReleases(() => result(1, '', 'rate limited')), /rate limited/u);
});

function release(tagName, assets, fields = {}) {
  return { tagName, isDraft: false, isPrerelease: false, publishedAt,
    assets: Object.entries(assets).map(([name, pin]) => ({ name, state: 'uploaded', size: pin.bytes,
      digest: `sha256:${pin.sha256}` })), ...fields };
}

test('Release acquisition binds the asset and cached bytes to the published checksum', t => {
  const { root } = checkout(t);
  const tag = `facts/${patch}-1`, name = `repoe-facts-${patch}.zip`;
  const raw = Buffer.from('fake ZIP bytes'), pin = pinOf(raw);
  const input = { repository: 'ackness/repoe', tag, asset: name, workDir: root, cacheDir: path.join(root, 'cache') };
  fs.mkdirSync(input.cacheDir);
  let downloads = 0;
  let checksum = pin.sha256;
  let meta = release(tag, { [name]: pin });
  const run = args => {
    assert.equal(args[3], tag);
    assert.equal(args.at(args.indexOf('--repo') + 1), input.repository);
    if (args[2] === 'view') return result(0, JSON.stringify(meta));
    if (args.at(-1) === '-') return result(0, sha256sums({ [name]: checksum }));
    assert.equal(args.at(-1), name);
    const dir = args.at(args.indexOf('--dir') + 1);
    assert.deepEqual(fs.readdirSync(dir), []);
    write(dir, name, raw);
    downloads++;
    return result(0);
  };
  const first = downloadVerifiedReleaseAsset(run, input);
  const second = downloadVerifiedReleaseAsset(run, input);
  assert.equal(downloads, 1);
  assert.deepEqual(first, second);
  assert.deepEqual(fs.readFileSync(first.file), raw);
  checksum = 'a'.repeat(64);
  assert.throws(() => downloadVerifiedReleaseAsset(run, input), /digest differs/u);
  checksum = pin.sha256;
  fs.writeFileSync(first.file, Buffer.alloc(raw.length));
  assert.throws(() => downloadVerifiedReleaseAsset(run, input), /differs from its pin/u);
  meta = { ...meta, isDraft: true };
  assert.throws(() => downloadVerifiedReleaseAsset(run, input), /non-draft/u);
});

test('local projection invokes pobr-pack with verified compat seed and without locale', t => {
  const { root } = checkout(t);
  const config = loadBaseConfig();
  const seed = Buffer.from('seed');
  Object.assign(config.compat_seed, pinOf(seed));
  const dir = path.join(root, 'projection');
  const rules = path.join(root, 'rules');
  const bin = path.join(root, 'pobr-pack');
  const seedFile = path.join(root, 'compat.zip');
  const factsFile = path.join(root, 'facts.zip');
  fs.mkdirSync(rules);
  write(root, 'pobr-pack', 'fake compiler');
  write(root, 'compat.zip', seed);
  const manifest = bytes({ languages: [] });
  const prepared = prepareTargetProjection({ patch, factsFile, baseConfig: config, pobrPack: bin, pobrRules: rules,
    compatSeedFile: seedFile, workDir: dir, offline: true, run: args => {
      assert.deepEqual(args.slice(0, -1), [bin, 'build', '--facts', factsFile, '--compat-seed', seedFile,
        '--rules', rules, '--out']);
      assert.deepEqual(fs.readdirSync(args.at(-1)), []);
      write(args.at(-1), `${patch}/manifest.json`, manifest);
      return result(0);
    } });
  assert.equal(prepared.trusted, false);
  assert.deepEqual(prepared.manifest, pinOf(manifest));
});

test('formal publish rejects preview-only inputs, unauthenticated gh, dirty and off-main before staging', async t => {
  const { repo } = checkout(t);
  const config = loadBaseConfig();
  config.target_compiler.revision = null;
  write(repo, DEFAULT_BASE_CONFIG, bytes(config));
  const args = { repo, patch, yes: true, runner: unexpected };
  await assert.rejects(runLocalePublish(args), /target_compiler.revision is not pinned/u);
  config.target_compiler.revision = 'f'.repeat(40);
  write(repo, DEFAULT_BASE_CONFIG, bytes(config));
  write(repo, 'config/other.json', bytes(config));
  for (const [options, match] of [
    [{ facts: 'local.zip' }, /local --facts/u], [{ chinaText: ['none'] }, /--china-text none/u],
    [{ chinaText: ['inputs/0.5.5.5-1=local.zip'] }, /local --china-text/u],
    [{ targetDir: 'external' }, /local target or compiler/u], [{ pobrRepo: 'checkout' }, /local target or compiler/u],
    [{ compatSeed: 'seed.zip' }, /local compat_seed/u], [{ baseConfigFile: 'config/other.json' }, /non-default --base/u],
    [{ offline: true }, /--offline/u],
  ]) await assert.rejects(runLocalePublish({ ...args, ...options }), match);
  const authOnly = runnerResult => command => {
    assert.deepEqual(command, ['gh', 'auth', 'status']);
    return runnerResult;
  };
  await assert.rejects(runLocalePublish({ ...args, runner: authOnly(result(0)) }), /working tree is not clean/u);
  commitAll(repo, 'Pin compiler fixture');
  await assert.rejects(runLocalePublish({ ...args, runner: authOnly(result(0)) }), /not on origin\/main/u);
  gitIn(repo, 'push', '-q', 'origin', 'main');
  await assert.rejects(runLocalePublish({ ...args, runner: authOnly(result(1, '', 'logged out')) }), /not authenticated/u);
  await assert.rejects(runLocalePublish({ ...args, runner: authOnly(result(0)) }), /origin must resolve/u);
  assert.equal(fs.existsSync(path.join(repo, '.cache')), false);
});

function stageFixture() {
  return { directory: '/test/stage', asset, target: { game_patch: patch },
    assets: { [asset]: pinOf(Buffer.from('locale')), 'receipt.json': pinOf(Buffer.from('receipt')) } };
}

test('same-HEAD late China text gets a new sequence; existing bytes are idempotent', t => {
  const { repo, commit } = checkout(t);
  const staged = stageFixture();
  const old = pinOf(Buffer.from('old locale'));
  const plan = pins => planLocaleRelease({ repo, patch, commit, staged, tags: { [refs[0]]: commit }, run: args => {
    assert.equal(args[3], refs[0]);
    if (args[2] === 'view') return result(0, JSON.stringify(release(refs[0], pins)));
    return result(0, sha256sums({ [asset]: pins[asset].sha256 }));
  } });
  assert.deepEqual(plan({ [asset]: old }), { action: 'new', sequence: 2, tag: refs[1], problems: [] });
  assert.equal(plan(staged.assets).action, 'already-published');
  assert.throws(() => planLocaleRelease({ repo, patch, commit, staged, tags: { [refs[0]]: commit },
    run: () => result(1, '', 'server not found') }), /Cannot query/u);
});

test('interrupted publish resumes only when the annotated tag pins the same assets', t => {
  const { repo, commit } = checkout(t);
  const staged = stageFixture();
  const [tag] = refs;
  const oid = 'a'.repeat(40);
  const tagMessage = `PoBR locale ${patch} (${tag})\n\n${sha256sums(Object.fromEntries(
    Object.entries(staged.assets).map(([name, pin]) => [name, pin.sha256]),
  ))}`;
  const plan = (state, message = tagMessage) => planLocaleRelease({ repo, patch, commit, staged, tags: { [tag]: commit }, run: args => {
    if (args[0] === 'git') return result(0, `${oid}\trefs/tags/${tag}\n`);
    if (args[1] === 'api') {
      assert.equal(args[2], `repos/${REPOSITORY}/git/tags/${oid}`);
      return result(0, JSON.stringify({ tag, message, object: { type: 'commit', sha: commit } }));
    }
    if (args[2] === 'view') return state;
    return unexpected(args);
  } });
  const missing = result(1, '', 'release not found');
  assert.equal(plan(missing).action, 'resume-release');
  assert.match(plan(missing, 'old assets').problems[0], /does not match the staged assets/u);
  const draft = assets => result(0, JSON.stringify(release(tag, assets, { isDraft: true })));
  assert.equal(plan(draft(staged.assets)).action, 'finish-draft');
  assert.match(plan(draft({})).problems[0], /assets are incomplete/u);
  gitIn(repo, 'tag', '-a', tag, '-m', tagMessage);
  assert.equal(planLocaleRelease({ repo, patch, commit, staged, tags: {}, run: unexpected }).action, 'resume-push');
});

test('a rejected tag push stops before GitHub Release creation', () => {
  const staged = stageFixture();
  const steps = publishCommands(staged, refs[0], 'b'.repeat(40), 'new');
  const calls = [];
  assert.throws(() => executePublish(steps, args => {
    calls.push(args);
    if (args[1] === 'tag') return result(0);
    assert.deepEqual(args, ['git', 'push', 'origin', `refs/tags/${refs[0]}`]);
    return result(1, '', 'tag already exists');
  }), /tag already exists/u);
  assert.equal(calls.length, 2);
});

test('offline mode refuses remote input discovery before any network call', async () => {
  for (const options of [{ patch }, { facts: 'local.zip' }, { facts: 'local.zip', chinaText: [`inputs/${patch}-1`] }]) {
    await assert.rejects(runLocalePublish({ repo: ROOT, offline: true, targetDir: 'target', runner: unexpected, ...options }),
      /--offline needs local --facts/u);
  }
});

test('resultOut requires a fresh path under .cache before staging', async t => {
  const { repo } = checkout(t);
  const config = loadBaseConfig();
  write(repo, DEFAULT_BASE_CONFIG, bytes(config));
  await assert.rejects(runLocalePublish({
    repo, patch, offline: true, facts: 'local.zip', chinaText: ['none'], targetDir: 'target',
    resultOut: 'outside.json', runner: unexpected,
  }), /must be under \.cache/u);
  write(repo, '.cache/existing.json', '{}');
  await assert.rejects(runLocalePublish({
    repo, patch, offline: true, facts: 'local.zip', chinaText: ['none'], targetDir: 'target',
    resultOut: '.cache/existing.json', runner: unexpected,
  }), /Result file must be fresh/u);
});
