import { ToastContext } from './Toast';
import { settingsError } from './settings-validation';
import { useContext, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './design/ui/button';
import { storageSize } from './DataSettings';
import type { HistoryRetentionApplied, HistoryRetentionPolicy, HistoryRetentionPreview } from './features';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { pruneHistory } from './records';
import { Field, Modal } from './ui';
import { RetentionFooter, retentionAppliedTime, useRetentionEstimate } from './retention-view';

const ranges = [[0, '不按时间清理'], [30, '最近 30 天'], [90, '最近 90 天'],
  [180, '最近 180 天'], [365, '最近 1 年']] as const;
const rangeFor = (days: number) => ranges.some(([value]) => value === days) ? String(days) : 'custom';

/** 编辑保留规则时只改草稿，避免自动保存把中间值当作清理指令。 */
export function HistoryRetention({ api, db, disabled, onApplyLocal, onApplied, onDirty }: {
  api?: DesktopAPI;
  db: Database;
  disabled: boolean;
  onApplyLocal: (policy: HistoryRetentionPolicy) => void;
  onDirty?: (dirty: boolean) => void;
  onApplied?: () => void;
}) {
  const currentLimit = db.settings.historyLimit;
  const currentDays = db.settings.historyDays ?? 0;
  const [limit, setLimit] = useState(String(currentLimit));
  const [days, setDays] = useState(String(currentDays));
  const [range, setRange] = useState(() => rangeFor(currentDays));
  const [plan, setPlan] = useState<HistoryRetentionPreview>();
  const [applied, setApplied] = useState<HistoryRetentionApplied>();
  const [busy, setBusy] = useState(false);
  const previewButton = useRef<HTMLButtonElement>(null);
  const effectiveDays = range === 'custom' ? days : range;
  const policy = { historyLimit: Number(limit), historyDays: Number(effectiveDays) };
  const valid =
    /^[0-9]+$/.test(limit) && policy.historyLimit >= 0 && policy.historyLimit <= 10000 &&
    /^[0-9]+$/.test(effectiveDays) && policy.historyDays <= 3650 && (range !== 'custom' || policy.historyDays >= 1);
  const changed = limit !== String(currentLimit) || effectiveDays !== String(currentDays);
  const notify = useContext(ToastContext);
  useEffect(() => { onDirty?.(changed); }, [changed, onDirty]);
  const localEstimate = useCallback((draft: HistoryRetentionPolicy): Omit<HistoryRetentionPreview, 'token'> => {
    const cutoff = draft.historyDays ? Date.now() - draft.historyDays * 86400000 : -Infinity;
    return { records: db.history.length - pruneHistory({ ...db,
      settings: { ...db.settings, ...draft },
      history: db.history.filter((entry) => Date.parse(entry.time) >= cutoff),
    }).history.length, tasks: 0, logBytes: 0 };
  }, [db]);
  const readEstimate = useCallback(async () => {
    const draft = { historyLimit: Number(limit), historyDays: Number(effectiveDays) };
    return api?.estimateHistoryRetention?.(draft) ?? localEstimate(draft);
  }, [api, limit, effectiveDays, localEstimate]);
  const estimate = useRetentionEstimate(valid && !disabled ? readEstimate : undefined);
  useEffect(() => {
    let current = true;
    void api?.retentionApplications?.().then((value) => {
      if (current) setApplied((previous) => previous ?? value.history);
    }).catch(() => {});
    return () => { current = false; };
  }, [api]);
  const restore = () => {
    setLimit(String(currentLimit));
    setDays(String(currentDays));
    setRange(rangeFor(currentDays));
  };
  const run = async (action: () => Promise<void>, closePreview = false) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setPlan(undefined);
      notify('error', '保留规则操作失败', settingsError(e));
    } finally {
      setBusy(false);
      if (closePreview) setPlan(undefined);
    }
  };
  return (
    <section className="retention-card">
      <header><h3>部署历史</h3><p className="note">已应用的规则在启动和任务结束时用于清理本机部署记录及日志。</p></header>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!valid || !changed || disabled || busy) return;
        void run(async () => setPlan(api ? await api.previewHistoryRetention(policy) : { token: '', ...localEstimate(policy) }));
      }}>
        <div className="settings-fields">
          <Field label="历史保留条数" hint="按目标记录计数。填 0 为无上限，可设置 1–10000 条。">
            <input type="number" min="0" max="10000" required value={limit}
              readOnly={busy} onChange={(event) => setLimit(event.target.value)} />
          </Field>
          <Field label="保留时间">
            <select value={range} disabled={busy} onChange={(event) => setRange(event.target.value)}>
              {ranges.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              <option value="custom">自定义</option>
            </select>
          </Field>
          {range === 'custom' && <Field label="自定义保留天数">
            <input type="number" min="1" max="3650" required value={days}
              readOnly={busy} onChange={(event) => setDays(event.target.value)} />
          </Field>}
        </div>
        {valid && policy.historyLimit === 0 && <p className="note">目标记录条数无上限。</p>}
        <RetentionFooter dirty={changed} estimate={!valid ? '请输入有效的保留条数和天数。'
          : disabled ? '任务结束后可试算。' : estimate?.failed ? '暂时无法试算，请打开预览重试。'
            : estimate?.value ? `预计移除 ${estimate.value.records} 条目标记录、${estimate.value.tasks} 个任务及 ${estimate.value.releases ?? 0} 份清单摘要，释放约 ${storageSize(estimate.value.logBytes)} 日志空间。`
              : '正在试算…'}
          applied={applied && <>最近应用 {retentionAppliedTime(applied.appliedAt)} · {applied.policy.historyLimit ? applied.policy.historyLimit + ' 条' : '无上限'} · {applied.policy.historyDays ? `${applied.policy.historyDays} 天` : '不按时间清理'} · 已移除 {applied.records} 条记录，释放 {storageSize(applied.logBytes)} 日志空间</>}
          actions={<>
            {changed && <Button type="button" variant="link" size="compact" disabled={busy} onClick={restore}>还原</Button>}
            <Button ref={previewButton} type="submit" variant={changed ? 'default' : 'neutral'} size="compact"
              aria-disabled={!changed || !valid || disabled || busy}>
              {changed ? '预览并应用' : '没有更改'}
            </Button>
          </>}
        />
      </form>
      {plan && (
        <Modal title="确认应用历史保留规则" onClose={() => setPlan(undefined)} closeDisabled={busy}
          returnFocus={previewButton.current ?? undefined}
          footer={<>
            <Button variant="neutral" onClick={() => setPlan(undefined)} disabled={busy}>返回</Button>
            <Button busy={busy} disabled={busy || disabled} onClick={() => void run(async () => {
              if (api) {
                const result = await api.applyHistoryRetention(plan.token, true);
                setApplied(result);
                notify(result.failed ? 'warning' : 'success', '历史保留规则已应用',
                  result.records || result.tasks || result.releases ? '已移除 ' + result.records + ' 条目标记录、' + result.tasks + ' 个任务及 ' + (result.releases ?? 0) + ' 份清单摘要，释放 ' + storageSize(result.logBytes) +
                    (result.failed ? '，有 ' + result.failed + ' 个日志文件未删除' : '') : '无需清理');
                onApplied?.();
              }
              else onApplyLocal(policy);
            }, true)}>应用历史保留规则</Button>
          </>}>
          <p>{policy.historyLimit ? '保留最近 ' + policy.historyLimit + ' 条目标记录' : '目标记录条数无上限'}{policy.historyDays ? '，最长 ' + policy.historyDays + ' 天' : ''}。</p>
          <p>预计移除 {plan.records} 条目标记录、{plan.tasks} 个任务的记录和 {plan.releases ?? 0} 份清单摘要，释放约 {storageSize(plan.logBytes)} 日志空间。</p>
          <p>被移除的任务可能失去完整日志和本机产物重试入口。远程备份保持原样。</p>
        </Modal>
      )}
    </section>
  );
}
