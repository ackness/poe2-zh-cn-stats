import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { entryId, statTemplates, templateProblem, validateSupplements } from '../../src/pobr/display-supplements.mjs';
import { createSupplementLines, supplementLines } from '../../src/pobr/supplement-lines.mjs';
import { storedZip } from '../../src/release/stored-zip.mjs';
import { officialLayer } from '../../src/pobr/official-lines.mjs';
import { historicalBlob } from '../release/historical-fixture.mjs';
import { chinaPackage } from './official-fixture.mjs';

const TARGET = { game: 'poe2', game_patch: '9.9', realm: 'international', locale: 'zh-CN' };
const GAME = { sha256: 'c'.repeat(64), stat_descriptions_sha256: 'd'.repeat(64) };
const BASED_ON = { game_patch: '9.9', game_package: { repository: 'ackness/repoe', tag: 'game/9.9-1', sha256: GAME.sha256 },
  stat_descriptions_sha256: GAME.stat_descriptions_sha256 };
const REVIEW = { by: 'claude-opus-5-5', note: 'Checked against the official terms' };
const DESCRIPTIONS = { scopes: {
  stat_descriptions: {
    descriptors: {
      fire_per_block: { member_stats: ['fire_per_block'], branches: [{ template: 'Gain {0}% of damage as Fire per 2% Block' }] },
      life: { branches: [{ template: '{0}% increased maximum Life' }, { template: '{0}% reduced maximum Life' }] },
    },
    compound: { added_min: { member_stats: ['added_min', 'added_max'], template: 'Adds {0} to {1} Fire Damage' } },
  },
  passive_skill_stat_descriptions: { descriptors: { life: { branches: [{ template: '{0}% increased maximum Life' }] } } },
} };
const TEMPLATES = statTemplates(DESCRIPTIONS);
const BASE = [
  { src: 'Bonded: 生命提高 10%', en: 'Bonded: 10% increased Life' },
  { src: '生命上限提高 {0}%', en: '{0}% increased maximum Life' },
  { src: '纽带：{0}', en: 'Bonded: {0}' },
  { src: '献祭 {0}%\\完全献祭', en: 'Sacrifice {0}%\nFully made' },
];

const entry = (english, stats, text, extra = {}) => {
  const identity = { game: 'poe2', realm: 'international', locale: 'zh-CN', kind: 'stat-line', english, stats };
  return { entry_id: entryId(identity), identity, ids: null, based_on: BASED_ON, text, origin: 'agent', basis: 'official-terms',
    author: 'claude-haiku-4-5', note: '术语取自官方', status: 'reviewed', review: REVIEW, ...extra };
};
const correction = (id, rows, extra = {}) => ({ correction_id: id, locale: 'zh-CN', member: 'stat_lines.json', rows,
  origin: 'agent', basis: 'official-terms', author: 'claude-opus-5-5', note: '前缀改为官方译法', evidence: ['trade-cn 208/208'],
  status: 'reviewed', review: REVIEW, ...extra });
const doc = (entries = [], corrections = []) => ({ schema: 'poe2-display-supplements/v1', entries, corrections });
const run = (entries, corrections, base = BASE) => supplementLines(structuredClone(base), doc(entries, corrections), TEMPLATES, TARGET, GAME);

test('statTemplates maps every English template of every scope to its sorted stat ids', () => {
  assert.deepEqual(TEMPLATES.get('{0}% increased maximum Life'), ['life']);
  assert.deepEqual(TEMPLATES.get('Adds {0} to {1} Fire Damage'), ['added_max', 'added_min']);
  assert.equal(TEMPLATES.size, 4);
});

