import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pinOf } from '../../src/pobr/pinned.mjs';
import { readZip, storedZip } from '../../src/release/stored-zip.mjs';
import { tablePackage } from './official-fixture.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCHEMA = 'pobr-facts-display-request/v1';
const PATCH = '9.10';
const GEM = 'GemEffects.SupportText';
const CLASS = 'ItemClasses.Name';
const intl = { realm: 'international', language: 'Traditional Chinese', localizedDir: 'display-tables/traditional-chinese/' };
const gems = {
  Same: ['Same', '同版繁中'], Fallback: ['Target ', '目前文字'], Older: ['Older', '較早文字'],
  Changed: ['New', '新文字'], MissingCN: ['Missing CN', '僅繁中'],
  Slots: ['Adds {0:+d} damage', '附加 {0:+d} 傷害'], NoLocal: ['No localized row', '無簡體資料'],
};

function fixtures(t) {
  const cache = path.join(ROOT, '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, 'test-facts-display-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = (name, { editZip, ...options }) => {
    let { zip } = tablePackage(options);
    if (editZip) {
      const archive = readZip(zip);
      editZip(archive);
      zip = storedZip(new Map([...archive].map(([member, { raw }]) => [member, raw])));
    }
    const file = path.join(dir, name + '.zip');
    fs.writeFileSync(file, zip, { flag: 'wx' });
    return { file, ...pinOf(zip) };
  };
  let caseIndex = 0;
  const makeFacts = options => zip(`facts-${++caseIndex}`, { ...intl, gamePatch: PATCH, name: 'facts', tables: {
    GemEffects: gems, ActiveSkills: { Bolt: ['Bolt', '閃電'] },
    MonsterVarieties: { Wolf: ['Wolf', '野狼'] }, ItemClasses: { Ring: ['Ring', '戒指'] },
  }, ...options });
  const china = (gamePatch, rows, { sequence = 1, channel = 'china-text', ...options } = {}) => ({
    ...zip(`${channel}-${gamePatch}-${sequence}`, { gamePatch, name: 'china_text', tables: { GemEffects: rows }, ...options }),
    tag: `${channel}/${gamePatch}-${sequence}`,
  });
  const invoke = (request, name = 'out') => {
    const input = path.join(dir, name + '.json'), out = path.join(dir, name);
    fs.writeFileSync(input, JSON.stringify(request));
    return { out, result: spawnSync(process.execPath, ['src/pobr/facts-display.mjs', '--request', input, '--out', out], { cwd: ROOT, encoding: 'utf8' }) };
  };
  return { makeFacts, china, invoke };
}

const read = (out, file) => JSON.parse(fs.readFileSync(path.join(out, file)));
const receipt = ({ out, result }) => {
  assert.equal(result.status, 0, result.stderr);
  return read(out, 'receipt.json');
};

test('facts display CLI uses the newest compatible China row per stable ID and never selects a future patch', t => {
  const { makeFacts, china, invoke } = fixtures(t);
  const facts = makeFacts();
  const same = china('9.10', {
    Same: ['Same', '同版简中'], Fallback: ['Target', '不得采用'], Changed: ['Old', '旧文'],
    Slots: ['Adds {0:+d} damage', '附加 {1:+d} 伤害'], Removed: ['Old', '旧条目'], NoLocal: ['No localized row', undefined],
  }, { sequence: 10 });
  const sameOlderSequence = china('9.10', { Same: ['Same', '同版旧序号'] }, { sequence: 2 });
  const recent = china('9.9', { Fallback: ['Target ', '较近旧版'], Same: ['Same', '旧版简中'] });
  const old = china('9.2', { Fallback: ['Target ', '更早旧版'], Older: ['Older', '仅此旧版'], Changed: [' Old', '更旧文'] }, { channel: 'inputs' });
  const future = { ...china('9.11', { MissingCN: ['Missing CN', '未来译文'] }), file: '/never/read/a/future/archive' };
  const built = invoke({ schema: SCHEMA, game_patch: PATCH, facts, china_text: [old, future, recent, sameOlderSequence, same] });
  const evidence = receipt(built), cn = read(built.out, 'i18n/zh-CN/display_texts.json'), tw = read(built.out, 'i18n/zh-TW/display_texts.json');
  assert.equal(evidence.production_ready, false);
  assert.equal(evidence.target_scope, 'client-display-tables');
  assert.equal(evidence.facts.sha256, facts.sha256);
  assert.deepEqual(cn.scopes[GEM], { Fallback: ['Target ', '较近旧版'], Older: ['Older', '仅此旧版'], Same: ['Same', '同版简中'] });
  assert.deepEqual(cn.carried_from, ['9.2', '9.9']);
  assert.equal(cn.game_patch, PATCH);
  assert.equal(cn.scopes[CLASS], undefined);
  assert.deepEqual(tw.scopes[CLASS].Ring, ['Ring', '戒指']);
  assert.deepEqual(tw.scopes[GEM].MissingCN, ['Missing CN', '僅繁中']);
  assert.deepEqual(tw.scopes[GEM].Slots, ['Adds {0:+d} damage', '附加 {0:+d} 傷害']);
  const { decisions, sources, excluded, missing } = evidence.locales['zh-CN'];
  assert.deepEqual(sources.map(s => [s.tag, s.realm, s.localized.source_identity.game_patch, s.sha256]),
    [same, sameOlderSequence, recent, old].map((s, i) => [s.tag, 'china', [PATCH, PATCH, '9.9', '9.2'][i], s.sha256]));
  assert.deepEqual(excluded.map(s => [s.tag, s.reason]), [[future.tag, 'future-patch']]);
  assert.deepEqual(decisions[GEM].adopted_from, { Fallback: 2, Older: 3, Same: 0 });
  assert.deepEqual(decisions[GEM].missing, ['Changed', 'MissingCN', 'NoLocal', 'Slots']);
  for (const [id, reason] of [['Removed', 'not-in-game'], ['Fallback', 'english-differs'], ['Slots', 'placeholder-mismatch'],
    ['NoLocal', 'no-localized-row'], ['Older', 'no-default-row']]) {
    assert.ok(decisions[GEM].rejected.some(row => row.id === id && row.source === 0 && row.reason === reason));
  }
  assert.equal(missing[CLASS], 1);
  const repeat = invoke({ schema: SCHEMA, game_patch: PATCH, facts, china_text: [same, recent, sameOlderSequence, old, future] }, 'repeat');
  assert.deepEqual(receipt(repeat), evidence);
});

test('facts display CLI produces zh-TW and missing diagnostics without a China candidate or compatible row', t => {
  const { makeFacts, china, invoke } = fixtures(t);
  const facts = makeFacts(), request = { schema: SCHEMA, game_patch: PATCH, facts };
  const none = invoke(request);
  const evidence = receipt(none);
  assert.deepEqual(Object.keys(evidence.files), ['i18n/zh-TW/display_texts.json']);
  assert.equal(evidence.locales['zh-CN'].status, 'no-eligible-china-text');
  assert.equal(fs.existsSync(path.join(none.out, 'i18n/zh-CN')), false);
  const noMatch = invoke({ ...request, china_text: [china('9.9', { Same: ['Different English', '不采用'] })] }, 'no-match');
  const result = receipt(noMatch);
  assert.deepEqual(Object.keys(result.files), ['i18n/zh-TW/display_texts.json']);
  assert.equal(result.locales['zh-CN'].status, 'no-compatible-row');
  assert.equal(result.locales['zh-CN'].sources[0].counts[GEM]['english-differs'], 1);
});

test('facts display rejects incomplete name tables even with verified pins', t => {
  const { makeFacts, invoke } = fixtures(t);
  const facts = makeFacts({ editTables: (doc, localized) => {
    if (!localized) doc.BaseItemTypes = { rows: [] };
  } });
  const { result } = invoke({ schema: SCHEMA, game_patch: PATCH, facts });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no BaseItemTypes table/u);
});

