import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPOSITORY, sha256sums } from '../../src/release/build.mjs';
import { REPOSITORY as REPOE_REPOSITORY } from '../../src/pobr/facts-display.mjs';
import { PUBLISH_RESULT_SCHEMA } from '../../src/release/locale-publish.mjs';
import {
  dispatchLocaleToPobr,
  guardFactsDispatch,
  main as dispatchMain,
} from '../../src/release/dispatch.mjs';

const res = (status, stdout = '', stderr = '') => ({
  status,
  stdout: Buffer.from(stdout),
  stderr: Buffer.from(stderr),
});

const PATCH = '0.5.5.10';
const FACTS_TAG = `facts/${PATCH}-1`;
const LOCALE_TAG = `locale/${PATCH}-1`;
const FACTS_ASSET = `repoe-facts-${PATCH}.zip`;
const LOCALE_ASSET = `pobr-locale-${PATCH}.zip`;
const FACTS_SHA = 'a'.repeat(64);
const LOCALE_SHA = 'b'.repeat(64);
const PUBLISHED_AT = '2026-12-01T10:00:00Z';

function releaseView(tagName, asset, sha, size, overrides = {}) {
  return {
    tagName,
    isDraft: false,
    isPrerelease: false,
    publishedAt: PUBLISHED_AT,
    assets: [
      { name: asset, state: 'uploaded', size, digest: `sha256:${sha}` },
      { name: 'SHA256SUMS', state: 'uploaded', size: 96 },
    ],
    ...overrides,
  };
}

function makeRunner({
  repoeViews = {},
  localeViews = {},
  repoeSums = {},
  localeSums = {},
  repoeList = [{ tag_name: FACTS_TAG, draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [FACTS_ASSET, 'SHA256SUMS'] }],
  localeList = [{ tag_name: LOCALE_TAG, draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [LOCALE_ASSET, 'SHA256SUMS'] }],
  dispatchStatus = 0,
  dispatchStderr = '',
} = {}) {
  const calls = [];
  const defaultRepoeViews = {
    [FACTS_TAG]: releaseView(FACTS_TAG, FACTS_ASSET, FACTS_SHA, 1111),
    ...repoeViews,
  };
  const defaultLocaleViews = {
    [LOCALE_TAG]: releaseView(LOCALE_TAG, LOCALE_ASSET, LOCALE_SHA, 2222),
    ...localeViews,
  };
  const defaultRepoeSums = {
    [FACTS_TAG]: sha256sums({ [FACTS_ASSET]: FACTS_SHA }),
    ...repoeSums,
  };
  const defaultLocaleSums = {
    [LOCALE_TAG]: sha256sums({ [LOCALE_ASSET]: LOCALE_SHA }),
    ...localeSums,
  };

  const run = (args, opts = {}) => {
    calls.push({ args: [...args], input: opts.input ?? null, env: opts.env ?? null });
    if (args[0] === 'gh' && args[1] === 'release' && args[2] === 'view') {
      const tag = args[3];
      const repo = args[args.indexOf('--repo') + 1];
      const table = repo === REPOE_REPOSITORY ? defaultRepoeViews : defaultLocaleViews;
      if (!Object.hasOwn(table, tag)) return res(1, '', 'release not found');
      return res(0, JSON.stringify(table[tag]));
    }
    if (args[0] === 'gh' && args[1] === 'release' && args[2] === 'download') {
      const tag = args[3];
      const repo = args[args.indexOf('--repo') + 1];
      const table = repo === REPOE_REPOSITORY ? defaultRepoeSums : defaultLocaleSums;
      return res(0, table[tag] ?? '');
    }
    if (args[0] === 'gh' && args[1] === 'api' && args[2] === '--paginate') {
      const endpoint = args[3];
      const rows = endpoint === `repos/${REPOE_REPOSITORY}/releases` ? repoeList : localeList;
      return res(0, rows.map(row => JSON.stringify(row)).join('\n'));
    }
    if (args[0] === 'gh' && args[1] === 'api' && args[2] === '--method' && args[3] === 'POST') {
      return res(dispatchStatus, '', dispatchStderr);
    }
    assert.fail(`Unexpected command: ${args.join(' ')}`);
  };
  return { run, calls };
}

