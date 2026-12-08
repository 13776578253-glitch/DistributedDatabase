/**
 * Automated repository compliance and submission gate script.
 * Works across both incremental batch uploads (Batch 0 -> Batch 4) and the
 * complete repository: checks forbidden leaks, zero root runtime dependencies,
 * strict core/console decoupling, UTF-8 integrity, and evidence traceability.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const args = new Set(process.argv.slice(2));
const allowReport = args.has('--allow-report');
const root = process.cwd();
const errors = [];
const checks = [];

const textExts = new Set(['.ts', '.tsx', '.mjs', '.js', '.json', '.md', '.css', '.html', '.yaml', '.yml']);
const runPattern = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z--[0-9a-f]{8}$/;
const validStatuses = new Set(['PASS', 'FAIL', 'INCONCLUSIVE']);
const skipDirs = new Set(['.git', 'node_modules', 'dist', 'coverage', '.scratch', '.commandcode']);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      if (allowReport && full === resolve(root, 'report')) continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

// 1. Forbidden legacy or non-code directories
for (const forbidden of ['web', 'src/observer', ...(allowReport ? [] : ['report'])]) {
  if (existsSync(join(root, forbidden))) {
    errors.push(`禁止存在的目录或遗留路径: ${forbidden}/`);
  }
}
checks.push('目录清洁度与遗留路径检查');

// 2. Root package.json zero runtime dependencies
const pkgPath = join(root, 'package.json');
if (!existsSync(pkgPath)) {
  errors.push('缺少根目录 package.json');
} else {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const deps = Object.keys(pkg.dependencies ?? {});
  if (deps.length > 0) {
    errors.push(`根目录 package.json 不应包含运行时 dependencies，当前发现: ${deps.join(', ')}`);
  }
}
checks.push('核心零运行时依赖检查');

// 3. Strict unidirectional coupling: core (src/scripts/tests) must never import console/ or web/
//    and src/contracts/ must never import src/{raft,transaction,verification}/
const importRegex = /(?:from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\))/g;
for (const dir of ['src', 'scripts', 'tests']) {
  for (const file of walk(join(root, dir))) {
    if (!['.ts', '.tsx', '.mjs'].includes(extname(file))) continue;
    const rel = relative(root, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    for (const match of content.matchAll(importRegex)) {
      const spec = match[1] ?? match[2] ?? '';
      if (/(^|\/)(console|web|observer)(\/|$)/.test(spec)) {
        errors.push(`非法耦合: ${rel} 引用了外围路径 "${spec}"`);
      }
      if (rel.startsWith('src/contracts/') && /(^|\/)(raft|transaction|verification)(\/|$)/.test(spec)) {
        errors.push(`非法反向依赖: 共享契约 ${rel} 引用了实现层 "${spec}"`);
      }
    }
  }
}
checks.push('单向依赖与 core/console 物理隔离检查');

// 4. UTF-8 without BOM & no replacement-char corruption across source and docs
for (const file of walk(root)) {
  const rel = relative(root, file).replace(/\\/g, '/');
  if (rel.startsWith('evidence/') || rel === 'pnpm-lock.yaml') continue;
  if (!textExts.has(extname(file))) continue;
  const buf = readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    errors.push(`文件包含 UTF-8 BOM，应为 UTF-8 无 BOM: ${rel}`);
  }
  const text = buf.toString('utf8');
  if (text.includes('\uFFFD')) {
    errors.push(`文件包含疑似编码损坏字符 (U+FFFD): ${rel}`);
  }
}
checks.push('UTF-8 无 BOM 与编码完整性检查');

// 5. Evidence directory integrity (validates every present run directory)
const evidenceRoot = join(root, 'evidence');
let runCount = 0;
if (existsSync(evidenceRoot)) {
  for (const expDir of readdirSync(evidenceRoot, { withFileTypes: true })) {
    if (!expDir.isDirectory()) continue;
    const expId = expDir.name;
    const expPath = join(evidenceRoot, expId);
    for (const runEntry of readdirSync(expPath, { withFileTypes: true })) {
      if (!runEntry.isDirectory()) continue;
      const runId = runEntry.name;
      if (!runPattern.test(runId)) {
        errors.push(`Evidence Run ID 格式不合规: evidence/${expId}/${runId}`);
        continue;
      }
      runCount++;
      const runPath = join(expPath, runId);
      for (const req of ['result.json', 'events.jsonl', 'command.txt', 'metadata.json']) {
        const p = join(runPath, req);
        if (!existsSync(p) || !statSync(p).isFile()) {
          errors.push(`Evidence 缺少必要文件: evidence/${expId}/${runId}/${req}`);
        }
      }
      const resPath = join(runPath, 'result.json');
      if (existsSync(resPath)) {
        try {
          const res = JSON.parse(readFileSync(resPath, 'utf8'));
          if (res.experimentId !== expId || res.runId !== runId) {
            errors.push(`Evidence result.json 标识不匹配: evidence/${expId}/${runId}`);
          }
          if (!validStatuses.has(res.status)) {
            errors.push(`Evidence result.json 状态值无效 (${res.status}): evidence/${expId}/${runId}`);
          }
        } catch {
          errors.push(`Evidence result.json 无法解析为合法 JSON: evidence/${expId}/${runId}`);
        }
      }
    }
  }
}
checks.push(`Evidence 证据结构完整性检查（校验 ${runCount} 条运行记录）`);

// 6. Optional commit message validation via --commit-msg="<msg>"
const msgArg = process.argv.find(a => a.startsWith('--commit-msg='));
if (msgArg) {
  const msg = msgArg.slice('--commit-msg='.length).trim();
  const cc = /^(feat|fix|refactor|docs|test|chore|ci)(\([a-z0-9-]+\))?: .{4,}/;
  if (!cc.test(msg)) {
    errors.push(`Commit 信息不符合 Conventional Commits 规范: "${msg}"`);
  }
  checks.push('Conventional Commits 格式检查');
}

if (errors.length > 0) {
  console.error('❌ 仓库合规门禁未通过：\n' + errors.map(e => `  - ${e}`).join('\n'));
  process.exit(1);
}
console.log(`✅ 仓库合规门禁全部通过 (${checks.length} 项)：`);
for (const c of checks) console.log(`  ✓ ${c}`);
