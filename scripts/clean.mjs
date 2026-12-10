import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.some((argument) => !['--dry-run', '--test-data'].includes(argument))) {
  console.error('用法为 npm run clean -- [--dry-run] [--test-data]。');
  process.exit(1);
}

const dryRun = args.includes('--dry-run');
const root = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)));
const targets = [
  'dist', 'dist-electron', 'src/generated', 'node_modules/.vite', 'node_modules/.vite-temp',
  'coverage', 'playwright-report', 'SHA256SUMS',
  'target/win-unpacked', 'target/builder-effective-config.yaml', 'target/builder-debug.yml',
];
if (args.includes('--test-data')) targets.push('.test-data');

function missing(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

async function localPath(relative) {
  const expected = path.join(root, relative);
  const resolved = await fs.realpath(expected).catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });
  // 拒绝经链接或目录联接进入其他路径，即使链接目标也在仓库中。
  if (resolved && path.relative(expected, resolved)) throw new Error('路径通过链接指向其他位置');
  return resolved;
}

try {
  const release = await localPath('release');
  if (release) {
    for (const entry of await fs.readdir(release, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d+\.\d+\.\d+$/.test(entry.name)) continue;
      const output = 'release/' + entry.name + '/';
      targets.push(output + 'win-unpacked', output + 'builder-effective-config.yaml',
        output + 'builder-debug.yml', output + 'deploy-center-' + entry.name + '-x64.nsis.7z');
    }
  }
} catch (error) {
  console.error('跳过 release 下的构建中间产物。' + error.message);
  process.exitCode = 1;
}

console.log(dryRun ? '预览本仓库的可清理产物。' : '清理本仓库的可再生构建产物。');
for (const relative of targets) {
  try {
    const parent = await localPath(path.dirname(relative));
    if (!parent) continue;
    const target = path.join(parent, path.basename(relative));
    const info = await fs.lstat(target);
    if (!info.isSymbolicLink() && !(await localPath(relative))) continue;
    if (!dryRun) {
      // 根目标为链接时只移除链接本身。递归删除内部目录时，Node 也不会跟随子链接。
      if (info.isSymbolicLink()) await fs.unlink(target);
      else await fs.rm(target, { recursive: info.isDirectory(), force: true, maxRetries: 2 });
    }
    console.log((dryRun ? '可清理 ' : '已清理 ') + relative + (info.isSymbolicLink() ? '（仅链接）' : ''));
  } catch (error) {
    if (missing(error)) continue;
    console.error('无法清理 ' + relative + '。' + error.message);
    process.exitCode = 1;
  }
}
