// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { windowsRoot } from '../electron/system-paths';
import { seed } from '../src/model';
import { toolInfo } from '../electron/workspace';
import * as processes from '../electron/process';
import { detectJdks } from '../electron/files';
let dir = '';
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (dir) {
    if (path.dirname(dir) !== path.resolve('.test-data')) throw new Error('测试范围越界');
    await fs.rm(dir, { recursive: true, force: true });
    dir = '';
  }
});
it('Windows 系统目录使用环境提供的位置，不猜 C 盘', () => {
  expect(windowsRoot({ SystemRoot: 'F:\\Windows' })).toBe('F:\\Windows');
  expect(windowsRoot({ windir: 'G:\\系统' })).toBe('G:\\系统');
  expect(() => windowsRoot({})).toThrow('SystemRoot');
  expect(() => windowsRoot({ SystemRoot: 'relative' })).toThrow('SystemRoot');
});
it('JDK 发现从 JAVA_HOME、用户配置和 PATH 定位，不依赖开发机专用目录', async () => {
  const base = path.resolve('.test-data');
  await fs.mkdir(base, { recursive: true });
  dir = await fs.mkdtemp(path.join(base, 'jdk-paths-'));
  for (const root of ['Java Home 中文', 'path-jdk']) {
    await fs.mkdir(path.join(dir, root, 'bin'), { recursive: true });
    await fs.writeFile(path.join(dir, root, 'release'), 'JAVA_VERSION="21.0.1"');
    await fs.writeFile(path.join(dir, root, 'bin', 'javac.exe'), 'fixture');
  }
  vi.stubEnv('JAVA_HOME', path.join(dir, 'Java Home 中文'));
  vi.stubEnv('ProgramFiles', path.join(dir, 'programs'));
  vi.stubEnv('USERPROFILE', path.join(dir, 'profile'));
  vi.stubEnv('PATH', path.join(dir, 'path-jdk', 'bin'));
  const found = await detectJdks();
  expect(found.every((tool) => tool.name.includes('21.0.1'))).toBe(true);
  expect(found.map((j) => j.path).sort()).toEqual(
    [path.join(dir, 'Java Home 中文'), path.join(dir, 'path-jdk')].sort(),
  );
});
it('缺少 Wrapper 时 Java 仅执行一次，保留工作目录和 JDK 结果', async () => {
  const base = path.resolve('.test-data');
  await fs.mkdir(base, { recursive: true });
  dir = await fs.mkdtemp(path.join(base, 'tool-probe-'));
  await fs.mkdir(path.join(dir, 'bin'));
  for (const name of ['java', 'javac']) await fs.writeFile(path.join(dir, 'bin', name + (process.platform === 'win32' ? '.exe' : '')), '');
  const run = vi.spyOn(processes, 'runProcess').mockImplementation(async (file) => ({
    code: 0, successMarker: false, stdout: file.includes('javac') ? 'javac 21' : 'openjdk version "21"', stderr: '',
  }));
  const db = seed();
  db.jdks = [{ name: 'JDK', path: dir }];
  const service = db.services[0];
  Object.assign(service, { root: dir, workDir: '.', jdk: 'JDK', tool: 'wrapper' });
  const result = await toolInfo(db, service.id, dir, true);
  expect(result).toMatchObject({ javaVersion: 'openjdk version "21"', workDir: dir, available: false });
  expect(result.reason).toContain('Wrapper');
  expect(run.mock.calls.map(([file]) => path.parse(file).name)).toEqual(['java', 'javac']);
});
