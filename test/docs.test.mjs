import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.cache',
  'data',
  'inputs',
  'reports',
]);
const DOC_INDEXES = [
  { docDir: 'docs', indexFile: 'docs/README.md', ignorePrefixes: [] },
];
const EXTERNAL_SCHEMES = ['http://', 'https://', 'mailto:', 'tel:', 'data:'];

const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const CODE_SPAN_RE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
const CODE_PLACEHOLDER_RE = /\0CODE(\d+)\0/g;
const INLINE_LINK_RE = /!?\[[^[\]]*\]\(([^)\n]+)\)/g;
const REF_LINK_RE = /^\s*\[(?!\^)[^\]]+\]:\s*(<[^>\n]+>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const HTML_ANCHOR_RE = /<a\s+[^>]*(?:id|name)=["']([^"']+)["']/gi;
const HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const HTML_TAG_RE = /<[^>]+>/g;
const SLUG_CHAR_RE = /^[\p{L}\p{N}\p{M}]$/u;

function updateFence(line, fence) {
  const match = FENCE_RE.exec(line);
  if (!match) return { fence, toggled: false };
  const [, marker, rest] = match;
  const char = marker[0];
  const length = marker.length;
  if (!fence) {
    if (char === '`' && rest.includes('`')) return { fence: null, toggled: false };
    return { fence: { char, length }, toggled: true };
  }
  if (char === fence.char && length >= fence.length && !rest.trim()) {
    return { fence: null, toggled: true };
  }
  return { fence, toggled: false };
}

function stripCodeSpans(line) {
  return line.replace(CODE_SPAN_RE, '');
}

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function githubSlug(heading) {
  const saved = [];
  let text = heading.replaceAll('\0', '').replace(CODE_SPAN_RE, (_m, _ticks, inner) => {
    const token = `\0CODE${saved.length}\0`;
    saved.push(inner);
    return token;
  });
  while (true) {
    const replaced = text.replace(/!?\[([^[\]]*)\]\([^)\n]+\)/g, '$1');
    if (replaced === text) break;
    text = replaced;
  }
  text = text.replace(HTML_TAG_RE, '');
  text = text.replace(CODE_PLACEHOLDER_RE, (_m, index) => saved[Number(index)]);
  let out = '';
  for (const ch of text.normalize('NFC').trim().toLowerCase()) {
    if (ch === ' ' || ch === '-') out += '-';
    else if (ch === '_') out += '_';
    else if (SLUG_CHAR_RE.test(ch)) out += ch;
  }
  return out;
}

function collectAnchors(mdPath) {
  const anchors = new Set();
  const counts = new Map();
  let fence = null;
  for (const line of fs.readFileSync(mdPath, 'utf8').split(/\r?\n/)) {
    const state = updateFence(line, fence);
    fence = state.fence;
    if (state.toggled || fence) continue;
    const cleaned = stripCodeSpans(line);
    for (const match of cleaned.matchAll(HTML_ANCHOR_RE)) {
      anchors.add(match[1]);
      anchors.add(match[1].toLowerCase());
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const slug = githubSlug(heading[1]);
      if (slug) {
        if (counts.has(slug)) {
          const next = counts.get(slug) + 1;
          counts.set(slug, next);
          anchors.add(`${slug}-${next}`);
        } else {
          counts.set(slug, 0);
          anchors.add(slug);
        }
      }
    }
  }
  return anchors;
}

function extractLinks(mdPath) {
  const links = [];
  let fence = null;
  const lines = fs.readFileSync(mdPath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const state = updateFence(line, fence);
    fence = state.fence;
    if (state.toggled || fence) continue;
    const stripped = stripCodeSpans(line);
    const refMatch = REF_LINK_RE.exec(stripped);
    if (refMatch) {
      links.push({ lineno: i + 1, raw: refMatch[1].trim() });
      continue;
    }
    let remaining = stripped;
    while (true) {
      const matches = [...remaining.matchAll(INLINE_LINK_RE)];
      if (!matches.length) break;
      for (const match of matches) {
        links.push({ lineno: i + 1, raw: match[1].trim() });
      }
      remaining = remaining.replace(INLINE_LINK_RE, '');
    }
  }
  return links;
}

function parseTarget(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>');
    if (end !== -1) return trimmed.slice(1, end).trim();
  }
  let token = trimmed.split(/\s+/)[0];
  if (token.startsWith('<') && token.endsWith('>')) token = token.slice(1, -1);
  return token;
}

function isInsideRoot(rootResolved, targetPath) {
  const rel = path.relative(rootResolved, targetPath);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function iterMarkdownFiles(root, skipDirs = SKIP_DIRS) {
  const results = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(fullPath);
      }
    }
  }
  walk(root);
  return results;
}

