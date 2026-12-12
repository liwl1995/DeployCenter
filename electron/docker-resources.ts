import type { DockerContainerSample, DockerResourceSample } from '../src/docker-management';
import { dockerExec } from './docker-command';
import type { ReadTransport } from './ssh-read-pool';

function bytes(value: string) {
  const match = /^(\d+(?:\.\d+)?)\s*([kmgtep]?)(i?)B$/i.exec(value.trim());
  if (!match) return;
  const number = Number(match[1]) * (match[3] ? 1024 : 1000) ** ['', 'k', 'm', 'g', 't', 'e', 'p'].indexOf(match[2].toLowerCase());
  return Number.isFinite(number) ? Math.round(number) : undefined;
}
function pair(value: unknown) {
  if (typeof value !== 'string') return;
  const parts = value.split('/');
  if (parts.length !== 2) return;
  const [first, second] = parts.map(bytes);
  if (first !== undefined && second !== undefined) return [first, second] as const;
}

export async function dockerResources(transport: ReadTransport, redact: (text: string) => string): Promise<DockerResourceSample> {
  const [{ stdout }, listing] = await Promise.all([
    dockerExec(transport, ['container', 'stats', '--no-stream', '--no-trunc', '--format', '{{json .}}'],
      { timeout: 20_000, message: '无法读取容器资源用量，请检查 Docker 状态和权限。' }),
    dockerExec(transport, ['container', 'ls', '--all', '--no-trunc', '--format', '{{json .}}'], { timeout: 10000 })
      .then(({ stdout }) => {
        const containers = new Map<string, { name: string; image?: string; state: string }>();
        for (const line of stdout.split(/\r?\n/).filter((line) => line.trim())) {
          const { ID, Names, Image, State } = JSON.parse(line);
          if (typeof ID !== 'string' || !/^[a-f0-9]{64}$/.test(ID) ||
              typeof Names !== 'string' || typeof State !== 'string') return undefined;
          containers.set(ID, { name: redact(Names), image: typeof Image === 'string' ? redact(Image) : undefined, state: State });
        }
        return containers;
      }).catch(() => undefined),
  ]);
  const rows: DockerContainerSample[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const data: Record<string, unknown> = JSON.parse(line);
      const id = [data.ID, data.Container].find((value): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
      if (!id) continue;
      const cpu = typeof data.CPUPerc === 'string' && /^\d+(?:\.\d+)?%$/.test(data.CPUPerc)
        ? Number(data.CPUPerc.slice(0, -1)) : undefined;
      const memory = pair(data.MemUsage);
      const network = pair(data.NetIO);
      rows.push({ id, name: typeof data.Name === 'string' ? redact(data.Name) : id.slice(0, 12), cpu,
        memory: memory && { used: memory[0], total: memory[1] },
        network: network && { received: network[0], sent: network[1] },
      });
    } catch { /* 忽略单个容器的无效响应，保留其他容器的采样。 */ }
  }
  if (stdout.trim() && !rows.length) throw new Error('Docker 未返回可识别的容器资源数据。');
  const samples = new Map(rows.map((row) => [row.id, row]));
  return {
    sampledAt: Date.now(), listCurrent: !!listing,
    rows: listing ? [...listing].map(([id, entry]) => ({
      ...(entry.state === 'running' && samples.get(id)), id, ...entry,
    })) : rows,
  };
}
