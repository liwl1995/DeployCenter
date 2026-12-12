// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { newTargetTemplate } from '../src/defaults';
import { dockerResources } from '../electron/docker-resources';
import { javaResources, serverResources } from '../electron/remote-resources';
import type { ReadTransport } from '../electron/ssh-read-pool';

const response = (stdout: string) => ({ code: 0, stdout, stderr: '' });
const transport = (exec: ReadTransport['exec']): ReadTransport => ({ exec, connect: async () => {}, close: () => {} });

it('服务器资源按实际挂载点解析，保留缺失字段而不补零', async () => {
  const exec = vi.fn<ReadTransport['exec']>().mockResolvedValue(response(
    'cpu\t2.4\nmemory\t1024\t4096\ndisk\t2048\t4096\t/mount with spaces\nload\t0.0\t0.1\t0.2\n',
  ));
  const sample = await serverResources(transport(exec), "/opt/it's an app");
  expect(exec.mock.calls[0][1]?.input).toContain("TARGET_DIR='/opt/it'\\''s an app'");
  expect(sample).toMatchObject({
    cpu: 2.4, memory: { used: 1048576, total: 4194304 },
    disk: { used: 2097152, total: 4194304, mount: '/mount with spaces' }, load: [0, 0.1, 0.2],
  });
  expect(sample.uptime).toBeUndefined();
});

it('Java 按目标路径查询，遇到多个候选不返回单个进程的指标', async () => {
  const exec = vi.fn<ReadTransport['exec']>()
    .mockResolvedValueOnce(response('exact\t19\nexact\t21\n'))
    .mockResolvedValueOnce(response('exact\t19\nlive\t19\nfacts\t121.2\t2.5\t1024\nheap\t1g\nversion\t21.0.5\nport\ttcp\t[::]:8080\n'));
  const target = { ...newTargetTemplate('service', 'server'), mode: 'jar' as const, directory: '/opt/work space', fileName: 'app.jar' };
  await expect(javaResources(transport(exec), target)).resolves.toMatchObject({ source: 'host', state: 'ambiguous', candidates: [19, 21] });
  await expect(javaResources(transport(exec), target)).resolves.toMatchObject({
    state: 'matched', pid: 19, uptime: 121.2, cpu: 2.5, rss: 1048576, maxHeap: 1073741824,
    version: '21.0.5', ports: ['[::]:8080/tcp'],
  });
  expect(exec.mock.calls[0][1]?.input).toContain("TARGET_JAR='/opt/work space/app.jar'");
});

it('容器端口映射单独保留，容器停止时不执行进程探测', async () => {
  const exec = vi.fn<ReadTransport['exec']>().mockResolvedValue(response(JSON.stringify({
    id: 'b'.repeat(64), running: false, ports: { '8080/tcp': [{ HostIp: '::1', HostPort: '8443' }], '80/tcp': null },
  })));
  const target = { ...newTargetTemplate('service', 'server'), mode: 'docker' as const, container: 'test-java' };
  await expect(javaResources(transport(exec), target)).resolves.toMatchObject({
    source: 'container', state: 'stopped', mappings: ['[::1]:8443 → 8080/tcp'],
  });
  expect(exec).toHaveBeenCalledTimes(1);
});

it('Docker 一次采样保留有效容器，分别解析十进制网络量与二进制内存', async () => {
  const exec = vi.fn<ReadTransport['exec']>().mockResolvedValueOnce(response([
    'missing container',
    JSON.stringify({ ID: 'c'.repeat(64), Name: 'test', CPUPerc: '101.2%', MemUsage: '2 MiB / 1 GiB', NetIO: '8 kB / 2 MB' }),
    JSON.stringify({ ID: 'd'.repeat(64), Name: 'starting', CPUPerc: '--', MemUsage: '-- / --' }),
  ].join('\n'))).mockResolvedValueOnce(response([
    { ID: 'c'.repeat(64), Names: 'test', Image: 'fixture', State: 'running' },
    { ID: 'd'.repeat(64), Names: 'starting', Image: 'fixture', State: 'running' },
    { ID: 'e'.repeat(64), Names: 'stopped', Image: 'fixture', State: 'exited' },
  ].map((entry) => JSON.stringify(entry)).join('\n')));
  const result = await dockerResources(transport(exec), (value) => value);
  expect(result.rows).toMatchObject([
    { name: 'test', cpu: 101.2, memory: { used: 2097152, total: 1073741824 }, network: { received: 8000, sent: 2000000 } },
    { name: 'starting', state: 'running', cpu: undefined, memory: undefined },
    { name: 'stopped', state: 'exited' },
  ]);
  expect(result.listCurrent).toBe(true);
  expect(exec.mock.calls.map(([command]) => command)).toEqual([
    expect.stringContaining("'stats'"), expect.stringContaining("'ls'"),
  ]);
});
