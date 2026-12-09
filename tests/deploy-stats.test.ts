import { describe, expect, it } from 'vitest';
import { deployStats, matchesHistoryTarget, statsDayNumber, type HistoryScope } from '../src/deploy-stats';
import { createTask, toHistory } from '../src/engine';
import { summarizeTask } from '../src/history-model';
import { seed, type TargetStatus } from '../src/model';

const all: HistoryScope = {
  service: 'all',
  server: 'all',
  environment: 'all',
  date: { from: '', to: '' },
};

function task(id: string, statuses: TargetStatus[], day = 10) {
  const db = seed();
  const service = db.services[0];
  const targets = statuses.map((_, i) => ({
    ...db.targets.find((target) => target.serviceId === service.id)!,
    id: 'target-' + i,
    serverId: db.servers[i % db.servers.length].id,
    name: '环境 ' + i,
  }));
  const result = createTask(db, service, targets, {}, 'existing');
  result.id = id;
  result.started = new Date(2026, 10, day, 12).toISOString();
  result.status = 'partial';
  result.targets.forEach((target, i) => {
    target.status = statuses[i];
    target.elapsed = (i + 1) * 10;
  });
  return result;
}

describe('部署统计', () => {
  it('按目标结果计数，包含健康未验证和失败耗时，独立统计其他状态', () => {
    const deployment = task('deploy', [
      'success',
      'unverified',
      'failed',
      'unknown',
      'cancelled',
      'skipped',
    ]);
    const rollback = task('rollback', ['success']);
    rollback.operation = 'rollback';
    const trial = task('trial', ['success']);
    trial.dryRun = true;
    const blocked = task('build', ['skipped']);
    blocked.buildSteps[0].status = 'failed';
    deployment.status = 'interrupted';
    const history = [...toHistory(deployment), ...toHistory(rollback)];
    const stats = deployStats(
      [...history, history[0]],
      [deployment, rollback, trial, blocked].map(summarizeTask),
      all,
    );
    expect(stats).toMatchObject({ total: 3, success: 1, unverified: 1, failed: 1, rollback: 1, average: 20, longest: 30 });
    expect(stats.rate).toBeCloseTo(66.6667, 3);
    expect(stats.excluded).toEqual({
      rollback: 1,
      dryRun: 1,
      interrupted: 1,
      unknown: 1,
      cancelled: 1,
      skipped: 1,
      buildFailed: 1,
    });
    expect(stats.groups[0]).toMatchObject({ total: 3, rollback: 1, average: 20, longest: 30 });
  });

  it('服务器与环境必须匹配同一目标，且日期范围包含两端', () => {
    const deployment = task('deploy', ['success', 'failed']);
    const [first, second] = toHistory(deployment);
    expect(first.server.id).not.toBe(second.server.id);
    const scope = { ...all, server: first.server.id, environment: second.target.name };
    const summary = summarizeTask(deployment);
    expect(
      summary.targets?.some((target) => matchesHistoryTarget(target.serverId, target.name, scope)),
    ).toBe(false);
    expect(deployStats([first, second], [summary], scope).rate).toBeNull();
    const date = { from: '2026-11-10', to: '2026-11-10' };
    expect(
      deployStats([first, second], [summary], { ...scope, environment: first.target.name, date })
        .total,
    ).toBe(1);
  });

  it('按天保留实际记录，失败按已记录的阶段和原因汇总', () => {
    const first = toHistory(task('first', ['failed', 'failed'], 10));
    first[0].error = '自定义部署错误\n下一行';
    first[0].steps[0].status = 'failed';
    first[1].steps[0].status = 'failed';
    first[1].steps.find((step) => step.key === 'start')!.status = 'failed';
    first[1].steps.find((step) => step.key === 'start')!.label = '启动服务';
    first[1].steps[0].status = 'success';
    const last = toHistory(task('last', ['success'], 12));
    const stats = deployStats([...first, ...last], [], all);
    expect(stats.failures).toEqual(
      expect.arrayContaining([
        { reason: '自定义部署错误', count: 1 },
        { reason: '服务启动失败', count: 1 },
      ]),
    );
    expect(stats.stages).toEqual(expect.arrayContaining([
      { reason: '上传与校验', count: 1 },
      { reason: '切换', count: 1 },
    ]));
    expect(stats.byDay.get(statsDayNumber('2026-11-10'))).toMatchObject({ failed: 2, success: 0 });
    expect(stats.byDay.has(statsDayNumber('2026-11-11'))).toBe(false);
    expect(stats.byDay.get(statsDayNumber('2026-11-12'))).toMatchObject({ failed: 0, success: 1 });
  });

  it('耗时构成使用同一批已部署样本，区分跳过和缺失时间，并支持按目标统计', () => {
    const history = toHistory(task('deploy', ['success', 'unverified', 'success', 'failed']));
    history[0].steps = [{ key: 'upload', label: '上传', status: 'success', elapsed: 20 },
      { key: 'backup', label: '备份', status: 'skipped' }];
    history[1].steps = [{ key: 'upload', label: '上传', status: 'success', elapsed: 10 },
      { key: 'backup', label: '备份', status: 'success', elapsed: 6 }];
    history[2].steps = [{ key: 'upload', label: '上传', status: 'success' }];
    history[3].steps = [{ key: 'upload', label: '上传', status: 'failed', elapsed: 200 }];
    const stats = deployStats(history, [], { ...all, service: history[0].service.id });
    expect(stats.durationSamples).toBe(2);
    expect(stats.duration.find((row) => row.label === '上传与校验')?.average).toBe(15);
    expect(stats.duration.find((row) => row.label === '备份')?.average).toBe(3);
    expect(stats.groups.map((row) => row.id)).toEqual(expect.arrayContaining(history.map((row) => row.target.id)));
  });

  it('热力图允许显示更早的日期，概览耗时和服务筛选仍使用当前范围', () => {
    const [before] = toHistory(task('before', ['success'], 1));
    const [current] = toHistory(task('current', ['success'], 10));
    const [other] = toHistory(task('other', ['failed'], 2));
    before.elapsed = 300;
    other.service.id = 'other-service';
    const stats = deployStats([before, current, other], [], {
      ...all, service: current.service.id, date: { from: '2026-11-10', to: '2026-11-10' },
    }, { from: '2026-01-01', to: '2026-11-10' });
    expect(stats).toMatchObject({ total: 1, average: 10, longest: 10 });
    expect(stats.byDay.get(statsDayNumber('2026-11-01'))?.success).toBe(1);
    expect(stats.byDay.has(statsDayNumber('2026-11-02'))).toBe(false);
  });
});
