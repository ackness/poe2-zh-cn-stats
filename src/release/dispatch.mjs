// Verify published facts/locale Releases, guard against stale dispatches, and dispatch to ackness/pobr.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { comparePatches, PATCH, REPOSITORY as REPOE_REPOSITORY } from '../pobr/facts-display.mjs';
import { HEX64 } from '../pobr/pinned.mjs';
import { strictJson } from '../strict-json.mjs';
import { log, REPOSITORY, require, ROOT } from './build.mjs';
import {
  discoverFactsRelease,
  FACTS_TAG,
  listPublicReleases,
  LOCALE_TAG,
  PUBLISH_RESULT_SCHEMA,
  readReleaseState,
  readReleaseSums,
} from './locale-publish.mjs';

export const POBR_REPOSITORY = 'ackness/pobr';
export const POBR_EVENT_TYPE = 'pobr-locale-published';
export const DEFAULT_TOKEN_ENV = 'POBR_DISPATCH_TOKEN';

const MAX_RESULT_BYTES = 2 * 1024 * 1024;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const say = message => log('locale:dispatch', message);

export function defaultDispatchRunner(repo = ROOT) {
  return (args, { input = null, env = null } = {}) => {
    const result = spawnSync(args[0], args.slice(1), {
      cwd: repo,
      input: input ?? undefined,
      env: env ?? process.env,
      encoding: null,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return { status: result.status ?? 1, stdout: result.stdout ?? Buffer.alloc(0), stderr: result.stderr ?? Buffer.alloc(0) };
  };
}

export function parseFactsTag(tag) {
  require(typeof tag === 'string' && FACTS_TAG.test(tag), `Expected a facts/<patch>-<n> tag, got ${JSON.stringify(tag)}`);
  const [, patch, seq] = FACTS_TAG.exec(tag);
  require(PATCH.test(patch), `Invalid patch in facts tag: ${tag}`);
  return { tag, patch, sequence: BigInt(seq), asset: `repoe-facts-${patch}.zip` };
}

export function parseLocaleTag(tag) {
  require(typeof tag === 'string' && LOCALE_TAG.test(tag), `Expected a locale/<patch>-<m> tag, got ${JSON.stringify(tag)}`);
  const [, patch, seq] = LOCALE_TAG.exec(tag);
  require(PATCH.test(patch), `Invalid patch in locale tag: ${tag}`);
  return { tag, patch, sequence: BigInt(seq), asset: `pobr-locale-${patch}.zip` };
}

export function verifyPublishedRelease(run, { repository, tag, asset, expectedPackage = null }) {
  const meta = readReleaseState(run, repository, tag);
  require(meta && !meta.isDraft && !meta.isPrerelease && typeof meta.publishedAt === 'string' && meta.publishedAt.length > 0,
    `${repository}@${tag}: expected a published non-draft, non-prerelease Release`);
  const assetMeta = meta.assets.find(item => item.name === asset && item.state === 'uploaded'
    && Number.isSafeInteger(item.size) && item.size > 0);
  require(assetMeta, `${repository}@${tag}: missing uploaded asset ${asset}`);
  const sumsMeta = meta.assets.find(item => item.name === 'SHA256SUMS' && item.state === 'uploaded'
    && Number.isSafeInteger(item.size) && item.size > 0);
  require(sumsMeta, `${repository}@${tag}: missing uploaded SHA256SUMS`);

  const sums = readReleaseSums(run, repository, tag);
  const sha256 = sums[asset];
  require(typeof sha256 === 'string' && HEX64.test(sha256), `${repository}@${tag}: SHA256SUMS does not list ${asset}`);
  require(!assetMeta.digest || assetMeta.digest === `sha256:${sha256}`,
    `${repository}@${tag}: ${asset} digest differs from SHA256SUMS`);
  if (expectedPackage) {
    require(assetMeta.size === expectedPackage.bytes && sha256 === expectedPackage.sha256,
      `${repository}@${tag}: published ${asset} differs from local publish result`);
  }
  return { repository, tag, asset, bytes: assetMeta.size, sha256 };
}

export function highestPublishedLocale(releases) {
  let highestPatch = null;
  const maxSeqByPatch = new Map();
  for (const rel of releases) {
    const match = LOCALE_TAG.exec(rel.tag_name);
    if (!match || !PATCH.test(match[1])) continue;
    const [, patch, seqText] = match;
    const seq = BigInt(seqText);
    const prev = maxSeqByPatch.get(patch);
    if (prev === undefined || seq > prev) maxSeqByPatch.set(patch, seq);
    if (highestPatch === null || comparePatches(patch, highestPatch) > 0) highestPatch = patch;
  }
  return { highestPatch, maxSeqByPatch };
}

export function guardFactsDispatch({
  factsTag,
  patch: expectedPatch = null,
  eventName = 'repository_dispatch',
  checkLatestLocalePatch = eventName === 'repository_dispatch',
  sourceRepository = REPOE_REPOSITORY,
  localeRepository = REPOSITORY,
  runner = null,
} = {}) {
  const run = runner ?? defaultDispatchRunner();
  const parsed = parseFactsTag(factsTag);
  if (expectedPatch !== null && expectedPatch !== '') {
    require(PATCH.test(expectedPatch) && expectedPatch === parsed.patch,
      `Incoming patch ${expectedPatch} disagrees with facts tag ${factsTag}`);
  }

  const verified = verifyPublishedRelease(run, {
    repository: sourceRepository,
    tag: parsed.tag,
    asset: parsed.asset,
  });

  const repoeReleases = listPublicReleases(run, sourceRepository);
  const latestFacts = discoverFactsRelease(repoeReleases, parsed.patch);
  const latestFactsSeq = parseFactsTag(latestFacts.tag).sequence;
  if (latestFactsSeq > parsed.sequence) {
    return {
      proceed: false,
      status: 'skipped-stale-facts',
      facts: parsed.tag,
      patch: parsed.patch,
      latest_facts: latestFacts.tag,
      note: `skipping stale ${parsed.tag}: newer published ${latestFacts.tag} already exists on ${sourceRepository}`,
    };
  }

  if (checkLatestLocalePatch) {
    const localeReleases = listPublicReleases(run, localeRepository);
    const { highestPatch } = highestPublishedLocale(localeReleases);
    if (highestPatch !== null && comparePatches(parsed.patch, highestPatch) < 0) {
      return {
        proceed: false,
        status: 'skipped-stale-patch',
        facts: parsed.tag,
        patch: parsed.patch,
        latest_locale_patch: highestPatch,
        note: `skipping older patch ${parsed.patch}: ${localeRepository} already published locale for ${highestPatch}`,
      };
    }
  }

  return {
    proceed: true,
    status: 'proceed',
    facts: verified.tag,
    patch: parsed.patch,
    asset: verified.asset,
    bytes: verified.bytes,
    sha256: verified.sha256,
  };
}

export function readPublishResult(filePath, repo = ROOT) {
  const resolved = path.resolve(repo, filePath);
  require(fs.realpathSync(resolved) === resolved, `Result path contains a symlink: ${filePath}`);
  const stat = fs.lstatSync(resolved);
  require(stat.isFile() && stat.size <= MAX_RESULT_BYTES, `Invalid publish result file: ${filePath}`);
  const doc = strictJson(fs.readFileSync(resolved));
  require(object(doc) && doc.schema === PUBLISH_RESULT_SCHEMA, `Unexpected publish result schema: ${doc?.schema}`);
  require(doc.published === true, 'Publish result is not marked published=true');
  require(doc.repository === REPOSITORY, `Unexpected publish result repository: ${doc.repository}`);
  const locale = parseLocaleTag(doc.tag);
  require(doc.patch === locale.patch, `Publish result patch ${doc.patch} disagrees with tag ${doc.tag}`);
  require(doc.asset === locale.asset, `Unexpected locale asset in publish result: ${doc.asset}`);
  require(object(doc.package) && Number.isSafeInteger(doc.package.bytes) && doc.package.bytes > 0
    && typeof doc.package.sha256 === 'string' && HEX64.test(doc.package.sha256),
  'Invalid locale package pin in publish result');
  require(object(doc.facts) && doc.facts.repository === REPOE_REPOSITORY,
    'Publish result is missing verified RePoE facts metadata');
  const facts = parseFactsTag(doc.facts.tag);
  require(facts.patch === locale.patch, `Publish result facts tag ${facts.tag} disagrees with locale patch ${locale.patch}`);
  require(doc.facts.asset === facts.asset && Number.isSafeInteger(doc.facts.bytes) && doc.facts.bytes > 0
    && typeof doc.facts.sha256 === 'string' && HEX64.test(doc.facts.sha256),
  'Invalid facts pin in publish result');
  return {
    patch: locale.patch,
    localeTag: locale.tag,
    localePackage: { bytes: doc.package.bytes, sha256: doc.package.sha256 },
    factsTag: facts.tag,
    factsPackage: { bytes: doc.facts.bytes, sha256: doc.facts.sha256 },
  };
}

export function dispatchLocaleToPobr({
  resultFile = null,
  localeTag = null,
  factsTag = null,
  repo = ROOT,
  sourceRepository = REPOSITORY,
  factsRepository = REPOE_REPOSITORY,
  targetRepository = POBR_REPOSITORY,
  eventType = POBR_EVENT_TYPE,
  tokenEnv = DEFAULT_TOKEN_ENV,
  dryRun = false,
  requireToken = false,
  runner = null,
  env = process.env,
} = {}) {
  const run = runner ?? defaultDispatchRunner(repo);
  require(resultFile || (localeTag && factsTag), 'Provide --result FILE or both --locale TAG and --facts TAG');

  let expectedLocalePkg = null;
  let expectedFactsPkg = null;
  if (resultFile) {
    const recorded = readPublishResult(resultFile, repo);
    if (localeTag) require(localeTag === recorded.localeTag, `--locale ${localeTag} disagrees with result ${recorded.localeTag}`);
    if (factsTag) require(factsTag === recorded.factsTag, `--facts ${factsTag} disagrees with result ${recorded.factsTag}`);
    localeTag = recorded.localeTag;
    factsTag = recorded.factsTag;
    expectedLocalePkg = recorded.localePackage;
    expectedFactsPkg = recorded.factsPackage;
  }

  const parsedLocale = parseLocaleTag(localeTag);
  const parsedFacts = parseFactsTag(factsTag);
  require(parsedLocale.patch === parsedFacts.patch,
    `Locale patch ${parsedLocale.patch} differs from facts patch ${parsedFacts.patch}`);

  const verifiedLocale = verifyPublishedRelease(run, {
    repository: sourceRepository,
    tag: parsedLocale.tag,
    asset: parsedLocale.asset,
    expectedPackage: expectedLocalePkg,
  });
  const verifiedFacts = verifyPublishedRelease(run, {
    repository: factsRepository,
    tag: parsedFacts.tag,
    asset: parsedFacts.asset,
    expectedPackage: expectedFactsPkg,
  });

  const localeReleases = listPublicReleases(run, sourceRepository);
  const { highestPatch, maxSeqByPatch } = highestPublishedLocale(localeReleases);
  if (highestPatch !== null && comparePatches(parsedLocale.patch, highestPatch) < 0) {
    return {
      status: 'skipped-stale-patch',
      dispatched: false,
      patch: parsedLocale.patch,
      locale: verifiedLocale.tag,
      facts: verifiedFacts.tag,
      latest_locale_patch: highestPatch,
      target_repository: targetRepository,
      event_type: eventType,
      note: `skipping older patch ${parsedLocale.patch}: newer published locale for ${highestPatch} already exists`,
    };
  }
  const maxLocaleSeq = maxSeqByPatch.get(parsedLocale.patch);
  if (maxLocaleSeq !== undefined && maxLocaleSeq > parsedLocale.sequence) {
    const newerLocale = `locale/${parsedLocale.patch}-${maxLocaleSeq}`;
    return {
      status: 'skipped-superseded-locale',
      dispatched: false,
      patch: parsedLocale.patch,
      locale: verifiedLocale.tag,
      facts: verifiedFacts.tag,
      latest_locale: newerLocale,
      target_repository: targetRepository,
      event_type: eventType,
      note: `skipping stale ${verifiedLocale.tag}: newer published ${newerLocale} already exists`,
    };
  }

  const repoeReleases = listPublicReleases(run, factsRepository);
  const latestFacts = discoverFactsRelease(repoeReleases, parsedFacts.patch);
  if (compare(parseFactsTag(latestFacts.tag).sequence, parsedFacts.sequence) > 0) {
    return {
      status: 'skipped-superseded-facts',
      dispatched: false,
      patch: parsedLocale.patch,
      locale: verifiedLocale.tag,
      facts: verifiedFacts.tag,
      latest_facts: latestFacts.tag,
      target_repository: targetRepository,
      event_type: eventType,
      note: `skipping stale facts ${verifiedFacts.tag}: newer published ${latestFacts.tag} already exists`,
    };
  }

  const payload = {
    event_type: eventType,
    client_payload: {
      patch: parsedLocale.patch,
      facts: verifiedFacts.tag,
      locale: verifiedLocale.tag,
      locale_asset: verifiedLocale.asset,
      locale_sha256: verifiedLocale.sha256,
    },
  };

  if (dryRun) {
    return {
      status: 'dry-run',
      dispatched: false,
      patch: parsedLocale.patch,
      locale: verifiedLocale.tag,
      facts: verifiedFacts.tag,
      target_repository: targetRepository,
      event_type: eventType,
      payload,
      note: 'dry run: verified Releases; no repository_dispatch was sent',
    };
  }

  const token = String(env[tokenEnv] ?? '').trim();
  if (!token) {
    const note = `${tokenEnv} is not configured; skipped repository_dispatch to ${targetRepository} `
      + `(configure a fine-grained PAT or GitHub App token with ${targetRepository} contents:write `
      + 'to trigger automatic PoBR v3 lock PRs)';
    require(!requireToken, note);
    return {
      status: 'skipped-no-token',
      dispatched: false,
      patch: parsedLocale.patch,
      locale: verifiedLocale.tag,
      facts: verifiedFacts.tag,
      target_repository: targetRepository,
      event_type: eventType,
      note,
    };
  }

  const sent = run([
    'gh', 'api', '--method', 'POST', `repos/${targetRepository}/dispatches`, '--input', '-',
  ], {
    input: Buffer.from(JSON.stringify(payload) + '\n', 'utf8'),
    env: { ...env, GH_TOKEN: token },
  });
  require(sent.status === 0,
    `Failed to dispatch ${eventType} to ${targetRepository}: ${sent.stderr.toString().trim() || `exit ${sent.status}`}`);

  return {
    status: 'dispatched',
    dispatched: true,
    patch: parsedLocale.patch,
    locale: verifiedLocale.tag,
    facts: verifiedFacts.tag,
    target_repository: targetRepository,
    event_type: eventType,
    payload,
  };
}

function writeGithubOutput(filePath, pairs) {
  const lines = Object.entries(pairs).map(([k, v]) => {
    const text = String(v);
    require(!text.includes('\n') && !text.includes('\r'), `Invalid GITHUB_OUTPUT value for ${k}`);
    return `${k}=${text}`;
  });
  fs.appendFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

export async function main(argv = process.argv.slice(2), { repo = ROOT, runner = null, env = process.env } = {}) {
  const [subcommand, ...rest] = argv;
  require(subcommand === 'guard' || subcommand === 'dispatch',
    'usage: dispatch.mjs <guard|dispatch> [options]');

  if (subcommand === 'guard') {
    const { values } = parseArgs({
      args: rest,
      allowPositionals: false,
      options: {
        facts: { type: 'string' },
        patch: { type: 'string' },
        'event-name': { type: 'string' },
        'github-output': { type: 'string' },
        json: { type: 'boolean' },
      },
    });
    const result = guardFactsDispatch({
      factsTag: values.facts,
      patch: values.patch ?? null,
      eventName: values['event-name'] ?? 'repository_dispatch',
      runner,
    });
    if (values['github-output']) {
      writeGithubOutput(values['github-output'], {
        proceed: result.proceed ? 'true' : 'false',
        status: result.status,
        facts: result.facts,
        patch: result.patch,
      });
    }
    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`locale:dispatch-guard: ${result.status} (${result.facts})`);
      if (result.note) console.log(`  note: ${result.note}`);
    }
    return 0;
  }

  const { values } = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      result: { type: 'string' },
      locale: { type: 'string' },
      facts: { type: 'string' },
      'target-repo': { type: 'string' },
      'token-env': { type: 'string' },
      'dry-run': { type: 'boolean' },
      'require-token': { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const outcome = dispatchLocaleToPobr({
    resultFile: values.result ?? null,
    localeTag: values.locale ?? null,
    factsTag: values.facts ?? null,
    repo,
    targetRepository: values['target-repo'] ?? POBR_REPOSITORY,
    tokenEnv: values['token-env'] ?? DEFAULT_TOKEN_ENV,
    dryRun: Boolean(values['dry-run']),
    requireToken: Boolean(values['require-token']),
    runner,
    env,
  });
  if (values.json) {
    console.log(JSON.stringify(outcome, null, 2));
  } else {
    console.log(`locale:dispatch: ${outcome.status} (${outcome.locale} -> ${outcome.target_repository} [${outcome.event_type}])`);
    if (outcome.note) console.log(`  note: ${outcome.note}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    say(error.message);
    process.exitCode = 1;
  });
}
