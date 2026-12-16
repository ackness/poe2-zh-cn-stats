import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinOf } from '../../src/pobr/pinned.mjs';
import { buildFactsLocale, projectChinaDisplay, REQUEST_SCHEMA } from '../../src/release/build-facts.mjs';
import { readZip } from '../../src/release/stored-zip.mjs';
import { MEMBER, nativeFiles, tablePackage } from '../pobr/official-fixture.mjs';

const CACHE = fileURLToPath(new URL('../../.cache/', import.meta.url));
const TARGET = { game: 'poe2', game_patch: '9.10', realm: 'international' };
const SUPPORT = 'GemEffects.SupportText';
const ACTIVE = 'ActiveSkills.Description';
const MONSTER = 'MonsterVarieties.Name';
const CLASS = 'ItemClasses.Name';
const FIRE = '{0:+d}% to Fire Resistance';
const DAMAGE = 'Adds {0:d} to {1:d} damage every 2 seconds';
const STATIC_NAMES = [
  'zh-CN/base_items', 'zh-CN/classes', 'zh-CN/mods', 'zh-CN/passive_names', 'zh-CN/rare_words',
  'zh-CN/skills', 'zh-CN/words', 'zh-TW/base_items', 'zh-TW/mods', 'zh-TW/skills',
].map(name => `i18n/${name}.json`);
const json = value => Buffer.from(JSON.stringify(value));
const curation = { schema: 'poe2-display-supplements/v1', entries: [], corrections: [] };

