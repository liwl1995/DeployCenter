import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const generated = new URL('src/generated/changelog.json', root);
const releaseNotesFile = 'docs/RELEASE-NOTES.md';
const categories = ['新增', '优化', '修复', '调整'];
const versionPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function compareVersions(left, right) {
  const a = left.slice(1).split('.').map(Number);
  const b = right.slice(1).split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function parseSummaries(source) {
  const lines = source.split(/\r?\n/);
  if (lines[0] !== '# 更新日志') throw new Error('docs/CHANGELOG.md: 首行须为「# 更新日志」。');
  const releases = [];
  let release;
  for (const [index, line] of lines.entries()) {
    if (index === 0 || !line.trim()) continue;
    const location = 'docs/CHANGELOG.md:' + (index + 1);
    const heading = /^## (v[\d.]+) · (\S(?:.*\S)?)$/.exec(line);
    if (heading && versionPattern.test(heading[1])) {
      const [, version, title] = heading;
      if (release && compareVersions(release.version, version) <= 0)
        throw new Error(location + ': 版本须严格倒序且不能重复。');
      release = { version, title, changes: [] };
      releases.push(release);
      continue;
    }
    const entry = /^- \[(新增|优化|修复|调整)\] (\S(?:.*\S)?)$/.exec(line);
    if (!entry || !release) throw new Error(location + ': 须使用版本标题或带有效标签的单行摘要。');
    const [, category, description] = entry;
    const previous = release.changes.at(-1);
    if (previous && categories.indexOf(previous.category) > categories.indexOf(category))
      throw new Error(location + ': 标签须按新增、优化、修复、调整排序。');
    if (release.changes.length === 6) throw new Error(location + ': 每版最多六条摘要。');
    if (release.changes.some((change) => change.description === description))
      throw new Error(location + ': 同一版本的摘要不能重复。');
    release.changes.push({ category, description });
  }
  return releases;
}

function validateReleaseNote(note, release, latest) {
  const [heading] = note.split(/\r?\n/);
  const location = releaseNotesFile + ' (' + release.version + ')';
  if (heading !== '## ' + release.version + ' · ' + release.title)
    throw new Error(location + ': 版本标题须与用户更新日志一致，并按相同顺序排列。');
  const dates = [...note.matchAll(/^发布日期：([^\r\n]+)$/gm)];
  const date = dates.length === 1 ? dates[0][1] : '';
  if ((date === '待发布' && latest) || (date === '未核实' && !latest)) return;
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    throw new Error(location + ': 发布日期须为有效的 YYYY-MM-DD。当前未发布版本可填「待发布」，无可靠日期的历史记录可填「未核实」。');
}

async function loadChangelog() {
  const [source, manifest, engineering] = await Promise.all([
    fs.readFile(new URL('docs/CHANGELOG.md', root), 'utf8'),
    fs.readFile(new URL('package.json', root), 'utf8'),
    fs.readFile(new URL(releaseNotesFile, root), 'utf8'),
  ]);
  const releases = parseSummaries(source);
  const expected = 'v' + JSON.parse(manifest).version;
  if (releases[0]?.version !== expected) throw new Error('docs/CHANGELOG.md: 最新版本须为 ' + expected + '。');
  const [, ...notes] = engineering.split(/(?=^##[ \t])/m);
  if (notes.length !== releases.length) throw new Error(releaseNotesFile + ': 工程记录数量须与用户更新日志一致。');
  for (const [index, release] of releases.entries()) {
    if (!release.changes.length) throw new Error('docs/CHANGELOG.md: ' + release.version + ' 缺少更新摘要。');
    validateReleaseNote(notes[index], release, index === 0);
  }
  return releases;
}

export function changelogPlugin() {
  return {
    name: 'deploy-center-changelog',
    async configResolved() {
      const releases = await loadChangelog();
      const json = JSON.stringify(releases.map(({ version, changes }) => ({ version, changes }))) + '\n';
      await fs.mkdir(new URL('./', generated), { recursive: true });
      const temporary = new URL('.changelog-' + randomUUID() + '.tmp', generated);
      try {
        await fs.writeFile(temporary, json, 'utf8');
        await fs.rename(temporary, generated);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [latest, ...history] = await loadChangelog();
    switch (process.argv[2]) {
      case '--check':
        console.log('更新日志校验通过，共 ' + (history.length + 1) + ' 个版本。');
        break;
      case '--release':
        console.log(latest.changes.map(({ category, description }) => '- [' + category + '] ' + description).join('\n'));
        break;
      default:
        throw new Error('用法为 node scripts/changelog.mjs --check 或 --release。');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
