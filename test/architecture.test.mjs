import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { strictJson } from '../src/strict-json.mjs';
import { validateConfig } from '../src/trade/snapshots.mjs';
import { buildTemplateExport } from '../src/trade/template-export.mjs';
import { reconcileTranslations } from '../src/trade/translations.mjs';
import { validateSupplements } from '../src/pobr/display-supplements.mjs';
import { parseEdits } from '../src/translation-workbench.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FROZEN_SOURCES_LOCK_SHA256 = 'bb35047f41ea6d09f293c29708fe4829d422f302051f4bdbf37326e52bbacc5d';
const ALLOWED_LOCALES = new Set(['en', 'zh-CN', 'zh-TW']);

function readStrict(rel) {
  return strictJson(fs.readFileSync(path.join(ROOT, rel)));
}

test('all committed curation JSON files pass offline strict schema validation', () => {
  const tradeSources = readStrict('curation/trade-sources.json');
  validateConfig(tradeSources);

  const curated = readStrict('curation/curated.json');
  const exported = buildTemplateExport({ snapshot: 'offline-check', entries: [], curated });
  assert.ok(exported.templates.length > 0);

  const translations = readStrict('curation/translations.json');
  const reconciled = reconcileTranslations([], translations);
  assert.equal(reconciled.table.length, translations.length);

  const overrides = readStrict('curation/overrides.json');
  assert.ok(Array.isArray(overrides), 'curation/overrides.json must be an array');
  for (const row of overrides) {
    assert.equal(typeof row?.id, 'string', 'override entry needs id');
    assert.equal(typeof row?.english, 'string', 'override entry needs english');
    assert.equal(typeof row?.chinese, 'string', 'override entry needs chinese');
    assert.equal(typeof row?.reason, 'string', 'override entry needs reason');
  }

  const nativeEdits = readStrict('curation/native-translations.json');
  const edits = parseEdits(nativeEdits);
  for (const edit of edits.values()) {
    assert.ok(ALLOWED_LOCALES.has(edit.identity.locale), `disallowed locale ${edit.identity.locale}`);
  }

  const displaySupplements = readStrict('curation/display-supplements.json');
  validateSupplements(displaySupplements);
});

test('frozen sources/sources.lock.json is intact and unmodified', () => {
  const bytes = fs.readFileSync(path.join(ROOT, 'sources/sources.lock.json'));
  const actual = createHash('sha256').update(bytes).digest('hex');
  assert.equal(actual, FROZEN_SOURCES_LOCK_SHA256, 'sources/sources.lock.json is a frozen provenance ledger');
});

test('retired snapshot and release directories are not tracked in git on main', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  const forbidden = tracked.filter(
    file => file.startsWith('inputs/') || file.startsWith('data/snapshots/') || file === 'data/CURRENT' || file.startsWith('release/'),
  );
  assert.deepEqual(forbidden, [], `Retired snapshot/release paths must not be tracked: ${forbidden.join(', ')}`);
});
