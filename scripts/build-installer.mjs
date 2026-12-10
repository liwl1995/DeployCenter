import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { withNsisTemplate } from './prepare-nsis.mjs';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const customOutput = args.some((arg) => /^(?:--config|-c)\.directories\.output(?:=|$)/.test(arg));
const root = await fs.realpath(new URL('../', import.meta.url));
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'yotoo-installer-ui-'));
const target = path.join(root, 'target');
const releaseAsset = /^(?:SHA256SUMS|YOTOO部署中心-\d+\.\d+\.\d+-x64-安装包\.exe|YOTOO-DeployCenter-\d+\.\d+\.\d+-source\.zip)$/u;

function run(file, parameters, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, parameters, { cwd: root, stdio: 'inherit', windowsHide: true, env });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${file} 退出码 ${code ?? '未知'}`)));
  });
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// 所有新附件校验成功后才替换上一批，只搬运名称明确的发布附件。
async function publish(stage, names) {
  const previous = await fs.mkdtemp(path.join(stage, 'previous-'));
  const replaced = [];
  const installed = [];
  try {
    for (const entry of await fs.readdir(target, { withFileTypes: true })) {
      if (!releaseAsset.test(entry.name)) continue;
      if (!entry.isFile()) throw new Error('发布附件路径不是普通文件：' + entry.name);
      await fs.rename(path.join(target, entry.name), path.join(previous, entry.name));
      replaced.push(entry.name);
    }
    for (const name of names) {
      await fs.rename(path.join(stage, name), path.join(target, name));
      installed.push(name);
    }
  } catch (error) {
    try {
      for (const name of installed) await fs.rename(path.join(target, name), path.join(stage, name));
      for (const name of replaced) await fs.rename(path.join(previous, name), path.join(target, name));
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], '恢复上一批附件失败，备份保存在 ' + previous);
    }
    throw error;
  }
}

let staging;
let locked = false;
let preserveStage = false;
const lock = path.join(target, '.packaging');
try {
  if (!customOutput) {
    await fs.mkdir(target, { recursive: true });
    if (path.relative(target, await fs.realpath(target))) throw new Error('target 不能是链接目录');
    await fs.mkdir(lock);
    locked = true;
    staging = await fs.mkdtemp(path.join(target, '.build-'));
  }
  await withNsisTemplate(async () => {
    await run(process.execPath, [
      '--require', path.join(root, 'scripts/electron-installer-payload.cjs'),
      require.resolve('electron-builder/cli.js'), ...args,
      ...(staging ? [`--config.directories.output=${staging}`, '--publish', 'never'] : []),
    ], { ...process.env, YOTOO_INSTALLER_BUILD_TEMP: temporary });
  });
  if (staging) {
    const { version } = require('../package.json');
    const names = [`YOTOO部署中心-${version}-x64-安装包.exe`, `YOTOO-DeployCenter-${version}-source.zip`];
    const installer = await fs.lstat(path.join(staging, names[0]));
    if (!installer.isFile() || !installer.size) throw new Error('未生成有效安装包');
    await run('python', ['scripts/package-source.py', '--output', path.join(staging, names[1])]);
    const checksums = await Promise.all(names.map(async (name) => `${await sha256(path.join(staging, name))}  ${name}\n`));
    await fs.writeFile(path.join(staging, 'SHA256SUMS'), checksums.join(''), 'utf8');
    await publish(staging, [...names, 'SHA256SUMS']);
  }
} catch (error) {
  preserveStage = error instanceof AggregateError;
  throw error;
} finally {
  try {
    if (!preserveStage && staging) await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(temporary, { recursive: true, force: true });
  } finally {
    if (locked) await fs.rmdir(lock);
  }
}