function fixture(t, nameTables = {}) {
  fs.mkdirSync(CACHE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(CACHE, 'test-build-facts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, raw) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw, { flag: 'wx' });
    return { file, ...pinOf(raw) };
  };
  const descriptions = nativeFiles('international', null, TARGET.game_patch);
  const factsFiles = {
    'facts/manifest.json': json({ fixture: 'facts manifest' }),
    ...Object.fromEntries(Object.entries(descriptions).map(([name, raw]) => [`stat-descriptions/item-descriptions/${name}`, raw])),
  };
  const factsSha = pinOf(factsFiles['facts/manifest.json']).sha256;
  const facts = write('facts.zip', tablePackage({
    name: 'facts', gamePatch: TARGET.game_patch, realm: TARGET.realm, language: 'Traditional Chinese',
    localizedDir: 'display-tables/traditional-chinese/', extra: factsFiles,
    editLock: lock => { lock.sources.default.language = 'English'; },
    editTables: (doc, localized) => {
      for (const row of doc.ActiveSkills.rows) row.values.DisplayedName = localized ? '閃電箭' : 'Lightning Bolt';
      for (const row of doc.ActiveSkills.rows) row.values.ShortDescription = localized ? '號令落雷' : 'Command a bolt';
    },
    tables: {
      GemEffects: { Fire: ['[Fire|Fire] support', '[Fire|火焰]輔助'], Broken: ['[Ring|Ring] support', '[Ring|戒指輔助'] },
      ActiveSkills: { Bolt: ['Bolt', '閃電'], Removed: ['Old bolt', '舊閃電'] },
      MonsterVarieties: { Wolf: ['Wolf', '野狼'] }, ItemClasses: { Ring: ['Ring', '戒指'], Belt: ['Belt', '腰帶'] },
      ...nameTables,
    },
  }).zip);
  const chinaText = (name, classes, extraTables = {}) => ({
    ...write(name + '.zip', tablePackage({
      name: 'china_text', extra: Object.fromEntries(Object.entries(nativeFiles('china', null, '9.9')).map(([file, raw]) => [MEMBER + file, raw])),
      tables: { ActiveSkills: { Bolt: ['Bolt', '闪电'], Removed: ['Old bolt', '旧闪电'] }, ...(classes ? { ItemClasses: classes } : {}), ...extraTables },
    }).zip), tag: 'inputs/9.9-1',
  });
  const overlays = {
    gem_descriptions: { _meta: { schema: 'repoe-gem-descriptions/v1', ...TARGET, facts_manifest_sha256: factsSha },
      scopes: { [SUPPORT]: { Fire: '[Fire|Fire] support', Broken: '[Ring|Ring] support' }, [ACTIVE]: { Bolt: 'Bolt' } } },
    item_class_names: { _meta: { schema: 'repoe-item-class-names/v1', ...TARGET }, scopes: { [CLASS]: { Ring: 'Ring', Belt: 'Belt' } } },
    minions: { _meta: { target_fields: { facts_manifest_sha256: factsSha } }, minions: [{ monster_variety_id: 'Wolf', name: 'Wolf' }] },
    spectres: { _meta: { target_fields: { facts_manifest_sha256: factsSha } }, minions: [] },
    stat_descriptions: { _meta: { facts_manifest_sha256: factsSha,
      descriptions_manifest_sha256: pinOf(descriptions['manifest.json']).sha256, descriptions_sha256: pinOf(descriptions['descriptions.json']).sha256 },
    scopes: { global: { descriptors: { fire_resistance: { template: FIRE }, wrong_stat: { template: DAMAGE } } } } },
  };
  const targetDir = (name, edit = () => {}) => {
    const docs = structuredClone(overlays);
    edit(docs);
    const files = Object.fromEntries(Object.entries(docs).map(([domain, doc]) => {
      const rel = `overlay/${domain}.json`;
      return [rel, write(`${name}/${rel}`, json(doc)).sha256];
    }));
    const { file, ...manifest } = write(`${name}/manifest.json`, json({ schema_version: 3, poe_version: TARGET.game_patch,
      languages: [], domains: { overlay: Object.keys(docs) }, files }));
    return { dir: path.dirname(file), manifest };
  };
  const base = [{ src: '历史名称', en: 'Historical name' }];
  const request = {
    schema: REQUEST_SCHEMA, game_patch: TARGET.game_patch, facts, target: targetDir('target'),
    curation: write('curation.json', json(curation)), stat_lines_base: write('stat-lines.json', json(base)),
    meta_base: write('meta.json', json({})),
    static_members: Object.fromEntries(STATIC_NAMES.map(name => [name, write(name, json({}))])),
  };
  return { request, base, chinaText, targetDir, write, out: name => path.join(dir, name) };
}

const archiveOf = built => readZip(built.zip);
const readMember = (archive, name) => JSON.parse(archive.get(`data/${TARGET.game_patch}/i18n/${name}.json`).raw);
const cnEvidence = built => built.receipt.rebuilt['i18n/zh-CN/display_texts.json'];

test('facts locale builds a pinned 14-member package with deterministic ZIP and receipt bytes', async t => {
  const { request, chinaText, out } = fixture(t);
  request.china_text = [chinaText('china')];
  const first = await buildFactsLocale(request, out('first'));
  await buildFactsLocale({ ...request, static_members: Object.fromEntries(Object.entries(request.static_members).reverse()) }, out('second'));
  assert.deepEqual(fs.readdirSync(out('first')).sort(), ['SHA256SUMS', 'manifest.json', first.asset, 'receipt.json'].sort());
  for (const name of fs.readdirSync(out('first'))) {
    assert.deepEqual(fs.readFileSync(path.join(out('first'), name)), fs.readFileSync(path.join(out('second'), name)), name);
  }
  const { receipt } = first;
  assert.equal(receipt.production_ready, false);
  assert.equal(receipt.adoption, 'not-adopted');
  assert.equal(receipt.package.sha256, pinOf(first.zip).sha256);
  assert.deepEqual(Object.keys(receipt.package.index.languages), ['zh-CN', 'zh-TW']);
  assert.equal(receipt.package.index.languages['zh-CN'].tables['stat_lines.json'].entries, 2);
  assert.deepEqual(Object.keys(receipt.package.index.languages['zh-TW'].tables), ['base_items.json', 'display_texts.json', 'mods.json', 'skills.json']);
  assert.deepEqual(receipt.package.index.languages['zh-TW'].fallback, []);
  const archive = archiveOf(first), manifest = JSON.parse(archive.get('manifest.json').raw);
  assert.deepEqual(archive.get('manifest.json').raw, first.manifestRaw);
  assert.equal(manifest.schema, 'pobr-build-data-part/v1');
  assert.equal(manifest.kind, 'language');
  assert.deepEqual(manifest.target, TARGET);
  assert.equal(archive.size, 15);
  assert.equal(Object.keys(manifest.files).length, 14);
  assert.equal(Object.values(receipt.members).filter(member => member.role === 'carried-base').length, 10);
  for (const [member, expected] of Object.entries(manifest.files)) assert.deepEqual(pinOf(archive.get(member).raw), expected);
  assert.deepEqual(readMember(archive, 'zh-TW/display_texts').scopes[MONSTER], { Wolf: ['Wolf', '野狼'] });
  assert.deepEqual(readMember(archive, 'zh-TW/display_texts').scopes[ACTIVE], { Bolt: ['Bolt', '閃電'] });
  assert.deepEqual(receipt.rebuilt['i18n/zh-TW/display_texts.json'].official_tables.target_rejected[SUPPORT],
    [{ id: 'Broken', source: 0, reason: 'broken-markup' }]);
});

test('international names stay scoped to the Traditional Chinese catalog', async t => {
  const tables = {
    Characters: { Duelist: ['Duelist', '決鬥者'], A: ['Duplicate', '重名'], B: ['Duplicate', undefined] },
    Ascendancy: { Duelist2: ['Knight', '騎士'], Untranslated: ['Other', 'Other'] },
    PassiveSkills: { notable: ['Expert Planning', '精密計畫'] },
    BaseItemTypes: { sword: ['Sword', '劍'] },
  };
  const { request, out } = fixture(t, tables);
  const result = await buildFactsLocale(request, out('names'));
  const archive = archiveOf(result);
  const tw = readMember(archive, 'zh-TW/display_texts');
  const cn = readMember(archive, 'zh-CN/display_texts');
  assert.deepEqual(result.receipt.package.index.languages['zh-CN'].fallback, ['zh-TW']);
  assert.deepEqual(tw.scopes['ActiveSkills.DisplayedName'].Bolt, ['Lightning Bolt', '閃電箭']);
  assert.equal(cn.scopes['ActiveSkills.DisplayedName'], undefined);
  for (const [table, rows] of Object.entries(tables)) {
    const scope = table + '.Name';
    const [id, pair] = Object.entries(rows)[0];
    assert.deepEqual(tw.scopes[scope], { [id]: pair });
    assert.equal(result.receipt.rebuilt['i18n/zh-TW/display_texts.json'].official_tables.adopted[scope], 1);
    assert.equal(cn.scopes[scope], undefined);
  }
});

test('China base names require a reviewed exact ID and English, and defer to a compatible China table', async t => {
  const gem = 'Metadata/Items/Gems/SkillGemExample', sword = 'Metadata/Items/Weapons/Sword';
  const changed = 'Metadata/Items/Gems/Old', removed = 'Metadata/Items/Gems/Gone';
  const { request, chinaText, write, out } = fixture(t, {
    Characters: {}, Ascendancy: {}, PassiveSkills: {},
    BaseItemTypes: { [gem]: ['Example', '範例'], [sword]: ['Sword', '劍'], [changed]: ['New', '新'] },
  });
  const batch = {
    game_patch: '9.10', facts_sha256: request.facts.sha256, sources: ['synthetic'],
    origin: 'agent', author: 'test', basis: 'official-terms', note: 'fixture', status: 'reviewed',
    review: { by: 'test', note: 'fixture' },
    rows: { [gem]: ['Example', '示例'], [sword]: ['Sword', '长剑'], [changed]: ['Old', '旧'], [removed]: ['Gone', '删除'] },
  };
  const build = (name, edits, china = []) => buildFactsLocale({ ...request, china_text: china,
    curation: write(name + '.json', json({ ...curation, base_names: { ...batch, ...edits } })) }, out(name));
  const scope = 'BaseItemTypes.Name';
  const first = await build('reviewed', {});
  const cn = readMember(archiveOf(first), 'zh-CN/display_texts');
  assert.deepEqual(cn.scopes[scope], { [gem]: batch.rows[gem], [sword]: batch.rows[sword] });
  assert.deepEqual(cn.origins.scopes[scope], { [gem]: 'agent', [sword]: 'agent' });
  assert.deepEqual(cnEvidence(first).supplemented_base_names, [gem, sword]);
  assert.equal(cn.entries.Example, undefined);
  const official = await build('official', {}, [chinaText('china', null, {
    BaseItemTypes: { [gem]: ['Example', '官方示例'], [sword]: ['Other', '旧剑'] },
  })]);
  const display = readMember(archiveOf(official), 'zh-CN/display_texts');
  assert.deepEqual(display.scopes[scope], { [gem]: ['Example', '官方示例'], [sword]: batch.rows[sword] });
  assert.deepEqual(display.origins.scopes[scope], { [sword]: 'agent' });
  assert.equal(cnEvidence(official).official_tables.adopted[scope], 1);
  for (const [name, edits] of [['draft', { status: 'draft', review: null }], ['later', { game_patch: '10.0' }]]) {
    const skipped = await build(name, edits);
    assert.equal(readMember(archiveOf(skipped), 'zh-CN/display_texts').scopes[scope], undefined);
  }
  await assert.rejects(build('invalid', { rows: { [gem]: ['Example', 'invalid'] } }), /invalid name pair/u);
  await assert.rejects(build('invalid-patch', { game_patch: 'future' }), /invalid game_patch/u);
});

test('China profile gem names reach the display scope without renaming related effects', async t => {
  const banner = 'Metadata/Items/Gems/SkillGemCulturalBannerKalguur';
  const shock = 'Metadata/Items/Gems/SkillGemShockAndAwe';
  const sibling = 'Metadata/Items/Gems/SkillGemCulturalBannerKarui';
  const { request, out, write } = fixture(t, {
    Characters: {}, Ascendancy: {}, PassiveSkills: {},
    BaseItemTypes: {
      [banner]: ['Kalguuran Standard', '卡爾葛之律'],
      [shock]: ['Shock and Awe', '雷霆震懾'],
      [sibling]: ['Karui Standard', '卡魯之律'],
    },
  });
  const source = fileURLToPath(new URL('../../curation/display-supplements.json', import.meta.url));
  const names = JSON.parse(fs.readFileSync(source, 'utf8'));
  const built = await buildFactsLocale({ ...request,
    curation: write('profile.json', json({ ...curation, base_names: names.base_names })),
  }, out('profile'));
  const cn = readMember(archiveOf(built), 'zh-CN/display_texts');
  assert.deepEqual(cn.scopes['BaseItemTypes.Name'][banner], ['Kalguuran Standard', '卡古兰战旗']);
  assert.deepEqual(cn.scopes['BaseItemTypes.Name'][shock], ['Shock and Awe', '雷霆震慑']);
  assert.equal(cn.scopes['BaseItemTypes.Name'][sibling], undefined);
  assert.deepEqual(cnEvidence(built).supplemented_base_names, [banner, shock]);
});

test('specific skill levels require the reviewed lookup, gem identity and level descriptor', async t => {
  const gem = 'Metadata/Items/Gems/SkillGemExample';
  const { request, out, write, targetDir } = fixture(t, {
    Characters: {}, Ascendancy: {}, PassiveSkills: {},
    BaseItemTypes: { [gem]: ['Example', '技能範例'] },
  });
  const batch = {
    game_patch: TARGET.game_patch, facts_sha256: request.facts.sha256, sources: ['synthetic'],
    origin: 'agent', author: 'test', basis: 'official-terms', note: 'fixture', status: 'reviewed',
    review: { by: 'test', note: 'fixture' },
  };
  const build = (name, edits = {}, handler = 'specific_skill') => buildFactsLocale({
    ...request, target: targetDir(name + '-target', docs => {
      docs.stat_descriptions.scopes.stat_descriptions = {
        lookup_values: { specific_skill: { 245: 'Example', 246: 'Different', 247: 'Unreviewed' } },
        descriptors: {
          'unique_jewel_specific_skill_level_+_level': {
            branches: [{ template: '+{0} to Level of all {1} Skills', lookups: [null, handler] }],
          },
        },
      };
    }),
    curation: write(name + '.json', json({
      ...curation, base_names: { ...batch, rows: { [gem]: ['Example', '技能示例'] } },
      display_labels: { ...batch, rows: {}, literals: {}, specific_skills: { 245: gem, 246: gem }, ...edits },
    })),
  }, out(name));
  const built = await build('eligible');
  for (const [locale, text] of [['zh-CN', '所有技能示例技能等级 +'], ['zh-TW', '所有技能範例技能等級 +']]) {
    const sidecar = readMember(archiveOf(built), locale + '/display_texts');
    for (const roll of ['1', '2', '3', '(1-2)', '(1-3)']) {
      const line = '+' + roll + ' to Level of all Example Skills';
      assert.equal(sidecar.entries[line], text + roll);
      assert.equal(sidecar.origins.entries[line], 'agent');
    }
    assert.equal(sidecar.entries['+1 to Level of all Different Skills'], undefined);
    assert.equal(sidecar.entries['+1 to Level of all Unreviewed Skills'], undefined);
    assert.equal(sidecar.entries['+4 to Level of all Example Skills'], undefined);
  }
  const unrelated = await build('unrelated', {}, 'other');
  assert.equal(readMember(archiveOf(unrelated), 'zh-CN/display_texts').entries['+1 to Level of all Example Skills'], undefined);
  const staleSha = '0'.repeat(64);
  await assert.rejects(
    build('stale', { facts_sha256: staleSha }),
    new RegExp(`display_labels: pinned facts_sha256 ${staleSha} \\(patch ${TARGET.game_patch}\\).*${request.facts.sha256}`, 'u'),
  );
  assert.equal(fs.existsSync(out('stale')), false);
  await assert.rejects(build('invalid-lookup', { specific_skills: { 0: gem } }), /specific_skills/u);
});

test('class and standalone labels require the reviewed capture and never replace the other realm', async t => {
  const { request, out, write } = fixture(t, {
    Characters: { Hero: ['Duelist', '決鬥者'] }, Ascendancy: { Duelist1: ['Master at Arms', '萬兵之主'] },
    BaseItemTypes: {}, PassiveSkills: {},
  });
  const batch = {
    game_patch: TARGET.game_patch, facts_sha256: request.facts.sha256, sources: ['synthetic'],
    origin: 'agent', author: 'test', basis: 'official-terms', note: 'fixture', status: 'reviewed',
    review: { by: 'test', note: 'fixture' },
    rows: { 'Characters.Name': { Hero: ['Former name', '错名'] }, 'Ascendancy.Name': {
      Duelist1: ['Master at Arms', '武器大师'], Duelist2: ['Unused', '未启用'],
    } },
    literals: { 'Grants Skill': ['获得技能', '獲得技能'], 'Old item': [null, '舊物品'] },
  };
  const build = (name, edits = {}) => buildFactsLocale({ ...request,
    curation: write(name + '.json', json({ ...curation, display_labels: { ...batch, ...edits } })) }, out(name));
  const built = await build('names');
  const cn = readMember(archiveOf(built), 'zh-CN/display_texts');
  const tw = readMember(archiveOf(built), 'zh-TW/display_texts');
  assert.deepEqual(cn.scopes['Ascendancy.Name'], { Duelist1: ['Master at Arms', '武器大师'] });
  assert.equal(cn.scopes['Characters.Name']?.Hero, undefined);
  assert.equal(tw.scopes['Ascendancy.Name'].Duelist1[1], '萬兵之主');
  assert.equal(cn.entries['Grants Skill'], '获得技能');
  assert.equal(cn.entries['Old item'], undefined);
  assert.equal(tw.origins.entries['Old item'], 'agent');
  const staleSha = '0'.repeat(64);
  await assert.rejects(
    build('changed', { facts_sha256: staleSha }),
    new RegExp(`display_labels: pinned facts_sha256 ${staleSha} \\(patch ${TARGET.game_patch}\\).*${request.facts.sha256}`, 'u'),
  );
  assert.equal(fs.existsSync(out('changed')), false);
  for (const [name, edits] of [
    ['older-patch', { game_patch: '9.9', facts_sha256: staleSha }],
    ['future-patch', { game_patch: '10.0', facts_sha256: staleSha }],
    ['draft-stale', { status: 'draft', review: null, facts_sha256: staleSha }],
  ]) {
    assert.equal(cnEvidence(await build(name, edits)).supplemented_display_labels, undefined);
  }
  await assert.rejects(build('invalid', { literals: { Item: ['{0}', null] } }), /invalid literal/u);
});

test('only reviewed, exact English gem supplements reach display-only scopes, with provenance', async t => {
  const id = 'Metadata/Items/Gems/SkillGemExample';
  const { request, out, write, chinaText } = fixture(t, {
    Characters: {}, Ascendancy: {}, PassiveSkills: {}, BaseItemTypes: { [id]: ['Example', 'Example'] },
  });
  const batch = {
    game_patch: TARGET.game_patch, facts_sha256: request.facts.sha256, sources: ['synthetic'],
    origin: 'agent', author: 'test', basis: 'official-terms', note: 'fixture', status: 'reviewed',
    review: { by: 'test', note: 'fixture' },
    commands: { BoltVariant: ['Bolt', '命令落雷'] },
    rows: {
      'BaseItemTypes.Name': { [id]: ['Example', '示例', '範例'] },
      [ACTIVE]: { Bolt: ['Bolt', '闪电补译', '閃電補譯'] },
      [SUPPORT]: {
        Fire: ['[Fire|Fire] support ', '错版', '錯版'],
        Broken: ['[Ring|Ring] support', '戒指辅助', '戒指輔助'],
      },
    },
  };
  const build = (name, edits = {}) => buildFactsLocale({ ...request, china_text: [chinaText(name)],
    curation: write(name + '.json', json({ ...curation, gem_text: { ...batch, ...edits } })) }, out(name));
  const built = await build('gem-preview');
  for (const [lang, word] of [['zh-CN', '示例'], ['zh-TW', '範例']]) {
    const sidecar = readMember(archiveOf(built), lang + '/display_texts');
    assert.deepEqual(sidecar.scopes['PoBR.BaseItemTypes.Name'][id], ['Example', word]);
    assert.deepEqual(sidecar.scopes['PoBR.Command.ShortDescription'].BoltVariant,
      ['Command a bolt', lang === 'zh-TW' ? '號令落雷' : '命令落雷']);
    assert.equal(sidecar.scopes['BaseItemTypes.Name']?.[id], undefined);
    assert.equal(sidecar.entries.Example, undefined);
    assert.equal(sidecar.scopes['PoBR.' + ACTIVE], undefined);
    assert.equal(sidecar.scopes['PoBR.' + SUPPORT].Fire, undefined);
    assert.equal(sidecar.origins.scopes['PoBR.' + SUPPORT].Broken, 'agent');
    assert.deepEqual(built.receipt.rebuilt['i18n/' + lang + '/display_texts.json'].supplemented_gem_text[SUPPORT], ['Broken']);
  }
  for (const [name, edits] of [['unreviewed', { status: 'draft', review: null }], ['future', { game_patch: '10.0' }]]) {
    assert.equal(cnEvidence(await build(name, edits)).supplemented_gem_text, undefined);
  }
  await assert.rejects(build('malformed', { rows: { [ACTIVE]: { Bolt: ['Bolt', '[缺失', '閃電'] } } }), /invalid display text/u);
  const staleSha = '0'.repeat(64);
  await assert.rejects(
    build('new-capture', { facts_sha256: staleSha }),
    new RegExp(`gem_text\\.commands: pinned facts_sha256 ${staleSha} \\(patch ${TARGET.game_patch}\\).*${request.facts.sha256}`, 'u'),
  );
  assert.equal(fs.existsSync(out('new-capture')), false);
  const olderPatch = await build('older-patch', { game_patch: '9.9', facts_sha256: staleSha });
  assert.equal(cnEvidence(olderPatch).supplemented_gem_text['Command.ShortDescription'], undefined);
  assert.deepEqual(cnEvidence(olderPatch).supplemented_gem_text[SUPPORT], ['Broken']);
  await assert.rejects(build('bad-link', { commands: { BoltVariant: ['Absent', '无效'] } }), /missing ShortDescription/u);
});

test('stale capture-pinned batches report every mismatched batch and write no output', async t => {
  const { request, out, write } = fixture(t, {
    Characters: { Hero: ['Duelist', '決鬥者'] }, Ascendancy: {}, PassiveSkills: {}, BaseItemTypes: {},
  });
  const staleA = '1'.repeat(64), staleB = '2'.repeat(64);
  const baseBatch = {
    game_patch: TARGET.game_patch, sources: ['synthetic'], origin: 'agent', author: 'test',
    basis: 'official-terms', note: 'fixture', status: 'reviewed', review: { by: 'test', note: 'fixture' },
  };
  const bothStale = {
    ...curation,
    gem_text: {
      ...baseBatch, facts_sha256: staleA,
      commands: { BoltVariant: ['Bolt', '命令落雷'] },
      rows: { [ACTIVE]: { Bolt: ['Bolt', '闪电补译', '閃電補譯'] } },
    },
    display_labels: {
      ...baseBatch, facts_sha256: staleB,
      rows: { 'Characters.Name': { Hero: ['Duelist', '决斗者'] } },
      literals: { 'Grants Skill': ['获得技能', '獲得技能'] },
    },
  };
  await assert.rejects(
    buildFactsLocale({ ...request, curation: write('both-stale.json', json(bothStale)) }, out('both-stale')),
    error => {
      assert.match(error.message, new RegExp(`gem_text\\.commands: pinned facts_sha256 ${staleA} \\(patch ${TARGET.game_patch}\\).*${request.facts.sha256}`, 'u'));
      assert.match(error.message, new RegExp(`display_labels: pinned facts_sha256 ${staleB} \\(patch ${TARGET.game_patch}\\).*${request.facts.sha256}`, 'u'));
      return true;
    },
  );
  assert.equal(fs.existsSync(out('both-stale')), false);
});

test('a current untranslated catalog row leaves room for a reviewed name', () => {
  const id = 'Metadata/Items/Gems/SkillGemExample', english = 'Example';
  const target = { manifestPin: { sha256: 'a'.repeat(64) }, targets: new Map([[CLASS, new Map()], [MONSTER, new Map()]]) };
  const record = { table: 'BaseItemTypes', field: 'Name', id, english,
    templates: { english: { syntax_valid: true, placeholders: [], hash_slots: 0 } } };
  const catalog = {
    catalog: { ...TARGET, locale: 'zh-CN', records: [record] },
    manifest: { files: { 'catalog.json': { sha256: 'b'.repeat(64) } } },
    lookup: () => ({ status: 'untranslated' }),
  };
  const names = { ...curation, base_names: {
    game_patch: TARGET.game_patch, facts_sha256: 'c'.repeat(64), sources: ['synthetic'],
    origin: 'agent', author: 'test', basis: 'official-terms', note: 'fixture', status: 'reviewed',
    review: { by: 'test', note: 'fixture' }, rows: { [id]: [english, '示例'] },
  } };
  const get = () => projectChinaDisplay(TARGET, target, [], catalog, { names, baseNames: new Map([[id, english]]) })
    .projected.sidecar.scopes['BaseItemTypes.Name'][id];
  assert.deepEqual(get(), [english, '示例']);
  catalog.lookup = () => ({ status: 'translated', text: '已有译名' });
  assert.deepEqual(get(), [english, '已有译名']);
});

test('facts locale uses target templates and stat IDs for new entries from China CSD', async t => {
  const { request, base, chinaText, targetDir, out } = fixture(t);
  const withChina = { ...request, china_text: [chinaText('china')] };
  const first = await buildFactsLocale(withChina, out('first'));
  const archive = archiveOf(first);
  assert.deepEqual(readMember(archive, 'zh-CN/stat_lines'), [{ src: '火焰抗性 {0:+d}%', en: FIRE }, ...base].sort((a, b) => a.src > b.src ? 1 : -1));
  const official = readMember(archive, 'zh-CN/_meta').official;
  assert.equal(official.sources[0].realm, 'china');
  assert.equal(official.sources[0].source_identity.game_patch, '9.9');
  assert.equal(official.counts.added, 1);
  assert.equal(official.counts.skipped_other_stats, 1);
  assert.deepEqual(readMember(archive, 'zh-CN/display_texts').scopes[ACTIVE], { Bolt: ['Bolt', '闪电'] });
  assert.equal(cnEvidence(first).item_classes_source.reason, 'china-text-missing-ItemClasses-table-and-no-catalog');

  const changedTarget = targetDir('different-stats', docs => {
    const { descriptors } = docs.stat_descriptions.scopes.global;
    delete descriptors.fire_resistance;
    descriptors.wrong_stat.member_stats = ['first', 'second'];
  });
  const second = await buildFactsLocale({ ...withChina, target: changedTarget }, out('second'));
  const updated = readMember(archiveOf(second), 'zh-CN/stat_lines');
  assert.equal(updated.some(row => row.en === FIRE), false);
  assert.ok(updated.some(row => row.en === DAMAGE && row.src === '每 2 秒附加 {1:d} 至 {0:d} 伤害'));
});

test('facts locale emits both languages without China input and uses the whole official class table when present', async t => {
  const { request, base, chinaText, out } = fixture(t);
  const none = await buildFactsLocale(request, out('none'));
  const absent = archiveOf(none);
  assert.equal(absent.size, 15);
  assert.deepEqual(readMember(absent, 'zh-CN/stat_lines'), base);
  assert.equal(readMember(absent, 'zh-CN/_meta').official, undefined);
  const zhCN = readMember(absent, 'zh-CN/display_texts');
  assert.deepEqual(zhCN.scopes[ACTIVE], {});
  assert.equal(zhCN.scopes[CLASS], undefined);
  assert.equal(cnEvidence(none).status, 'no-eligible-china-text');

  const china = chinaText('classes', { Ring: ['Ring', '圆环'], Belt: ['Belt ', '旧腰带'] });
  const official = await buildFactsLocale({ ...request, china_text: [china] }, out('official'));
  assert.deepEqual(readMember(archiveOf(official), 'zh-CN/display_texts').scopes[CLASS], { Ring: ['Ring', '圆环'] });
  assert.deepEqual(cnEvidence(official).item_classes_source, { kind: 'china-text-official-tables', adopted: 1, missing: 1 });
  assert.deepEqual(cnEvidence(official).official_tables.target_rejected[CLASS], [{ id: 'Belt', source: 0, reason: 'english-differs' }]);
  const twPath = `data/${TARGET.game_patch}/i18n/zh-TW/display_texts.json`;
  assert.deepEqual(absent.get(twPath).raw, archiveOf(official).get(twPath).raw);
});

// Exercise the ownership decision with an already loaded synthetic catalog. The archive and frozen
// lookup are exercised separately by the native catalog tests and the pinned real candidate build.
test('China class-table ownership blocks the catalog per-ID fallback even when all official rows fail', () => {
  const classes = new Map([['Ring', 'Ring'], ['Belt', 'Belt'], ['Changed', 'New Name ']]);
  const target = { manifestPin: { sha256: 'a'.repeat(64) }, targets: new Map([[CLASS, classes], [MONSTER, new Map()]]) };
  const records = [['Ring', 'Ring', '目录戒指'], ['Belt', 'Belt', '目录腰带'], ['Changed', 'New Name', '旧名']]
    .map(([id, english, localized]) => ({ table: 'ItemClasses', field: 'Name', id, english, localized,
      templates: { english: { syntax_valid: true, placeholders: [], hash_slots: 0 } } }));
  const catalog = {
    catalog: { game_patch: '9.8', realm: TARGET.realm, locale: 'zh-CN', records },
    manifest: { files: { 'catalog.json': { sha256: 'b'.repeat(64) } } },
    lookup: ({ id }) => ({ status: 'translated', text: records.find(record => id === record.id).localized }),
  };
  const source = { localized: { source_identity: { game_patch: '9.9' } } };
  const project = scopes => projectChinaDisplay(TARGET, target, [{ tables: { source, scopes } }], catalog, {});
  const fallback = project(new Map());
  assert.equal(fallback.hasItemClasses, false);
  assert.deepEqual(fallback.projected.sidecar.scopes[CLASS], { Ring: ['Ring', '目录戒指'], Belt: ['Belt', '目录腰带'] });
  const official = localized => project(new Map([[CLASS, {
    english: new Map([['Ring', 'Ring'], ['Belt', 'Belt ']]), localized: new Map([['Ring', localized], ['Belt', '旧腰带']]),
  }]]));
  const adopted = official('官方戒指');
  assert.equal(adopted.hasItemClasses, true);
  assert.deepEqual(adopted.projected.sidecar.scopes[CLASS], { Ring: ['Ring', '官方戒指'] });
  const rejected = official('[Ring|戒指');
  assert.equal(rejected.hasItemClasses, true);
  assert.deepEqual(rejected.projected.sidecar.scopes[CLASS], {});
  assert.equal(rejected.projected.sidecar.entries.Ring, '目录戒指');
  assert.deepEqual(rejected.paired.decisions[CLASS].rejected.filter(row => row.id !== 'Changed'), [
    { id: 'Ring', source: 0, reason: 'broken-markup' }, { id: 'Belt', source: 0, reason: 'english-differs' },
  ]);
});

test('facts locale refuses incorrect input pins and missing or substituted static members before writing', async t => {
  const { request, out, targetDir } = fixture(t);
  const words = 'i18n/zh-CN/words.json';
  const { [words]: removed, ...missing } = request.static_members;
  const badSha = '0'.repeat(64);
  for (const [name, edit, message] of [
    ['missing-members', { static_members: missing }, /missing: i18n\/zh-CN\/words\.json/u],
    ['substituted-member', { static_members: { ...missing, 'i18n/zh-TW/words.json': removed } },
      /missing: i18n\/zh-CN\/words\.json.*unexpected: i18n\/zh-TW\/words\.json/u],
    ['rebuilt-member', { static_members: { ...request.static_members, 'i18n/zh-CN/_meta.json': removed } }, /unexpected: i18n\/zh-CN\/_meta\.json/u],
    ['missing-member-pin', { static_members: { ...request.static_members, [words]: { file: removed.file } } }, /static_members.*expected \{bytes, sha256\}/u],
    ['wrong-member-pin', { static_members: { ...request.static_members, [words]: { ...removed, sha256: badSha } } }, /static_members.*differs from its pin/u],
    ['wrong-facts-pin', { facts: { ...request.facts, sha256: badSha } }, /SHA256 mismatch/u],
    ['missing-target-pin', { target: { dir: request.target.dir } }, /target: expected/u],
    ['wrong-target-pin', { target: { ...request.target, manifest: { ...request.target.manifest, sha256: badSha } } }, /target\.manifest.*differs from its pin/u],
    ['wrong-facts-binding', { target: targetDir('wrong-facts', docs => { docs.stat_descriptions._meta.facts_manifest_sha256 = badSha; }) },
      /stat_descriptions\.json facts_manifest_sha256 differs/u],
  ]) {
    await assert.rejects(buildFactsLocale({ ...request, ...edit }, out(name)), message);
    assert.equal(fs.existsSync(out(name)), false);
  }
});
