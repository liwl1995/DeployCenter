import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { prepareNsisTemplate } from './prepare-nsis.mjs';
import { publishInstallerOutput, recoverInstallerOutput, withPackagingLock } from './installer-output.mjs';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const customOutput = args.some((arg) => /^(?:--config|-c)\.directories\.output(?:=|$)/.test(arg));
const root = await fs.realpath(new URL('../', import.meta.url));
const target = path.join(root, 'target');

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

await withPackagingLock(root, async () => {
  let staging;
  let preserveStage = false;
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'yotoo-installer-ui-'));
  try {
    if (!customOutput) {
      await fs.mkdir(target, { recursive: true });
      if (path.relative(target, await fs.realpath(target))) throw new Error('target 不能是链接目录');
      await recoverInstallerOutput(target);
      staging = await fs.mkdtemp(path.join(target, '.build-'));
    }
    const templates = path.join(temporary, 'nsis');
    await prepareNsisTemplate(templates, root);
    await run(process.execPath, [
      '--require', path.join(root, 'scripts/electron-installer-payload.cjs'),
      require.resolve('electron-builder/cli.js'), ...args,
      ...(staging ? [`--config.directories.output=${staging}`, '--publish', 'never'] : []),
    ], { ...process.env, YOTOO_INSTALLER_BUILD_TEMP: temporary, YOTOO_INSTALLER_TEMPLATES: templates });
    if (staging) {
      const { version } = require('../package.json');
      const names = [`YOTOO部署中心-${version}-x64-安装包.exe`, `YOTOO-DeployCenter-${version}-source.zip`];
      const installer = await fs.lstat(path.join(staging, names[0]));
      if (!installer.isFile() || !installer.size) throw new Error('未生成有效安装包');
      await run('python', ['scripts/package-source.py', '--output', path.join(staging, names[1])]);
      const checksums = await Promise.all(names.map(async (name) => `${await sha256(path.join(staging, name))}  ${name}\n`));
      await fs.writeFile(path.join(staging, 'SHA256SUMS'), checksums.join(''), 'utf8');
      await publishInstallerOutput(target, staging, [...names, 'SHA256SUMS']);
    }
  } catch (error) {
    preserveStage = error instanceof AggregateError;
    throw error;
  } finally {
    if (!preserveStage && staging) await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
