// Replay the old producers from their archived checkout, outside the active source tree.
import { mkdtempSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { log, require } from './build.mjs';
import { loadBaseConfig } from './locale-publish.mjs';
import { defaultRunner } from './publish.mjs';

function replay() {
  const { values } = parseArgs({ options: { help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log('usage: mise run release:historical-replay');
    return;
  }
  const { repository, tag, revision } = loadBaseConfig().historical_replay;
  const checkout = mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), 'locale-history-'));
  const run = defaultRunner(checkout);
  function step(args, capture = false) {
    const result = run(args, { capture });
    require(result.status === 0, `${args.join(' ')} failed: ${result.stderr.toString().trim() || `exit ${result.status}`}`);
    return result.stdout.toString().trim();
  }

  log('release:historical-replay', `archived checkout and evidence: ${checkout}`);
  const url = `https://github.com/${repository}.git`;
  step(['git', 'init', '--quiet']);
  step(['git', 'remote', 'add', 'origin', url]);
  const ref = `refs/tags/${tag}`;
  step(['git', 'fetch', '--quiet', '--depth=1', '--no-tags', 'origin', `${ref}:${ref}`]);
  require(step(['git', 'rev-parse', `${ref}^{commit}`], true) === revision, `Historical ${tag} differs from ${revision}`);
  step(['git', 'checkout', '--quiet', '--detach', revision]);

  // Compare only the Releases declared by this archived checkout. New facts-based Releases
  // deliberately have no historical release/*.json config.
  const configs = readdirSync(path.join(checkout, 'release')).filter(name => name.endsWith('.json')).sort();
  require(configs.length > 0, 'Archived checkout has no release configs');
  for (const name of configs) {
    const config = `release/${name}`;
    step([process.execPath, 'src/release/build.mjs', '--config', config, '--fetch', '--check']);
    step([process.execPath, '--input-type=module', '-e', `
      import { build, checkRelease } from './src/release/build.mjs';
      await checkRelease(build({ config: process.argv[1] }));
    `, config]);
  }
  step([process.execPath, '--max-old-space-size=6144', 'src/release/regenerate.mjs', '--fetch']);
}

try { replay(); } catch (error) {
  log('release:historical-replay', error.message);
  process.exitCode = 1;
}
