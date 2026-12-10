import { Button } from './design/ui/button';
import { useEffect, useState, type ReactNode, type Ref } from 'react';
import type { ArtifactPolicy } from './model';
import type { CleanupKind, CleanupPlan, DataUsage } from './features';
import type { DesktopAPI } from './platform';
import { PreferenceChoice } from './PreferenceChoice';
import { SettingsGroup } from './SettingsGroup';
import { Field, Modal } from './ui';

export const storageSize = (bytes: number) =>
  bytes < 1024 ** 2
    ? (bytes / 1024).toFixed(1) + ' KB'
    : bytes < 1024 ** 3
      ? (bytes / 1024 ** 2).toFixed(1) + ' MB'
      : (bytes / 1024 ** 3).toFixed(2) + ' GB';
const defaults: ArtifactPolicy = { mode: 'success', maxCount: 5, maxGB: 1, failedDays: 7 };
const cleanupActions = [
  ['artifacts', '部署 JAR 快照'],
  ['temporary', '任务临时文件'],
  ['installer-temp', '安装器残留'],
  ['installer-backups', '已完成升级的备份'],
  ['image-packages', '本机镜像包'],
  ['old-builds', '旧版安装包构建文件'],
] as const;
const cleanupImpacts: Partial<Record<CleanupKind, string>> = {
  temporary: '正在执行、取消中或待核实的任务文件会保留。',
  'installer-temp': '仅包含已识别且超过保留期的旧安装器解包文件。其他运行时临时文件会保留。',
  'installer-backups': '只清理已标记成功的升级备份。未确认的恢复副本和旧版保留副本会保留。',
  'image-packages': '任务记录和日志会保留。清理后的镜像包需要重新构建才能导入。',
  'old-builds': '只清理数据目录里能识别的旧版发布附件和打包中间文件。已安装程序和应用下载的更新包会保留。',
};
export function DataSettings({
  api,
  section = 'all',
  historyFields,
  usageRef,
  policy,
  onPolicy,
  onUsage,
}: {
  api: DesktopAPI;
  section?: 'all' | 'usage' | 'retention';
  historyFields?: ReactNode;
  usageRef?: Ref<HTMLDListElement>;
  policy?: ArtifactPolicy;
  onPolicy: (policy: ArtifactPolicy) => void;
  onUsage?: (usage: DataUsage) => void;
}) {
  const [usage, setUsage] = useState<DataUsage>();
  const [value, setValue] = useState({ ...defaults, ...policy });
  const [plan, setPlan] = useState<CleanupPlan>();
  const [busy, setBusy] = useState(false);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const refresh = async () => {
    setLoadingUsage(true);
    try {
      const value = await api.dataUsage();
      setUsage(value);
      onUsage?.(value);
    } finally {
      setLoadingUsage(false);
    }
  };
  useEffect(() => {
    if (section !== 'retention') void refresh().catch((e) => setError(String(e)));
  }, [api, section]);
  useEffect(() => setValue({ ...defaults, ...policy }), [policy]);
  const preview = async (kind: CleanupKind) => {
    setBusy(true);
    setError('');
    setResult('');
    try {
      setPlan(await api.previewCleanup(kind, kind === 'policy' ? value : undefined));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setError('');
    try {
      const r = await api.applyCleanup(plan.token, true);
      if (r.policy) onPolicy(r.policy);
      setPlan(undefined);
      setResult(
        '已清理 ' +
          r.files +
          ' 个文件' +
          (r.directories ? '和 ' + r.directories + ' 个目录' : '') +
          '，释放 ' +
          storageSize(r.bytes) +
          (r.warnings.length ? '。部分文件已保留：' + r.warnings.join('；') : '。'),
      );
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const availableCleanup = cleanupActions.flatMap(([kind, label]) => {
    const estimate = usage?.cleanupEstimates?.[kind];
    return estimate && (estimate.files || estimate.directories) ? [{ kind, label, estimate }] : [];
  });
  return (
    <SettingsGroup
      title={
        section === 'usage'
          ? '存储占用与清理'
          : section === 'retention'
            ? '保留规则'
            : '数据占用与产物保留'
      }
      panelClassName="settings-panel-content"
      action={
        section !== 'retention' && (
          <Button
            variant="link" size="compact"
            disabled={busy || loadingUsage}
            onClick={() => {
              setError('');
              void refresh().catch((e) => setError(String(e)));
            }}
          >
            刷新占用
          </Button>
        )
      }
    >
      {section === 'retention' && (
        <p className="muted">配置历史和部署 JAR 快照的保留范围。远程备份独立管理。</p>
      )}
      {section !== 'retention' && !usage && loadingUsage && <p className="muted" role="status">正在统计占用…</p>}
      {section !== 'retention' && usage && (
        <>
          <dl className="storage-usage" ref={usageRef}>
            <div className="storage-usage-total">
              <dt>数据目录总占用</dt>
              <dd>{storageSize(usage.total)}</dd>
            </div>
            {(
              [
                ['数据库', usage.database],
                ['完整日志', usage.logs],
                ['部署 JAR 快照', usage.artifacts],
                ['任务临时文件', usage.temporary],
                ['运行时临时文件', usage.runtimeTemporary || 0],
                ['迁移与数据库备份', usage.backups],
                ['更新安装包', usage.updates || 0],
                ['运行缓存', usage.runtime || 0],
                ['升级安装备份', usage.installerBackups || 0],
                ['镜像包与任务记录', usage.imageFiles || 0],
                ['旧版安装包构建文件', usage.oldBuilds || 0],
                ['其他文件', usage.other],
              ] as const
            ).filter(([, bytes]) => bytes > 0).map(([label, bytes]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{storageSize(bytes)}</dd>
              </div>
            ))}
          </dl>
          {usage.legacy.pending && (
            <div className="notice" role="status">
              <strong>发现旧版产物，需要你确认后清理</strong>
              <p>
                已识别旧产物 {storageSize(usage.legacy.bytes)}，其中成功任务占{' '}
                {storageSize(usage.legacy.successBytes)}
                。建议先清理成功任务的产物；失败和中断任务默认保留。
              </p>
              <Button
                variant="neutral" size="compact"
                disabled={busy}
                onClick={() => void preview('legacy-success')}
              >
                查看旧版成功产物清理范围
              </Button>
            </div>
          )}
          {!!usage.legacy.warnings.length && (
            <div className="notice mt">
              <strong>有 {usage.legacy.warnings.length} 项内容已保留，请检查</strong>
              {usage.legacy.warnings.map((w, i) => (
                <p className="note" key={i}>
                  {w}
                </p>
              ))}
            </div>
          )}
        </>
      )}
      {section !== 'usage' && (
        <section className="retention-policy">
          {historyFields}
          <h3>部署 JAR 快照</h3>
          <PreferenceChoice
            label="产物保留方式"
            value={value.mode}
            onValueChange={(mode) => setValue((current) => ({ ...current, mode }))}
            items={[
              { value: 'success', label: '任务成功后删除（默认）' },
              { value: 'count', label: '保留最近 N 个不同的 JAR' },
              { value: 'size', label: '按总占用上限' },
            ]}
          />
          <div className="form-grid mt">
            {value.mode === 'count' && (
              <Field label="保留不同 JAR 的数量">
                <input
                  type="number"
                  min="1"
                  max="10000"
                  value={value.maxCount}
                  onChange={(e) => setValue({ ...value, maxCount: Number(e.target.value) })}
                />
              </Field>
            )}
            {value.mode === 'size' && (
              <Field label="产物占用上限（GB）">
                <input
                  type="number"
                  min="0.01"
                  max="1024"
                  step="0.1"
                  value={value.maxGB}
                  onChange={(e) => setValue({ ...value, maxGB: Number(e.target.value) })}
                />
              </Field>
            )}
            <Field
              label="失败或取消任务产物保留天数"
              hint="运行中、取消中和中断待核实的任务始终保留；受保护产物可能使占用超过设置上限。"
            >
              <input
                type="number"
                min="1"
                max="3650"
                value={value.failedDays}
                onChange={(e) => setValue({ ...value, failedDays: Number(e.target.value) })}
              />
            </Field>
          </div>
          <div className="row wrap mt">
            <Button
              variant="default" size="compact"
              disabled={busy}
              onClick={() => void preview('policy')}
            >
              预览并应用保留策略
            </Button>
          </div>
        </section>
      )}
      {section !== 'retention' && usage && (
        <div className="maintenance-area">
          {availableCleanup.length ? (
            <>
              <h3>可清理项目</h3>
              <ul className="storage-cleanup-list">
                {availableCleanup.map(({ kind, label, estimate }) => (
                  <li key={kind}>
                    <span>{label}</span>
                    <span className="note">
                      {estimate.bytes > 0
                        ? '可释放 ' + storageSize(estimate.bytes)
                        : estimate.files > 0 ? estimate.files + ' 个文件' : estimate.directories + ' 个空目录'}
                    </span>
                    <Button variant="neutral" size="compact" disabled={busy || loadingUsage} aria-label={'清理' + label}
                      onClick={() => void preview(kind)}>
                      预览
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : <p className="note">暂无可清理项目</p>}
        </div>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      {result && (
        <p className="note" role="status">
          {result}
        </p>
      )}
      {plan && (
        <Modal
          title={plan.kind === 'policy' ? '确认应用产物保留策略' : '确认清理本机文件'}
          onClose={() => {
            if (!busy) setPlan(undefined);
          }}
        >
          <p>
            将删除 {plan.files} 个文件{!!plan.directories && `和 ${plan.directories} 个目录`}，预计释放 <strong>{storageSize(plan.bytes)}</strong>。
            {plan.protected > 0 &&
              '有 ' + plan.protected + ' 项正在受任务或保留期限保护，不会删除。'}
          </p>
          {!!plan.tasks.length && (
            <>
              <p className="warning">
                以下任务将不能再使用原固定产物重试。需要重新构建或选择现有
                JAR；历史元数据和远程备份保留。
              </p>
              <ul>
                {plan.tasks.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </>
          )}
          {cleanupImpacts[plan.kind] && <p>{cleanupImpacts[plan.kind]}</p>}
          {plan.warnings.map((w, i) => (
            <p key={i} className="note">
              {w}
            </p>
          ))}
          <div className="row end mt">
            <Button variant="neutral" size="compact" disabled={busy} onClick={() => setPlan(undefined)}>
              取消
            </Button>
            <Button busy={busy}
              data-autofocus
              variant="default" size="compact"
              disabled={busy || (plan.kind !== 'policy' && plan.kind !== 'legacy-success' && !plan.files && !plan.directories)}
              onClick={() => void apply()}
            >
              确认应用
            </Button>
          </div>
        </Modal>
      )}
    </SettingsGroup>
  );
}

export function LegacyArtifactReview({
  api,
  usage,
  onClose,
}: {
  api: DesktopAPI;
  usage: DataUsage;
  onClose: () => void;
}) {
  const [plan, setPlan] = useState<CleanupPlan>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal
      title="升级后首次检查本地产物"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <p>
        已识别旧版产物 {storageSize(usage.legacy.bytes)}，其中成功任务占{' '}
        {storageSize(usage.legacy.successBytes)}。建议清理成功任务的产物，减少数据目录占用。
      </p>
      <p>
        失败、中断或无法确认来源的内容会保留。历史信息和远程备份不受影响；未经确认不会删除旧产物。
      </p>
      {usage.legacy.warnings.map((w, i) => (
        <p className="note" key={i}>
          {w}
        </p>
      ))}
      {plan && (
        <p>
          本次将删除 {plan.files} 个文件，预计释放 <strong>{storageSize(plan.bytes)}</strong>
          。受影响任务：{plan.tasks.join('、') || '无'}。
        </p>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="row end mt">
        <Button variant="neutral" size="compact" disabled={busy} onClick={onClose}>
          暂不清理
        </Button>
        <Button
          variant="default" size="compact"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError('');
            void (async () => {
              try {
                if (!plan) setPlan(await api.previewCleanup('legacy-success'));
                else {
                  await api.applyCleanup(plan.token, true);
                  onClose();
                }
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          {plan ? '确认清理成功任务产物' : '查看建议清理范围'}
        </Button>
      </div>
    </Modal>
  );
}
