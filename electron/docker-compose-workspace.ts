import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { shellQuote as q } from '../src/model';
import type { Transport } from './ssh';
import { dockerExec } from './docker-command';
import type { ComposeProject } from './docker-inventory';

const composeFiles = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
const revision = (content: string) => createHash('sha256').update(content).digest('hex');
export const composeArgs = (project: ComposeProject) => {
  if (!project.files.length || project.files.some((file) => !posix.isAbsolute(file)))
    throw new Error('无法定位 Compose 配置，请关联服务器项目目录');
  return ['compose', '--project-name', project.name, '--project-directory',
    project.directory || posix.dirname(project.files[0]), ...project.files.flatMap((file) => ['--file', file])];
};

export async function findComposeDirectory(transport: Transport, name: string, requested: string, create: boolean) {
  const directory = posix.normalize(requested);
  if (directory === '/' || /[\r\n]/.test(directory)) throw new Error('请选择专用的 Compose 项目目录');
  if (create) return { name, directory, files: [posix.join(directory, 'compose.yaml')] };
  const path = q(directory);
  const resolved = await transport.exec('cd ' + path + ' && pwd -P');
  if (resolved.code || !posix.isAbsolute(resolved.stdout.trim())) throw new Error('服务器项目目录不存在或不可访问');
  const real = resolved.stdout.trim();
  for (const filename of composeFiles) {
    const file = posix.join(real, filename);
    const result = await transport.exec('test -f ' + q(file));
    if (result.code === 0) return { name, directory: real, files: [file] };
  }
  throw new Error('服务器目录里未找到 Compose 配置文件');
}

function editableFile(project: ComposeProject) {
  composeArgs(project);
  if (project.files.length !== 1) throw new Error('多配置文件项目支持整组校验和启停，请在服务器编辑原文件');
  const file = project.files[0];
  if (!composeFiles.includes(posix.basename(file))) throw new Error('自定义文件名的 Compose 项目请在服务器编辑');
  return file;
}

export async function readComposeFile(transport: Transport, project: ComposeProject) {
  const file = editableFile(project);
  const yaml = await readFileText(transport, file);
  return { yaml, revision: revision(yaml) };
}

async function readFileText(transport: Transport, file: string) {
  const quoted = q(file);
  const result = await transport.exec('test ! -L ' + quoted + ' && test -f ' + quoted + ' && cat -- ' + quoted, { maxOutput: 256 * 1024 });
  if (result.code) throw new Error('无法读取配置文件或文件为符号链接');
  return result.stdout;
}

export async function previewComposeFile(transport: Transport, project: ComposeProject, index: number, expected: string) {
  // 重新发现服务端配置文件；拒绝过期选择以及项目清单之外的路径。
  const file = project.files[index];
  if (file !== expected || !posix.isAbsolute(file) || /[\0\r\n]/.test(file))
    throw new Error('配置文件清单已变化，请刷新项目后重试。');
  if (!/\.ya?ml$/i.test(file)) throw new Error('只读预览仅支持 .yaml 或 .yml 配置文件。');
  return readFileText(transport, file);
}

export async function validateCompose(transport: Transport, project: ComposeProject, targets: Set<string>, yaml?: string) {
  const args = yaml !== undefined
    ? [...composeArgs(project).slice(0, 5), '--file', '-']
    : composeArgs(project);
  const result = await dockerExec(transport, [...args, 'config', '--format', 'json'], {
    input: yaml, message: 'Compose 配置校验失败，请检查 YAML、环境变量、引用文件及 Compose 版本',
  });
  const parsed = JSON.parse(result.stdout) as { services?: Record<string, { container_name?: string }> };
  const services = Object.entries(parsed.services || {});
  if (services.some(([, value]) => value.container_name && targets.has(value.container_name)))
    throw new Error('Compose 配置引用了部署目标保留的容器名');
  if (!services.length) throw new Error('Compose 配置没有可用服务');
  return services.map(([name]) => name);
}

/** 在同一目录内写入临时文件，复查旧配置后替换。全新导入通过硬链接实现不覆盖。 */
export async function putComposeFile(transport: Transport, project: ComposeProject, yaml: string, expected?: string) {
  const file = editableFile(project);
  const dir = posix.dirname(file);
  const script = [
    'set -eu',
    'umask 077',
    'dir=$1; dest=$2; expected=$3',
    'mkdir -p -- "$dir"',
    '[ "$(cd "$dir" && pwd -P)" = "$dir" ]',
    'tmp=$(mktemp "$dir/.deploy-center-compose.XXXXXXXX")',
    'trap \'rm -f -- "$tmp"\' EXIT',
    'cat > "$tmp"',
    'if [ -n "$expected" ]; then',
    '  [ ! -L "$dest" ] && [ -f "$dest" ]',
    '  sum=$(sha256sum < "$dest" | cut -d " " -f 1); [ "$sum" = "$expected" ]',
    '  chmod --reference="$dest" "$tmp"',
    '  mv -fT -- "$tmp" "$dest"',
    'else',
    '  ln -T -- "$tmp" "$dest"',
    'fi',
  ].join('\n');
  const result = await transport.exec(['sh', '-c', script, 'deploy-center-compose', dir, file, expected || ''].map(q).join(' '), {
    input: yaml, timeout: 30000,
  });
  if (result.code) throw new Error(expected
    ? '无法保存配置，文件已变化或目录不可写，请重新读取后再试'
    : '无法保存配置，文件已存在、目录不可写或目录含符号链接');
}