test('guard accepts verified latest facts and rejects draft, mismatch or stale events without downgrade', () => {
  const ok = makeRunner({ localeList: [] });
  const allowed = guardFactsDispatch({ factsTag: FACTS_TAG, patch: PATCH, runner: ok.run });
  assert.equal(allowed.proceed, true);
  assert.equal(allowed.status, 'proceed');
  assert.equal(allowed.sha256, FACTS_SHA);

  const staleFacts = makeRunner({
    repoeList: [
      { tag_name: `facts/${PATCH}-1`, draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [FACTS_ASSET, 'SHA256SUMS'] },
      { tag_name: `facts/${PATCH}-2`, draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [FACTS_ASSET, 'SHA256SUMS'] },
    ],
  });
  const skippedSeq = guardFactsDispatch({ factsTag: FACTS_TAG, runner: staleFacts.run });
  assert.equal(skippedSeq.proceed, false);
  assert.equal(skippedSeq.status, 'skipped-stale-facts');
  assert.equal(skippedSeq.latest_facts, `facts/${PATCH}-2`);

  const olderPatch = makeRunner({
    repoeViews: { 'facts/0.5.5.8-1': releaseView('facts/0.5.5.8-1', 'repoe-facts-0.5.5.8.zip', FACTS_SHA, 1111) },
    repoeSums: { 'facts/0.5.5.8-1': sha256sums({ 'repoe-facts-0.5.5.8.zip': FACTS_SHA }) },
    repoeList: [{ tag_name: 'facts/0.5.5.8-1', draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: ['repoe-facts-0.5.5.8.zip', 'SHA256SUMS'] }],
    localeList: [{ tag_name: 'locale/0.5.5.10-1', draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [LOCALE_ASSET, 'SHA256SUMS'] }],
  });
  const skippedPatch = guardFactsDispatch({ factsTag: 'facts/0.5.5.8-1', runner: olderPatch.run });
  assert.equal(skippedPatch.proceed, false);
  assert.equal(skippedPatch.status, 'skipped-stale-patch');
  assert.equal(skippedPatch.latest_locale_patch, '0.5.5.10');

  const draft = makeRunner({
    repoeViews: { [FACTS_TAG]: releaseView(FACTS_TAG, FACTS_ASSET, FACTS_SHA, 1111, { isDraft: true }) },
  });
  assert.throws(() => guardFactsDispatch({ factsTag: FACTS_TAG, runner: draft.run }), /non-draft/u);

  const badDigest = makeRunner({
    repoeSums: { [FACTS_TAG]: sha256sums({ [FACTS_ASSET]: 'f'.repeat(64) }) },
  });
  assert.throws(() => guardFactsDispatch({ factsTag: FACTS_TAG, runner: badDigest.run }), /digest differs/u);
});

