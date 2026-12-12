import path from 'node:path';
import { shellQuote as quote, type Target } from '../src/model';
import type { JavaResources, ServerResources } from '../src/operations';
import { dockerExec, dockerCommand } from './docker-command';
import type { ReadTransport } from './ssh-read-pool';
import javaProbe from './java-resources.sh';

const number = (value?: string) => {
  const converted = Number(value);
  return value?.trim() && Number.isFinite(converted) && converted >= 0 ? converted : undefined;
};

function fields(text: string) {
  return text.trimEnd().split(/\r?\n/).map((line) => line.split('\t'));
}

export async function serverResources(transport: ReadTransport, directory: string): Promise<ServerResources> {
  const result = await transport.exec('sh -s', {
    input: 'TARGET_DIR=' + quote(directory) + '\n' + hostProbe,
    timeout: 12_000, maxOutput: 8192,
  });
  if (result.code) throw new Error('无法读取服务器资源，请检查连接和服务器权限。');
  const sample: ServerResources = { kind: 'server', sampledAt: Date.now() };
  for (const [kind, first, second, third] of fields(result.stdout)) {
    const value = number(first);
    const total = number(second);
    if (kind === 'cpu' && value !== undefined && value <= 100) sample.cpu = value;
    if (kind === 'memory' && value !== undefined && total && value <= total)
      sample.memory = { used: value * 1024, total: total * 1024 };
    if (kind === 'disk' && value !== undefined && total && third)
      sample.disk = { used: value * 1024, total: total * 1024, mount: third };
    if (kind === 'load' && value !== undefined && total !== undefined && number(third) !== undefined)
      sample.load = [value, total, Number(third)];
    if (kind === 'uptime') sample.uptime = value;
    if (kind === 'disk-missing') sample.diskIssue = '部署目录不存在或当前用户无法访问。';
  }
  return sample;
}

const hostProbe = `export LC_ALL=C
if [ -r /proc/stat ]; then
  awk '/^cpu / {total=$2+$3+$4+$5+$6+$7+$8+$9; printf "%.0f %.0f\\n", total, $5+$6; exit}' /proc/stat
  sleep 0.4
  awk '/^cpu / {total=$2+$3+$4+$5+$6+$7+$8+$9; printf "%.0f %.0f\\n", total, $5+$6; exit}' /proc/stat
fi | awk 'NR==1 {total=$1; idle=$2} NR==2 && $1>total {printf "cpu\\t%.2f\\n", 100*(1-($2-idle)/($1-total))}'
awk '/^MemTotal:/ {total=$2} /^MemAvailable:/ {available=$2; found=1} END {
  if (found && total>=available) printf "memory\\t%d\\t%d\\n", total-available,total
}' /proc/meminfo 2>/dev/null
awk 'NR==1 {printf "load\\t%s\\t%s\\t%s\\n",$1,$2,$3}' /proc/loadavg 2>/dev/null
awk 'NR==1 {printf "uptime\\t%s\\n",$1}' /proc/uptime 2>/dev/null
if [ -d "$TARGET_DIR" ]; then
  df -k --output=used,size,target -- "$TARGET_DIR" 2>/dev/null | awk 'NR==2 {
    used=$1; size=$2; sub(/^[[:space:]]*[0-9]+[[:space:]]+[0-9]+[[:space:]]+/, "")
    if (size>0) printf "disk\\t%s\\t%s\\t%s\\n",used,size,$0
  }'
else
  printf 'disk-missing\\n'
fi
exit 0
`;

type ContainerState = { id: string; running: boolean; ports?: Record<string, { HostIp: string; HostPort: string }[] | null> };

function mappingList(ports: ContainerState['ports']) {
  return Object.entries(ports ?? {}).flatMap(([port, bindings]) =>
    Array.isArray(bindings) && /^\d+\/(tcp|udp|sctp)$/.test(port)
      ? bindings.filter(({ HostPort }) => /^\d+$/.test(HostPort)).map(({ HostIp, HostPort }) =>
        (HostIp.includes(':') ? '[' + HostIp + ']' : HostIp || '*') + ':' + HostPort + ' → ' + port)
      : []);
}

export async function javaResources(transport: ReadTransport, target: Target): Promise<JavaResources> {
  const container = target.mode === 'docker';
  const sample: JavaResources = { kind: 'java', sampledAt: Date.now(), source: container ? 'container' : 'host',
    state: 'not-found', candidates: [] };
  let command = 'sh -s';
  if (container) {
    if (!target.container.trim()) throw new Error('请先配置目标的 Docker 容器名称。');
    const template = '{"id":{{json .Id}},"running":{{json .State.Running}},"ports":{{json .NetworkSettings.Ports}}}';
    const inspected = await dockerExec(transport, ['container', 'inspect', '--format', template, '--', target.container],
      { timeout: 10_000, message: '无法查看目标容器，请检查容器和 Docker 权限。' });
    const state: ContainerState = JSON.parse(inspected.stdout);
    if (!/^[a-f0-9]{64}$/.test(state.id) || typeof state.running !== 'boolean')
      throw new Error('服务器未返回有效的容器状态。');
    sample.mappings = mappingList(state.ports);
    if (!state.running) return { ...sample, state: 'stopped' };
    command = dockerCommand(['container', 'exec', '-i', '--', state.id, 'sh', '-s']);
  }
  const jar = container ? target.containerJar : path.posix.join(target.directory, target.fileName);
  if (!jar.startsWith('/')) throw new Error('请先配置目标 JAR 的完整路径。');
  const result = await transport.exec(command, {
    input: 'TARGET_JAR=' + quote(jar) + '\n' + javaProbe, timeout: 12_000, maxOutput: 16384,
  });
  if (result.code) throw new Error(container
    ? '无法读取容器内进程，请确认容器正在运行且提供 sh。'
    : '无法读取服务器进程，请检查连接和权限。');
  for (const [kind, value, second, third] of fields(result.stdout)) {
    if ((kind === 'exact' || kind === 'candidate') && /^\d+$/.test(value)) sample.candidates.push(Number(value));
    if (kind === 'live' && /^\d+$/.test(value)) sample.pid = Number(value);
    if (kind === 'facts') {
      sample.uptime = number(value);
      sample.cpu = number(second);
      const rss = number(third);
      if (rss !== undefined) sample.rss = rss * 1024;
    }
    if (kind === 'heap') {
      const parsed = /^(\d+)([kmgt]?)$/i.exec(value || '');
      if (parsed) sample.maxHeap = Number(parsed[1]) * 1024 ** ['', 'k', 'm', 'g', 't'].indexOf(parsed[2].toLowerCase());
    }
    if (kind === 'version' && /^[\w.+-]{1,80}$/.test(value)) sample.version = value;
    if (kind === 'port' && /^(tcp|udp)$/.test(value) && /^[\w.:%*\[\]-]+$/.test(second))
      (sample.ports ??= []).push(second + '/' + value);
  }
  sample.state = sample.pid ? 'matched' : sample.candidates.length ? 'ambiguous' : 'not-found';
  if (sample.ports) sample.ports = [...new Set(sample.ports)];
  sample.sampledAt = Date.now();
  return sample;
}