function resolveMaybeMissing(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function checkLinks(root, skipDirs = SKIP_DIRS) {
  const rootResolved = fs.realpathSync(root);
  const anchorCache = new Map();
  const errors = [];
  for (const mdPath of iterMarkdownFiles(rootResolved, skipDirs)) {
    const relPath = path.relative(rootResolved, mdPath).split(path.sep).join('/');
    for (const { lineno, raw } of extractLinks(mdPath)) {
      const token = parseTarget(raw);
      if (!token || EXTERNAL_SCHEMES.some(scheme => token.startsWith(scheme))) continue;
      if (token.startsWith('/')) {
        errors.push(`${relPath}:${lineno}: root-relative link not allowed (${token})`);
        continue;
      }
      const hashIndex = token.indexOf('#');
      const targetPart = hashIndex === -1 ? token : token.slice(0, hashIndex);
      const anchor = hashIndex === -1 ? null : token.slice(hashIndex + 1);
      const candidate = targetPart ? path.resolve(path.dirname(mdPath), decodeSafe(targetPart)) : mdPath;
      const target = resolveMaybeMissing(candidate);
      if (!isInsideRoot(rootResolved, target)) {
        errors.push(`${relPath}:${lineno}: link escapes repository root (${token})`);
        continue;
      }
      if (!fs.existsSync(target)) {
        errors.push(`${relPath}:${lineno}: missing target (${token})`);
        continue;
      }
      if (anchor !== null) {
        if (!anchor) {
          errors.push(`${relPath}:${lineno}: empty anchor (${token})`);
          continue;
        }
        const stat = fs.statSync(target);
        if (stat.isDirectory()) {
          errors.push(`${relPath}:${lineno}: anchor on directory target (${token})`);
          continue;
        }
        if (stat.isFile() && target.toLowerCase().endsWith('.md')) {
          if (!anchorCache.has(target)) anchorCache.set(target, collectAnchors(target));
          const anchors = anchorCache.get(target);
          const decoded = decodeSafe(anchor);
          if (!anchors.has(decoded) && !anchors.has(decoded.toLowerCase())) {
            const targetRel = path.relative(rootResolved, target).split(path.sep).join('/');
            errors.push(`${relPath}:${lineno}: missing anchor #${anchor} in ${targetRel}`);
          }
        }
      }
    }
  }
  return errors;
}

function checkDocIndexes(root, indexes = DOC_INDEXES, skipDirs = SKIP_DIRS) {
  const rootResolved = fs.realpathSync(root);
  const errors = [];
  for (const { docDir, indexFile, ignorePrefixes } of indexes) {
    const dirPath = path.join(rootResolved, docDir);
    const indexPath = path.join(rootResolved, indexFile);
    if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
      errors.push(`${indexFile}: missing documentation index`);
      continue;
    }
    const linked = new Set();
    for (const { raw } of extractLinks(indexPath)) {
      const token = parseTarget(raw);
      if (!token || EXTERNAL_SCHEMES.some(scheme => token.startsWith(scheme)) || token.startsWith('/')) continue;
      const targetPart = token.split('#', 1)[0];
      if (!targetPart) continue;
      const target = resolveMaybeMissing(path.resolve(path.dirname(indexPath), decodeSafe(targetPart)));
      if (isInsideRoot(rootResolved, target)) linked.add(target);
    }
    const indexResolved = fs.realpathSync(indexPath);
    for (const mdPath of iterMarkdownFiles(dirPath, skipDirs)) {
      if (mdPath === indexResolved) continue;
      const rel = path.relative(dirPath, mdPath).split(path.sep).join('/');
      if (ignorePrefixes.some(prefix => rel.startsWith(prefix))) continue;
      if (!linked.has(mdPath)) {
        errors.push(`${indexFile}: unindexed document ${rel}`);
      }
    }
  }
  return errors;
}

const MISE_RUN_RE = /\bmise\s+run\s+([a-zA-Z0-9_:-]+)/g;
const CROSS_REPO_LINE_RE = /(?:cd\s+[^\n]*&&|ackness\/pobr|ackness\/repoe|\b(?:in|from)\s+(?:pobr|repoe)\b)/i;
const MISE_TASK_DEF_RE = /^\[tasks\."?([^"\]]+)"?\]/gm;

function definedMiseTasks(root) {
  const misePath = path.join(root, 'mise.toml');
  if (!fs.existsSync(misePath)) return new Set();
  const text = fs.readFileSync(misePath, 'utf8');
  return new Set([...text.matchAll(MISE_TASK_DEF_RE)].map(m => m[1]));
}