test('reviewed corrections replace exact base pairs and mark them; other states leave the base alone', () => {
  const bonded = correction('bonded-prefix-official', [
    { from: BASE[0], to: { src: '羁绊： 生命提高 10%', en: BASE[0].en } },
    { from: BASE[2], to: { src: '羁绊： {0}', en: BASE[2].en } },
    { from: { src: 'Bonded: 已不存在', en: 'Bonded: Gone' }, to: { src: '羁绊： 已不存在', en: 'Bonded: Gone' } },
  ]);
  const slash = correction('literal-backslash-line-break', [{ from: BASE[3], to: { src: '献祭 {0}%\n完全献祭', en: BASE[3].en } }],
    { basis: 'official-typo-format-fix' });
  const result = run([], [bonded, slash]);
  assert.deepEqual(result.lines, [
    { src: '献祭 {0}%\n完全献祭', en: 'Sacrifice {0}%\nFully made', origin: 'agent' },
    { src: '生命上限提高 {0}%', en: '{0}% increased maximum Life' },
    { src: '羁绊： {0}', en: 'Bonded: {0}', origin: 'agent' },
    { src: '羁绊： 生命提高 10%', en: 'Bonded: 10% increased Life', origin: 'agent' },
  ]);
  assert.deepEqual(result.corrections.map(row => row.decision), ['applied', 'applied', 'retired', 'applied']);
  assert.deepEqual(result.counts.with_origin, { agent: 3 });
  // Re-applied over its own output: the corrected pair is already there.
  const again = supplementLines(result.lines.map(({ origin, ...row }) => row), doc([], [bonded]), TEMPLATES, TARGET, GAME);
  assert.deepEqual(again.corrections.map(row => row.decision), ['already-in-base', 'already-in-base', 'retired']);
  // The base changed the text itself: the base wins.
  const changed = run([], [bonded], [{ src: '其他译文', en: BASE[0].en }]);
  assert.equal(changed.corrections[0].decision, 'superseded');
  assert.deepEqual(run([], [{ ...bonded, status: 'draft', review: null }]).lines, BASE.slice().sort((a, b) =>
    a.src < b.src ? -1 : a.src > b.src ? 1 : 0));
  assert.equal(run([], [{ ...slash, locale: 'zh-TW' }]).corrections[0].decision, 'other-locale');
});

test('reviewed entries append {src, en, origin} only for current templates the base lacks', () => {
  const fire = entry('Gain {0}% of damage as Fire per 2% Block', ['fire_per_block'], '每 2% 格挡获得 {0}% 的火焰伤害');
  const life = entry('{0}% increased maximum Life', ['life'], '最大生命提高 {0}%');
  const stale = entry('Gain {0}% of damage as Cold per 2% Block', ['cold_per_block'], '每 2% 格挡获得 {0}% 的冰霜伤害');
  const otherStats = entry('Adds {0} to {1} Fire Damage', ['added_min'], '附加 {0} - {1} 火焰伤害');
  const draft = entry('{0}% reduced maximum Life', ['life'], '最大生命降低 {0}%', { status: 'draft', review: null });
  const human = entry('Adds {0} to {1} Fire Damage', ['added_max', 'added_min'], '附加 {0} - {1} 基础火焰伤害',
    { origin: 'human', author: 'ackness', based_on: { ...BASED_ON, stat_descriptions_sha256: 'e'.repeat(64) } });
  const result = run([fire, life, stale, otherStats, draft, human], []);
  assert.deepEqual(result.entries.map(row => row.lifecycle), ['supplemented', 'official', 'retired', 'retired', 'draft', 'supplemented']);
  assert.deepEqual(result.entries[1].base, ['生命上限提高 {0}%']);
  assert.equal(result.entries[1].supplement_differs, true);
  assert.equal(result.entries[5].needs_review, 'based_on differs from the pinned game package');
  assert.deepEqual(result.lines.filter(row => row.origin), [
    { src: '每 2% 格挡获得 {0}% 的火焰伤害', en: fire.identity.english, origin: 'agent' },
    { src: '附加 {0} - {1} 基础火焰伤害', en: human.identity.english, origin: 'human' },
  ]);
  assert.equal(result.lines.length, BASE.length + 2);
  assert.throws(() => run([fire, entry(fire.identity.english, ['fire_per_block'], '每 2% 格挡获得 {0}% 火焰伤害',
    { identity: { ...fire.identity }, entry_id: fire.entry_id })], []), /duplicate entry_id/);
});

test('a correction of the English gives way to a base row for that English; an entry our correction covers is not shipped', () => {
  const life = '{0}% increased maximum Life';
  const rename = correction('life-template', [{ from: { src: '纽带：{0}', en: 'Bonded: {0}' }, to: { src: '羁绊： {0}', en: 'Bonded {0}' } }]);
  // The base has no row for the new English: the correction applies.
  assert.equal(run([], [rename]).corrections[0].decision, 'applied');
  // The base already has the corrected English: superseded, never a second row for that English.
  const base = [...BASE, { src: '羁绊 {0}', en: 'Bonded {0}' }];
  const result = run([], [rename], base);
  assert.equal(result.corrections[0].decision, 'superseded');
  assert.equal(result.lines.filter(row => row.en === 'Bonded {0}').length, 1);
  assert.equal(result.lines.some(row => row.origin), false);
  // An entry for English one of our corrections supplies is covered by it, not shipped beside it.
  const templates = new Map([...TEMPLATES, ['Bonded {0}', ['bonded']]]);
  const covered = supplementLines(structuredClone(BASE), doc([entry('Bonded {0}', ['bonded'], '羁绊：{0}')], [rename]), templates, TARGET, GAME);
  assert.deepEqual(covered.entries.map(row => [row.lifecycle, row.supplement_differs, row.correction]),
    [['covered-by-correction', true, ['羁绊： {0}']]]);
  assert.equal(covered.lines.filter(row => row.en === 'Bonded {0}').length, 1);
  assert.equal(run([entry(life, ['life'], '最大生命提高 {0}%')], []).entries[0].lifecycle, 'official');
  // An output of this producer is not a base.
  assert.throws(() => run([], [rename], result.lines.concat({ src: '甲', en: 'A', origin: 'agent' })), /without origin/);
});

