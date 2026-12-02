import { execFileSync } from 'node:child_process';
import { ROOT } from '../../src/release/build.mjs';
import { loadBaseConfig } from '../../src/release/locale-publish.mjs';

const { revision } = loadBaseConfig().historical_replay;

export function historicalBlob(file) {
  return execFileSync('git', ['--no-replace-objects', '-C', ROOT, 'cat-file', 'blob', `${revision}:${file}`], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    maxBuffer: 8 * 1024 * 1024,
  });
}