function checkMiseTaskReferences(root, skipDirs = SKIP_DIRS) {
  const tasks = definedMiseTasks(root);
  if (!tasks.size) return [];
  const rootResolved = fs.realpathSync(root);
  const errors = [];
  for (const mdPath of iterMarkdownFiles(rootResolved, skipDirs)) {
    const relPath = path.relative(rootResolved, mdPath).split(path.sep).join('/');
    if (relPath.startsWith('test/fixtures/')) continue;
    const lines = fs.readFileSync(mdPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (CROSS_REPO_LINE_RE.test(lines[i])) continue;
      for (const match of lines[i].matchAll(MISE_RUN_RE)) {
        const task = match[1];
        if (task.startsWith('<') || task.endsWith(':')) continue;
        if (!tasks.has(task)) {
          errors.push(`${relPath}:${i + 1}: unknown mise task \`mise run ${task}\``);
        }
      }
    }
  }
  return errors;
}

function checkReadmeLanguageSwitchers(root) {
  const enPath = path.join(root, 'README.md');
  const zhPath = path.join(root, 'README.zh-CN.md');
  if (!fs.existsSync(enPath) || !fs.existsSync(zhPath)) return [];
  const errors = [];
  const enHead = fs.readFileSync(enPath, 'utf8').split(/\r?\n/).slice(0, 15).join('\n');
  const zhHead = fs.readFileSync(zhPath, 'utf8').split(/\r?\n/).slice(0, 15).join('\n');
  if (!enHead.includes('README.zh-CN.md')) errors.push('README.md: missing language switcher link to README.zh-CN.md near top');
  if (!zhHead.includes('README.md')) errors.push('README.zh-CN.md: missing language switcher link to README.md near top');
  return errors;
}

function makeTempRepo(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'locale-docs-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return root;
}

test('githubSlug preserves literal angle brackets inside inline code spans', () => {
  assert.equal(
    githubSlug('重新生成配方：`release/regenerate/<patch>[-<n>].json`'),
    '重新生成配方releaseregeneratepatch-njson',
  );
  assert.equal(githubSlug('0.5.5.8 `foo` and `1`'), '0558-foo-and-1');
  assert.equal(githubSlug('[`curation/`](curation/README.md)'), 'curation');
  assert.equal(githubSlug('Foo / Bar'), 'foo--bar');
});

test('doc checker detects missing targets, broken anchors, escapes and unindexed docs', t => {
  const root = makeTempRepo(t, {
    'README.md': [
      '[ok](docs/release-config.md#重新生成配方releaseregeneratepatch-njson)',
      '[^note]: Footnote text with [valid](docs/release-config.md)',
      '[missing](docs/nope.md)',
      '[bad-anchor](docs/release-config.md#does-not-exist)',
      '[escape](../outside.md)',
      '![missing-img](docs/img.png)',
      '```markdown',
      '[ignored](missing-in-fence.md)',
      '```',
      'Inline `[ignored](also-missing.md)` stays ignored.',
    ].join('\n'),
    'docs/README.md': '# Docs\n\nMentions release-config.md without linking it.\n',
    'docs/release-config.md': '## 重新生成配方：`release/regenerate/<patch>[-<n>].json`\n',
  });
  const errors = [...checkLinks(root), ...checkDocIndexes(root)];
  const joined = errors.join('\n');
  assert.doesNotMatch(joined, /Footnote/);
  assert.doesNotMatch(joined, /missing-in-fence\.md/);
  assert.doesNotMatch(joined, /also-missing\.md/);
  assert.match(joined, /missing target \(docs\/nope\.md\)/);
  assert.match(joined, /missing anchor #does-not-exist in docs\/release-config\.md/);
  assert.match(joined, /link escapes repository root \(\.\.\/outside\.md\)/);
  assert.match(joined, /missing target \(docs\/img\.png\)/);
  assert.match(joined, /docs\/README\.md: unindexed document release-config\.md/);
});

test('doc checker detects unknown mise tasks (including pobr:* own tasks) and missing README language switchers', t => {
  const root = makeTempRepo(t, {
    'mise.toml': '[tasks.check]\nrun = "npm test"\n[tasks."pobr:names"]\nrun = "node src/pobr/name-sidecars.mjs"\n',
    'README.md': '# Title\n\nRun `mise run nonexistent`, `mise run pobr:names`, and `mise run pobr:nonexistent`.\nIn `ackness/pobr`, run `mise run data:adopt`.\n',
    'README.zh-CN.md': '# 标题\n',
  });
  const taskErrors = checkMiseTaskReferences(root);
  assert.ok(taskErrors.some(e => e.includes('mise run nonexistent')));
  assert.ok(taskErrors.some(e => e.includes('mise run pobr:nonexistent')));
  assert.ok(!taskErrors.some(e => e.includes('mise run pobr:names')));
  assert.ok(!taskErrors.some(e => e.includes('mise run data:adopt')));
  assert.equal(checkReadmeLanguageSwitchers(root).length, 2);
});

test('repository Markdown relative links, anchors and docs index are valid', () => {
  const errors = [
    ...checkLinks(ROOT),
    ...checkDocIndexes(ROOT),
    ...checkMiseTaskReferences(ROOT),
    ...checkReadmeLanguageSwitchers(ROOT),
  ];
  assert.deepEqual(errors, [], errors.join('\n'));
});
