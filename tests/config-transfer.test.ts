import { expect, it } from 'vitest';
import { defaultTransfer, exportData, transferDiff } from '../src/config-transfer';
import { seed, validDatabase } from '../src/model';
import { validCapacity, settingsError } from '../src/settings-validation';

it('只交换所选服务及必需依赖，不携带口令、私钥、日志或本机偏好', () => {
  const db = seed();
  const id = db.targets[0].serviceId;
  const service = db.services.find((s) => s.id === id)!;
  service.args = 'clean -Dpassword="sample-secret other"';
  service.description = '-----BEGIN PRIVATE KEY-----sample-key-----END PRIVATE KEY-----';
  db.settings.notificationSound = false;
  const data = exportData(db, { services: [id], environment: false, standalone: false, history: false });
  expect(validDatabase(data)).toBe(true);
  expect(data.services.map((s) => s.id)).toEqual([id]);
  expect(data.servers.map((s) => s.id).sort()).toEqual([...new Set(data.targets.map((t) => t.serverId))].sort());
  expect(data.targets.every((t) => t.serviceId === id)).toBe(true);
  expect(data.jdks).toEqual([]);
  expect(data.history).toEqual([]);
  expect(JSON.stringify(data)).not.toMatch(/sample-secret|sample-key|notificationSound/);
  expect(service.args).toContain('sample-secret');
});

it('按身份和正式目标位置标出冲突，展开内容不包含命令', () => {
  const db = seed();
  const incoming = exportData(db, defaultTransfer(db));
  incoming.servers[0].alias += '-other';
  incoming.targets[0].production = true;
  incoming.targets[0].directory += '/other';
  incoming.targets[0].stop = 'private-command';
  const diff = JSON.stringify(transferDiff(db, incoming));
  expect(diff).toContain('原凭据将失效');
  expect(diff).toContain('正式目标位置');
  expect(diff).not.toContain('private-command');
});

it('新容量规则统一使用百分之一 GB 精度，错误提示中文化', () => {
  expect([0, 0.001, 0.01, 0.29, 1.125, 1024, 1025].map(validCapacity))
    .toEqual([false, false, true, true, false, true, false]);
  expect(settingsError(new Error("Error invoking remote method 'deploy:apply': Error: EBUSY"))).toContain('正在使用');
  expect(settingsError(new Error('SQLITE_READONLY'))).toContain('只读');
});