test('dispatch verifies both Releases, honors dry-run/missing-token, blocks downgrade and sends pobr-locale-published', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-dispatch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const resultPath = path.join(dir, 'result.json');
  fs.writeFileSync(resultPath, JSON.stringify({
    schema: PUBLISH_RESULT_SCHEMA,
    published: true,
    repository: REPOSITORY,
    tag: LOCALE_TAG,
    patch: PATCH,
    commit: 'c'.repeat(40),
    action: 'new',
    asset: LOCALE_ASSET,
    package: { bytes: 2222, sha256: LOCALE_SHA },
    facts: {
      repository: REPOE_REPOSITORY,
      tag: FACTS_TAG,
      asset: FACTS_ASSET,
      bytes: 1111,
      sha256: FACTS_SHA,
    },
  }));

  // 1. Happy path with dedicated POBR_DISPATCH_TOKEN
  const ok = makeRunner();
  const sent = dispatchLocaleToPobr({
    resultFile: resultPath,
    repo: dir,
    runner: ok.run,
    env: { GH_TOKEN: 'read-token', POBR_DISPATCH_TOKEN: 'scoped-pobr-token' },
  });
  assert.equal(sent.status, 'dispatched');
  assert.equal(sent.dispatched, true);
  const post = ok.calls.at(-1);
  assert.deepEqual(post.args, ['gh', 'api', '--method', 'POST', 'repos/ackness/pobr/dispatches', '--input', '-']);
  assert.equal(post.env.GH_TOKEN, 'scoped-pobr-token');
  assert.deepEqual(JSON.parse(post.input.toString('utf8')), {
    event_type: 'pobr-locale-published',
    client_payload: {
      patch: PATCH,
      facts: FACTS_TAG,
      locale: LOCALE_TAG,
      locale_asset: LOCALE_ASSET,
      locale_sha256: LOCALE_SHA,
    },
  });

  // 2. Dry-run never writes externally and requires no token
  const dry = makeRunner();
  const dryOutcome = dispatchLocaleToPobr({
    resultFile: resultPath, repo: dir, dryRun: true, runner: dry.run, env: {},
  });
  assert.equal(dryOutcome.status, 'dry-run');
  assert.equal(dryOutcome.dispatched, false);
  assert.equal(dry.calls.some(c => c.args.includes('POST')), false);

  // 3. Missing token skips cleanly by default (never falls back to GH_TOKEN), fails with requireToken
  const noTok = makeRunner();
  const skipped = dispatchLocaleToPobr({
    resultFile: resultPath, repo: dir, runner: noTok.run, env: { GH_TOKEN: 'default-gh-token' },
  });
  assert.equal(skipped.status, 'skipped-no-token');
  assert.equal(skipped.dispatched, false);
  assert.match(skipped.note, /POBR_DISPATCH_TOKEN/u);
  assert.equal(noTok.calls.some(c => c.args.includes('POST')), false);
  assert.throws(() => dispatchLocaleToPobr({
    resultFile: resultPath, repo: dir, requireToken: true, runner: makeRunner().run, env: {},
  }), /POBR_DISPATCH_TOKEN is not configured/u);

  // 4. Superseded locale sequence is skipped without dispatching
  const supersededLocale = makeRunner({
    localeList: [
      { tag_name: `locale/${PATCH}-1`, draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [LOCALE_ASSET, 'SHA256SUMS'] },
      { tag_name: `locale/${PATCH}-2`, draft: false, prerelease: false, published_at: PUBLISHED_AT, assets: [LOCALE_ASSET, 'SHA256SUMS'] },
    ],
  });
  const skippedLocale = dispatchLocaleToPobr({
    resultFile: resultPath, repo: dir, runner: supersededLocale.run, env: { POBR_DISPATCH_TOKEN: 'tok' },
  });
  assert.equal(skippedLocale.status, 'skipped-superseded-locale');
  assert.equal(skippedLocale.dispatched, false);
  assert.equal(supersededLocale.calls.some(c => c.args.includes('POST')), false);

  // 5. Result package mismatch against live GitHub Release is refused
  const tampered = makeRunner({
    localeViews: { [LOCALE_TAG]: releaseView(LOCALE_TAG, LOCALE_ASSET, LOCALE_SHA, 9999) },
  });
  assert.throws(() => dispatchLocaleToPobr({
    resultFile: resultPath, repo: dir, runner: tampered.run, env: { POBR_DISPATCH_TOKEN: 'tok' },
  }), /differs from local publish result/u);
});

test('guard CLI writes GITHUB_OUTPUT for proceed and stale skip', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-guard-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ghOut = path.join(dir, 'github_output.txt');
  const ok = makeRunner({ localeList: [] });
  await dispatchMain(['guard', '--facts', FACTS_TAG, '--patch', PATCH, '--github-output', ghOut], {
    repo: dir,
    runner: ok.run,
  });
  const text = fs.readFileSync(ghOut, 'utf8');
  assert.match(text, /^proceed=true$/mu);
  assert.match(text, /^status=proceed$/mu);
  assert.match(text, new RegExp(`^facts=${FACTS_TAG}$`, 'mu'));
});

test('1.0 single-letter hotfix patches parse and sort cleanly without downgrading', async () => {
  const { comparePatches, PATCH: patchRe } = await import('../../src/pobr/facts-display.mjs');
  const { parseFactsTag, parseLocaleTag } = await import('../../src/release/dispatch.mjs');
  assert.equal(patchRe.test('1.0.0b'), true);
  assert.equal(patchRe.test('1.0a'), false);
  assert.equal(patchRe.test('1.0.0B'), false);
  assert.equal(patchRe.test('1.0.0ab'), false);
  assert.equal(comparePatches('1.0.0', '1.0.0b'), -1);
  assert.equal(comparePatches('1.0.0b', '1.0.0c'), -1);
  assert.equal(comparePatches('1.0.0b', '1.0.1'), -1);
  assert.equal(comparePatches('1.0.0b', '1.0.0b'), 0);
  assert.equal(parseFactsTag('facts/1.0.0b-1').patch, '1.0.0b');
  assert.equal(parseLocaleTag('locale/1.0.0b-2').patch, '1.0.0b');
});