test('over an official layer: an entry it supplies is official, a correction of its English is superseded-by-official', () => {
  const life = '{0}% increased maximum Life';
  const official = { texts: new Map([[life, new Set(['最大生命提高 {0}%'])], ['Sacrifice {0}%\nFully made', new Set(['献祭 {0}%\\完全献祭'])]]),
    stats: new Map([[life, new Set(['life'])], ['Sacrifice {0}%\nFully made', new Set(['x'])]]), incomplete: new Set() };
  const layer = officialLayer(structuredClone(BASE), [official], TEMPLATES);
  // The China text revises the base row; the official layer adds no origin.
  assert.deepEqual(layer.lines.filter(row => row.en === life), [{ src: '最大生命提高 {0}%', en: life }]);
  const ours = correction('life-terms', [{ from: { src: '最大生命提高 {0}%', en: life }, to: { src: '生命上限提高 {0}%', en: life } }]);
  // A format-only repair of official text still applies over it (the China client has the stray backslash too).
  const slash = correction('literal-backslash-line-break', [{ from: BASE[3], to: { src: '献祭 {0}%\n完全献祭', en: BASE[3].en } }],
    { basis: 'official-typo-format-fix' });
  // A composite the CSD does not have as English (ClientStrings prefix + CSD remainder) still applies.
  const bonded = correction('bonded-prefix-official', [{ from: BASE[0], to: { src: '羁绊： 生命提高 10%', en: BASE[0].en } }]);
  const entryLife = entry(life, ['life'], '最大生命提高 {0}%');
  const result = supplementLines(layer.lines, doc([entryLife], [ours, slash, bonded]), TEMPLATES, TARGET, GAME, layer.english);
  assert.deepEqual(result.corrections.map(row => [row.correction_id, row.decision]),
    [['life-terms', 'superseded-by-official'], ['literal-backslash-line-break', 'applied'], ['bonded-prefix-official', 'applied']]);
  assert.deepEqual(result.lines.filter(row => row.en === life), [{ src: '最大生命提高 {0}%', en: life }]);
  // The supplement equal to official text is kept in curation and never shipped.
  assert.deepEqual(result.entries.map(row => [row.lifecycle, row.supplement_differs]), [['official', false]]);
  assert.deepEqual(result.counts.with_origin, { agent: 2 });
  // Without the official set the same correction applies (the historical base alone does not supersede it).
  assert.equal(supplementLines(layer.lines, doc([], [ours]), TEMPLATES, TARGET, GAME).corrections[0].decision, 'applied');
  // A correction whose corrected pair official text already has is already-in-base, not superseded.
  const same = correction('same', [{ from: { src: '旧', en: life }, to: { src: '最大生命提高 {0}%', en: life } }]);
  assert.equal(supplementLines(layer.lines, doc([], [same]), TEMPLATES, TARGET, GAME, layer.english).corrections[0].decision, 'already-in-base');
  // A revised-partial English whose official rows hold both sides of a correction: nothing is
  // applied and no official row is replaced by ours (this used to throw "already has the corrected pair").
  const both = { ...official, texts: new Map([[life, new Set(['生命上限提高 {0}%', '最大生命提高 {0}%'])]]), stats: new Map([[life, new Set(['life'])]]) };
  const partial = officialLayer(structuredClone(BASE), [both], TEMPLATES);
  assert.equal(partial.decisions.find(row => row.english === life).decision, 'revised-partial');
  const over = supplementLines(partial.lines, doc([], [ours]), TEMPLATES, TARGET, GAME, partial.english);
  assert.equal(over.corrections[0].decision, 'already-in-base');
  assert.deepEqual(over.lines.filter(row => row.en === life), [{ src: '最大生命提高 {0}%', en: life }, { src: '生命上限提高 {0}%', en: life }]
    .sort((a, b) => a.src < b.src ? -1 : 1));
});