test('facts display accepts legacy default-language omission and the CDN English lock declaration', t => {
  const { makeFacts, invoke } = fixtures(t);
  for (const [name, facts] of [
    ['legacy', makeFacts()],
    ['cdn', makeFacts({ editLock: lock => { lock.sources.default.language = 'English'; } })],
    ['explicit-manifest', makeFacts({ defaultIdentity: { language: 'English' } })],
  ]) {
    const result = receipt(invoke({ schema: SCHEMA, game_patch: PATCH, facts }, name));
    assert.equal(result.facts.default.source_identity.language, name === 'explicit-manifest' ? 'English' : undefined);
    assert.equal(result.facts.localized.source_identity.language, 'Traditional Chinese');
  }
});

test('facts display rejects mismatched default and localized identities even with fresh ZIP pins', t => {
  const { makeFacts, invoke } = fixtures(t);
  for (const [name, options, message] of [
    ['locked-language', { editLock: lock => { lock.sources.default.language = 'Traditional Chinese'; } }, /selected source.*does not match/u],
    ['manifest-language', { defaultIdentity: { language: 'Simplified Chinese' } }, /must be the default \(English\) tables/u],
    ['null-default-language', { defaultIdentity: { language: null }, editLock: lock => { lock.sources.default.language = 'English'; } },
      /must be the default \(English\) tables/u],
    ['missing-lock-language', { editLock: lock => { delete lock.sources.localized.language; } }, /selected source.*does not match/u],
    ['missing-manifest-language', { localizedIdentity: { language: undefined } }, /not Traditional Chinese/u],
    ['wrong-source-key', { defaultIdentity: { source: 'other' } }, /selected source.*does not match/u],
    ['wrong-source-digest', { defaultIdentity: { selected_source_sha256: '0'.repeat(64) } }, /selected source.*does not match/u],
    ['wrong-locked-patch', { editLock: lock => { lock.sources.default.game_patch = '9.8'; } }, /selected source.*does not match/u],
  ]) {
    const { out, result } = invoke({ schema: SCHEMA, game_patch: PATCH, facts: makeFacts(options) }, name);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(fs.existsSync(out), false);
  }
});