test('an empty document reproduces the base exactly', () => {
  const sorted = BASE.slice().sort((a, b) => a.src < b.src ? -1 : a.src > b.src ? 1 : a.en < b.en ? -1 : 1);
  assert.deepEqual(run([], [], sorted).lines, sorted);
});

test('the file schema and the template form are validated', () => {
  const good = entry('{0}% reduced maximum Life', ['life'], '最大生命降低 {0}%');
  assert.doesNotThrow(() => validateSupplements(doc([good])));
  const bad = (change, pattern) => assert.throws(() => validateSupplements(doc([{ ...good, ...change }])), pattern);
  bad({ entry_id: '0'.repeat(64) }, /entry_id/);
  bad({ origin: 'official' }, /origin must be agent or human/);
  bad({ status: 'reviewed', review: null }, /review/);
  bad({ review: { by: '', note: 'x' } }, /names its reviewer/);
  bad({ status: 'draft' }, /a draft has review null/);
  bad({ basis: 'guess' }, /basis/);
  bad({ text: '最大生命降低 {1}%' }, /placeholder-mismatch/);
  bad({ extra: 1 }, /fields must be/);
  bad({ ids: ['x'] }, /ids null/);
  assert.doesNotThrow(() => validateSupplements(doc([{ ...good, text: null, status: 'draft', review: null, confidence: 'low' }])));
  assert.throws(() => validateSupplements(doc([], [correction('x', [{ from: BASE[3], to: BASE[3] }])])), /same pair/);
  assert.throws(() => validateSupplements(doc([], [correction('x', [{ from: BASE[3], to: { ...BASE[3], src: '献祭 {0}%\\完全' } }])])),
    /stray-whitespace-or-backslash/);
  assert.throws(() => validateSupplements(doc([], [correction('x', []), correction('y', [])])), /rows lists/);
  // A format-only fix of official text: a backslash becomes a line break and nothing else changes.
  const typo = rows => doc([], [correction('x', rows, { basis: 'official-typo-format-fix' })]);
  assert.doesNotThrow(() => validateSupplements(typo([{ from: BASE[3], to: { ...BASE[3], src: '献祭 {0}%\n完全献祭' } }])));
  assert.throws(() => validateSupplements(typo([{ from: BASE[3], to: { ...BASE[3], src: '献祭 {0}%\n完全献祭了' } }])), /byte-identical/);
  assert.throws(() => validateSupplements(typo([{ from: BASE[0], to: { ...BASE[0], src: '羁绊： 生命提高 10%' } }])), /byte-identical/);
  // A non-template shadow fix keeps src byte-identical and only redirects a non-template en to a target template.
  const shadow = rows => doc([], [correction('s', rows, { basis: 'non-template-shadow-fix' })]);
  assert.doesNotThrow(() => validateSupplements(shadow([{ from: { src: '免疫诅咒', en: 'Curse Immune' }, to: { src: '免疫诅咒', en: 'Immune to Curses' } }])));
  assert.throws(() => validateSupplements(shadow([{ from: { src: '免疫诅咒', en: 'Curse Immune' }, to: { src: '对诅咒免疫', en: 'Immune to Curses' } }])), /keeps src byte-identical/);
  assert.throws(() => validateSupplements({ ...doc(), extra: [] }), /fields must be/);
  assert.equal(templateProblem('{0:+d} to Strength', '{0:+d} 力量'), null);
  assert.equal(templateProblem('{0:+d} to Strength', '{0} 力量'), 'placeholder-mismatch');
  assert.equal(templateProblem('Skills fire {1} additional Projectiles', '技能额外发射 {1} 个投射物'), null);
  assert.equal(templateProblem('per 2% Block', '每 1% 格挡'), 'literal-number-mismatch');
  assert.equal(templateProblem('A\nB', 'A 乙'), 'line-count-mismatch');
});

function files(t) {
  const cache = fileURLToPath(new URL('../../.cache/', import.meta.url));
  fs.mkdirSync(cache, { recursive: true });
  const root = fs.mkdtempSync(path.join(cache, 'supplement-lines-test-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const write = (name, raw) => {
    fs.writeFileSync(path.join(root, name), raw);
    return { file: path.join(root, name), bytes: Buffer.byteLength(raw), sha256: createHash('sha256').update(raw).digest('hex') };
  };
  return { root, write };
}

test('createSupplementLines reads pinned inputs and writes stat_lines.json, _meta.json and a receipt', async t => {
  const { root, write } = files(t);
  const sorted = BASE.slice().sort((a, b) => a.src < b.src ? -1 : 1);
  const zip = storedZip({ 'data/9.9/overlay/stat_descriptions.json': Buffer.from(JSON.stringify(DESCRIPTIONS)), 'manifest.json': Buffer.from('{}') });
  const descriptionsSha = createHash('sha256').update(JSON.stringify(DESCRIPTIONS)).digest('hex');
  const fire = entry('Gain {0}% of damage as Fire per 2% Block', ['fire_per_block'], '每 2% 格挡获得 {0}% 的火焰伤害');
  const request = {
    schema: 'pobr-supplement-lines-request/v1', target: TARGET,
    base: write('stat_lines.json', JSON.stringify(sorted, null, 2) + '\n'),
    meta: write('_meta.json', JSON.stringify({ source: 'x', counts: { stat_lines: 4 } }, null, 2) + '\n'),
    game_package: { ...write('pobr-game-9.9.zip', zip), repository: 'ackness/repoe', tag: 'game/9.9-1', asset: 'pobr-game-9.9.zip' },
    edits: write('display-supplements.json', JSON.stringify(doc([fire], [correction('bonded-prefix-official',
      [{ from: BASE[0], to: { src: '羁绊： 生命提高 10%', en: BASE[0].en } }])]), null, 2) + '\n'),
  };
  const out = path.join(root, 'out');
  const receipt = await createSupplementLines(request, out);
  assert.deepEqual(fs.readdirSync(out).sort(), ['_meta.json', 'receipt.json', 'stat_lines.json']);
  const lines = JSON.parse(fs.readFileSync(path.join(out, 'stat_lines.json')));
  assert.equal(lines.length, 5);
  assert.deepEqual(lines.filter(row => row.origin).map(row => row.en), ['Gain {0}% of damage as Fire per 2% Block', 'Bonded: 10% increased Life']);
  const meta = JSON.parse(fs.readFileSync(path.join(out, '_meta.json')));
  assert.deepEqual(Object.keys(meta), ['source', 'counts', 'supplements']);
  assert.deepEqual(meta.supplements.edits, { bytes: request.edits.bytes, sha256: request.edits.sha256 });
  assert.equal(meta.supplements.game_package.stat_descriptions_sha256, descriptionsSha);
  assert.deepEqual(meta.supplements.stat_lines, { corrected: [{ correction_id: 'bonded-prefix-official', rows: 1 }], supplemented: 1,
    with_origin: { agent: 2 } });
  assert.equal(JSON.stringify(meta.supplements).includes('implementation'), false);
  assert.equal(receipt.entries[0].needs_review, 'based_on differs from the pinned game package');
  assert.equal(receipt.adoption, 'not-adopted');
  await assert.rejects(createSupplementLines(request, out), /fresh repository cache candidate/);
  await assert.rejects(createSupplementLines({ ...request, edits: { ...request.edits, sha256: '0'.repeat(64) } }, `${out}-pin`), /differs from its pin/);
  await assert.rejects(createSupplementLines({ ...request, game_package: { ...request.game_package, asset: 'x.zip' } }, `${out}-asset`), /asset/);
  // Without meta and supplements the base bytes come out unchanged.
  const empty = { ...request, meta: undefined, edits: write('empty.json', JSON.stringify(doc())) };
  delete empty.meta;
  await createSupplementLines(empty, `${out}-empty`);
  assert.deepEqual(fs.readFileSync(path.join(`${out}-empty`, 'stat_lines.json')), fs.readFileSync(request.base.file));
  assert.equal(fs.existsSync(path.join(`${out}-empty`, '_meta.json')), false);
});

test('createSupplementLines applies a pinned official source first and records it in _meta.json and the receipt', async t => {
  const { root, write } = files(t);
  const template = 'Same {0} template';
  const descriptions = { scopes: { stat_descriptions: { descriptors: {
    scope_one: { member_stats: ['scope_one', 'scope_two'], branches: [{ template }] },
    adds: { member_stats: ['first', 'second'], branches: [{ template: 'Adds {0:d} to {1:d} damage every 2 seconds' }] } } } } };
  const base = [{ src: '第一种 {0} 模板', en: template }, { src: '其他', en: 'Other line' }];
  const zip = storedZip({ 'data/9.9/overlay/stat_descriptions.json': Buffer.from(JSON.stringify(descriptions)) });
  const china = chinaPackage();
  const ours = correction('same-template', [{ from: base[0], to: { src: '第一 {0} 模板', en: template } }]);
  const request = {
    schema: 'pobr-supplement-lines-request/v1', target: TARGET,
    base: write('stat_lines.json', JSON.stringify(base, null, 2) + '\n'),
    meta: write('_meta.json', JSON.stringify({ source: 'x' }, null, 2) + '\n'),
    game_package: { ...write('pobr-game-9.9.zip', zip), repository: 'ackness/repoe', tag: 'game/9.9-1', asset: 'pobr-game-9.9.zip' },
    edits: write('display-supplements.json', JSON.stringify(doc([], [ours]))),
    official: [{ ...write(china.spec.asset, china.zip), ...china.spec }],
  };
  const out = path.join(root, 'out');
  const receipt = await createSupplementLines(request, out);
  const lines = JSON.parse(fs.readFileSync(path.join(out, 'stat_lines.json')));
  assert.deepEqual(lines, [
    { src: '其他', en: 'Other line' },
    { src: '每 2 秒附加 {1:d} 至 {0:d} 伤害', en: 'Adds {0:d} to {1:d} damage every 2 seconds' },
    { src: '第一种 {0} 模板', en: template },
    { src: '第二种 {0} 模板', en: template },
  ]);
  const meta = JSON.parse(fs.readFileSync(path.join(out, '_meta.json')));
  assert.deepEqual(Object.keys(meta), ['source', 'official', 'supplements']);
  assert.deepEqual(meta.official.counts, { official_english: 4, confirmed: 0, revised: 1, revised_partial: 1, kept_pairing_incomplete: 0,
    added: 1, skipped_not_game_template: 2, skipped_other_stats: 0, skipped_unresolved_markup: 0, kept_historical: 1 });
  const [source] = meta.official.sources;
  assert.deepEqual([source.realm, source.tag, source.asset, source.sha256, source.member, source.manifest_sha256],
    ['china', china.spec.tag, china.spec.asset, china.spec.sha256, china.spec.member, china.spec.manifest_sha256]);
  assert.equal(source.source_identity.acquisition.status, 'unreviewed-acquisition-draft');
  assert.deepEqual(meta.supplements.stat_lines.superseded_by_official, [{ correction_id: 'same-template', rows: 1 }]);
  assert.deepEqual(meta.supplements.stat_lines.corrected, []);
  assert.equal(receipt.corrections[0].decision, 'superseded-by-official');
  assert.deepEqual(receipt.official.decisions.map(row => [row.english, row.decision]), [
    ['Adds {0:d} to {1:d} damage every 2 seconds', 'added'], ['Local {0:+d} Resistance', 'skipped-not-game-template'],
    ['Same {0} template', 'revised-partial'], ['{0:+d}% to Fire Resistance', 'skipped-not-game-template']]);
  assert.ok(receipt.implementation['src/pobr/official-lines.mjs']);
  // The pins and the shape of the official input are checked before anything is written.
  await assert.rejects(createSupplementLines({ ...request, official: [{ ...request.official[0], sha256: '0'.repeat(64) }] }, `${out}-pin`),
    /official\[0\]: .* differs from its pin/u);
  await assert.rejects(createSupplementLines({ ...request, meta: undefined }, `${out}-meta`), /request\.official needs the base meta/u);
  await assert.rejects(createSupplementLines({ ...request, target: { ...TARGET, locale: 'zh-TW' } }, `${out}-tw`),
    /no official stat-line source for zh-TW/u);
  await assert.rejects(createSupplementLines({ ...request, official: [{ ...request.official[0], member: '../x/' }] }, `${out}-member`),
    /member \(a directory ending in \/\)/u);
  await assert.rejects(createSupplementLines({ ...request, official: [] }, `${out}-empty`), /lists the official sources/u);
  assert.equal(fs.existsSync(`${out}-pin`), false);
});

test('the committed curation/display-supplements.json is valid', () => {
  const doc = JSON.parse(fs.readFileSync(new URL('../../curation/display-supplements.json', import.meta.url)));
  assert.doesNotThrow(() => validateSupplements(doc));
});

test('the committed corrections leave the official China-client Shaman row as it is', () => {
  // ascendancy_shaman_gain_additional_socketable_mods in the China client (index 1fa59396…, 0.5.5.172):
  // 从[Rune|符文]和[Idol|魔偶]上获得[ShamanOnlyMods|纽带]词缀效果. Official text wins over the
  // 羁绊/雕像 used elsewhere, so no correction may replace it.
  const official = { src: '从符文和魔偶上获得纽带词缀效果', en: 'Gain the benefits of Bonded modifiers on Runes and Idols' };
  const base = JSON.parse(historicalBlob('inputs/locale-0.5.5.5-3/i18n/zh-CN/stat_lines.json'));
  assert.deepEqual(base.filter(row => row.en === official.en), [official]);
  const doc = JSON.parse(fs.readFileSync(new URL('../../curation/display-supplements.json', import.meta.url)));
  const result = supplementLines(base, doc, new Map(), { ...TARGET, game_patch: '0.5.5.5' }, GAME);
  assert.deepEqual(result.lines.filter(row => row.en === official.en), [official]);
  assert.equal(doc.corrections.some(correction => correction.rows.some(row => row.from.en === official.en)), false);
});

test('non-template-shadow-fix removes non-template shadowing rows over official layers without touching active templates', () => {
  const spellEn = '{0}% more Spell Damage';
  const frozenEn = 'Cannot be Frozen';
  const attackEn = '{0}% less Attack Damage';
  const activeEn = '{0}% increased maximum Life';
  const base = [
    { src: '法术伤害总增 {0}%', en: 'Grants {0}% more Spell Damage' },
    { src: '无法被冻结', en: 'Cannot Freeze' },
    { src: '无法造成冻结', en: 'Cannot Freeze' },
    { src: '无法被冰冻', en: 'Cannot be Frozen' },
    { src: '攻击伤害总降 {0}%', en: 'Deals {0}% less Attack damage' },
    { src: '攻击伤害总降 {0}%', en: attackEn },
    { src: '生命上限提高 {0}%', en: activeEn },
  ];
  const templates = new Map([
    [spellEn, ['wand_mod_all_spell_damage_+%_final']],
    [frozenEn, ['base_cannot_be_frozen']],
    [attackEn, ['unique_quill_rain_damage_+%_final']],
    [activeEn, ['life']],
  ]);
  const official = new Set([
    'Grants {0}% more Spell Damage',
    'Cannot Freeze',
    frozenEn,
    'Deals {0}% less Attack damage',
    attackEn,
    activeEn,
  ]);
  const shadow = correction('shadow-fix', [
    // Non-template shadowing an absent live template: replaced with origin: agent; entry is covered-by-correction.
    { from: { src: '法术伤害总增 {0}%', en: 'Grants {0}% more Spell Damage' }, to: { src: '法术伤害总增 {0}%', en: spellEn } },
    // Non-template typo shadowing a live template that already has another official wording: adds alias with origin, keeps official rows.
    { from: { src: '无法被冻结', en: 'Cannot Freeze' }, to: { src: '无法被冻结', en: frozenEn } },
    // Non-template shadowing an already-present official live pair: prunes only the shadow without marking the official row.
    { from: { src: '攻击伤害总降 {0}%', en: 'Deals {0}% less Attack damage' }, to: { src: '攻击伤害总降 {0}%', en: attackEn } },
    // Active template as `from.en` must never be touched.
    { from: { src: '生命上限提高 {0}%', en: activeEn }, to: { src: '生命上限提高 {0}%', en: spellEn } },
    // Retired `to.en` not in target templates must never apply.
    { from: { src: '无法造成冻结', en: 'Cannot Freeze' }, to: { src: '无法造成冻结', en: 'Retired Target' } },
  ], { basis: 'non-template-shadow-fix' });
  const spellEntry = entry(spellEn, ['wand_mod_all_spell_damage_+%_final'], '法术伤害总增 {0}%');
  const result = supplementLines(base, doc([spellEntry], [shadow]), templates, TARGET, GAME, official);
  assert.deepEqual(result.corrections.map(row => row.decision), [
    'applied', 'applied', 'applied', 'superseded-by-official', 'retired',
  ]);
  assert.deepEqual(result.entries.map(row => [row.lifecycle, row.supplement_differs]), [['covered-by-correction', false]]);
  assert.deepEqual(result.lines.filter(row => row.src === '法术伤害总增 {0}%'), [
    { src: '法术伤害总增 {0}%', en: spellEn, origin: 'agent' },
  ]);
  assert.deepEqual(result.lines.filter(row => row.src === '无法被冻结'), [
    { src: '无法被冻结', en: frozenEn, origin: 'agent' },
  ]);
  assert.deepEqual(result.lines.filter(row => row.en === frozenEn), [
    { src: '无法被冰冻', en: frozenEn },
    { src: '无法被冻结', en: frozenEn, origin: 'agent' },
  ]);
  assert.deepEqual(result.lines.filter(row => row.src === '无法造成冻结'), [
    { src: '无法造成冻结', en: 'Cannot Freeze' },
  ]);
  // Official live row stays unmarked (no origin) after pruning its shadow.
  assert.deepEqual(result.lines.filter(row => row.src === '攻击伤害总降 {0}%'), [
    { src: '攻击伤害总降 {0}%', en: attackEn },
  ]);
  assert.deepEqual(result.counts.with_origin, { agent: 2 });
  // Re-applying once the official layer supplies `toKey` leaves the official row untouched as already-in-base.
  const nextOfficialBase = result.lines.map(({ origin, ...row }) => row);
  const rerun = supplementLines(nextOfficialBase, doc([], [shadow]), templates, TARGET, GAME, new Set([...official, spellEn]));
  assert.deepEqual(rerun.corrections.slice(0, 3).map(row => row.decision), [
    'already-in-base', 'already-in-base', 'already-in-base',
  ]);
  // Without an official set, an active-template `from.en` yields as superseded; missing pairs without `toKey`
  // resolve to superseded when `from.en` still has another row, or retired when `from.en` is gone.
  const noOfficial = supplementLines(
    [{ src: '其他译文', en: 'Cannot Freeze' }, { src: '生命上限提高 {0}%', en: activeEn }],
    doc([], [shadow]),
    templates,
    TARGET,
    GAME,
  );
  assert.deepEqual(noOfficial.corrections.map(row => row.decision), [
    'retired', 'superseded', 'retired', 'superseded', 'retired',
  ]);
});

test('the committed non-template-shadow-fix clears shadowed stat lines in the historical base', () => {
  const base = JSON.parse(historicalBlob('inputs/locale-0.5.5.5-3/i18n/zh-CN/stat_lines.json'));
  const supplements = JSON.parse(fs.readFileSync(new URL('../../curation/display-supplements.json', import.meta.url)));
  const shadow = supplements.corrections.find(row => row.correction_id === 'non-template-shadow-fix-1-0');
  assert.ok(shadow && shadow.rows.length > 0);
  const templates = new Map(shadow.rows.map(row => [row.to.en, ['stat']]));
  const official = new Set([
    'Grants {0}% more Spell Damage',
    'Grants {0}% less Spell Damage',
    'Cannot Freeze',
    'Cannot be Frozen',
    'Curse Immune',
    'Deals {0}% less Attack damage',
    '{0}% less Attack Damage',
    'Bleeding Cannot be inflicted on you',
    'You are Immune to Bleeding',
  ]);
  const result = supplementLines(base, supplements, templates, { ...TARGET, game_patch: '1.0.0.5.2' }, GAME, official);
  const shadowDecisions = result.corrections.filter(row => row.correction_id === 'non-template-shadow-fix-1-0');
  assert.equal(shadowDecisions.length, shadow.rows.length);
  assert.ok(shadowDecisions.every(row => row.decision === 'applied'));
  for (const [src, expected] of [
    ['法术伤害总增 {0}%', [{ src: '法术伤害总增 {0}%', en: '{0}% more Spell Damage', origin: 'agent' }]],
    ['法术伤害总降 {0}%', [{ src: '法术伤害总降 {0}%', en: '{0}% less Spell Damage', origin: 'agent' }]],
    ['无法被冻结', [{ src: '无法被冻结', en: 'Cannot be Frozen', origin: 'agent' }]],
    ['无法造成冻结', [{ src: '无法造成冻结', en: 'Cannot Freeze' }]],
    ['免疫诅咒', [{ src: '免疫诅咒', en: 'Immune to Curses', origin: 'agent' }]],
    ['攻击伤害总降 {0}%', [{ src: '攻击伤害总降 {0}%', en: '{0}% less Attack Damage' }]],
    ['免疫流血', [{ src: '免疫流血', en: 'You are Immune to Bleeding' }]],
    ['击中带有弱点暴露的敌人时，吞噬一个灵魂', [{ src: '击中带有弱点暴露的敌人时，吞噬一个灵魂', en: 'Eat a Soul when you Hit an enemy with an Open Weakness', origin: 'agent' }]],
  ]) {
    assert.deepEqual(result.lines.filter(row => row.src === src), expected, src);
  }
});