test('facts display CLI refuses incorrect archive pins, source realms, patch identities and capture locks', t => {
  const { makeFacts, china, invoke } = fixtures(t);
  const facts = makeFacts(), request = { schema: SCHEMA, game_patch: PATCH, facts };
  for (const [name, spec, message] of [
    ['wrong-root', china('9.8', gems, { realm: 'international' }), /expected china_text.*realm china/u],
    ['wrong-locale-realm', china('9.7', gems, { localizedIdentity: { realm: 'international' } }), /official zh-CN needs realm china/u],
    ['wrong-source-patch', china('9.6', gems, { localizedIdentity: { game_patch: '9.5' } }), /must share one game_patch/u],
    ['wrong-source-lock', china('9.5', gems, { localizedIdentity: { source_lock_sha256: '0'.repeat(64) } }), /must share.*source_lock_sha256/u],
    ['wrong-locked-realm', china('9.4', gems, { editLock: lock => { lock.sources.localized.realm = 'international'; } }), /selected source.*does not match/u],
  ]) {
    const { out, result } = invoke({ ...request, china_text: [spec] }, name);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(fs.existsSync(out), false);
  }
  for (const [name, requestEdit, message] of [
    ['wrong-facts-kind', { facts: makeFacts({ name: 'intl_text' }) }, /expected facts/u],
    ['extra-manifest-member', { facts: makeFacts({ editZip: archive => {
      const root = JSON.parse(archive.get('manifest.json').raw);
      root.files['display-tables/default/ghost.json'] = pinOf(Buffer.from('{}'));
      archive.set('manifest.json', { raw: Buffer.from(JSON.stringify(root)) });
    } }) }, /ZIP and root manifest must list exactly/u],
    ['wrong-facts-patch', { game_patch: '9.9' }, /expected facts.*9\.9/u],
    ['wrong-facts-pin', { facts: { ...facts, sha256: '0'.repeat(64) } }, /SHA256 mismatch/u],
  ]) {
    const { out, result } = invoke({ ...request, ...requestEdit }, name);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(fs.existsSync(out), false);
  }
});
