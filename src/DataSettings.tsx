import { Button } from './design/ui/button';
import { ToastContext } from './Toast';
import { settingsError, validCapacity } from './settings-validation';
import { useContext, useMemo, useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import type { ArtifactPolicy } from './model';
import type { ArtifactRetentionApplied, CleanupKind, CleanupPlan, DataUsage } from './features';
import type { DesktopAPI } from './platform';
import { SettingsGroup } from './SettingsGroup';
import { Modal } from './ui';
import { RetentionFooter, retentionAppliedTime, useRetentionEstimate } from './retention-view';

export const storageSize = (bytes: number) =>
  bytes < 1024 ** 2
    ? (bytes / 1024).toFixed(1) + ' KB'
    : bytes < 1024 ** 3
      ? (bytes / 1024 ** 2).toFixed(1) + ' MB'
      : (bytes / 1024 ** 3).toFixed(2) + ' GB';
const defaults: ArtifactPolicy = { mode: 'success', maxCount: 5, maxGB: 1, failedDays: 7 };
const artifactModes = [
  ['success', '任务成功后删除本机副本', '成功后自动清理本机副本，最省空间。相关任务不能再「用原产物重试」，回滚仍使用服务器备份。'],
  ['count', '保留最近', '按内容去重，只留最新的若干份，便于在本机回看和快速重新部署。'],
  ['size', '总占用不超过', '超出上限时从最旧的副本开始清理。受保护的副本可能使占用超过上限。'],
] as const;
const storageGroups = [
  { key: 'deployment', label: '部署与日志', details: [['logs', '完整日志'], ['artifacts', '部署 JAR 快照']] },
  { key: 'runtime', label: '应用与缓存', details: [['database', '数据库'], ['runtime', '运行缓存'], ['temporary', '任务临时文件'], ['runtimeTemporary', '运行时临时文件']] },
  { key: 'backups', label: '备份', details: [['backups', '迁移与数据库备份'], ['installerBackups', '升级安装备份']] },
  { key: 'packages', label: '镜像与安装包', details: [['updates', '更新安装包'], ['imageFiles', '镜像包与任务记录'], ['oldBuilds', '旧版安装包构建文件']] },
  { key: 'other', label: '其他', details: [['other', '其他文件']] },
] as const;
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
  usageRef, onDirty,
  policy,
  onPolicy,
  onUsage,
  disabled = false,
  retentionRevision = 0,
}: {
  api: DesktopAPI;
  section?: 'all' | 'usage' | 'retention';
  historyFields?: ReactNode;
  onDirty?: (dirty: boolean) => void;
  usageRef?: Ref<HTMLDivElement>;
  policy?: ArtifactPolicy;
  onPolicy: (policy: ArtifactPolicy) => void;
  onUsage?: (usage: DataUsage) => void;
  disabled?: boolean;
  retentionRevision?: number;
}) {
  const [usage, setUsage] = useState<DataUsage>();
  const [value, setValue] = useState({ ...defaults, ...policy });
  const [artifactApplied, setArtifactApplied] = useState<ArtifactRetentionApplied>();
  const [plan, setPlan] = useState<CleanupPlan>();
  const [choosingCleanup, setChoosingCleanup] = useState(false);
  const [cleanupKind, setCleanupKind] = useState<CleanupKind>();
  const cleanupGroup = useId();
  const artifactGroup = useId();
  const policyPreviewButton = useRef<HTMLButtonElement>(null);
  const cleanupChoice = useRef<HTMLInputElement>(null);
  const previewSummary = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [loadingCleanup, setLoadingCleanup] = useState(false);
  const [cleanupEstimates, setCleanupEstimates] = useState<DataUsage['cleanupEstimates']>();
  const [error, setError] = useState('');
  const notify = useContext(ToastContext);
  const usageRequest = useRef(0);
  const [details, setDetails] = useState<string[]>([]);
  const currentPolicy = { ...defaults, ...policy };
  // 无效的非活动草稿只留在编辑区，不能阻止其他策略应用。
  const draft = useMemo(() => ({
    ...value,
    maxCount: value.mode === 'count' || (Number.isInteger(value.maxCount) && value.maxCount >= 1 && value.maxCount <= 10000)
      ? value.maxCount : policy?.maxCount ?? defaults.maxCount,
    maxGB: value.mode === 'size' || validCapacity(value.maxGB)
      ? value.maxGB : validCapacity(policy?.maxGB ?? 0) ? policy!.maxGB : defaults.maxGB,
  }), [value, policy]);
  const dirtyPolicy = draft.mode !== currentPolicy.mode || draft.failedDays !== currentPolicy.failedDays ||
    draft.maxCount !== currentPolicy.maxCount || draft.maxGB !== currentPolicy.maxGB;
  useEffect(() => { onDirty?.(dirtyPolicy); }, [onDirty, dirtyPolicy]);
  const validPolicy = Number.isInteger(draft.failedDays) && draft.failedDays >= 1 && draft.failedDays <= 3650 &&
    Number.isInteger(draft.maxCount) && draft.maxCount >= 1 && draft.maxCount <= 10000 && validCapacity(draft.maxGB);
  const estimatePolicy = useCallback(() => api.estimateArtifactRetention(draft), [api, draft, retentionRevision]);
  const artifactEstimate = useRetentionEstimate(section !== 'usage' && validPolicy && !disabled
    ? estimatePolicy : undefined);
  const snapshotEstimate = artifactEstimate?.value;
  const snapshotProtection = snapshotEstimate?.protected ? `（其中 ${snapshotEstimate.protected} 份受保护）` : '';
  const refresh = async (force = false) => {
    const request = ++usageRequest.current;
    setLoadingUsage(true);
    try {
      const value = await api.dataUsage({ refresh: force });
      if (request !== usageRequest.current) return;
      setUsage(value);
      onUsage?.(value);
    } catch (error) {
      if (request === usageRequest.current) notify('error', '统计失败', settingsError(error));
    } finally {
      if (request === usageRequest.current) setLoadingUsage(false);
    }
  };
  useEffect(() => {
    if (section !== 'retention') void refresh();
    return () => { usageRequest.current++; };
  }, [api, section, retentionRevision]);
  useEffect(() => setValue({ ...defaults, ...policy }), [policy?.mode, policy?.maxCount, policy?.maxGB, policy?.failedDays]);
  useEffect(() => {
    if (section === 'usage') return;
    let current = true;
    void api.retentionApplications?.().then((value) => {
      if (current) setArtifactApplied((previous) => previous ?? value.artifact);
    }).catch(() => {});
    return () => { current = false; };
  }, [api, section]);
  useEffect(() => {
    if (plan) previewSummary.current?.focus();
    else if (choosingCleanup && cleanupKind) cleanupChoice.current?.focus();
  }, [plan, choosingCleanup]);
  const closeCleanup = () => {
    setPlan(undefined);
    setChoosingCleanup(false);
    setCleanupKind(undefined);
    setError('');
  };
  const openCleanup = async () => {
    setError('');
    setCleanupKind(undefined);
    setChoosingCleanup(true);
    setLoadingCleanup(true);
    setCleanupEstimates(undefined);
    try {
      const value = await api.dataUsage({ includeCleanup: true });
      setCleanupEstimates(value.cleanupEstimates);
    } catch (e) {
      setError(settingsError(e));
    } finally {
      setLoadingCleanup(false);
    }
  };
  const preview = async (kind: CleanupKind) => {
    setBusy(true);
    setError('');
    setDetails([]);
    try {
      setPlan(await api.previewCleanup(kind, kind === 'policy' ? draft : undefined));
    } catch (e) {
      if (kind === 'policy') notify('error', '无法预览保留规则', settingsError(e));
      else setError(settingsError(e));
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
      if (r.policy) {
        setValue(r.policy);
        if (r.appliedAt !== undefined) setArtifactApplied({ policy: r.policy, appliedAt: r.appliedAt, files: r.files, bytes: r.bytes });
        onPolicy(r.policy);
      }
      closeCleanup();
      const summary = '已删除 ' + r.files + ' 个文件、' + (r.directories ?? 0) + ' 个目录，释放 ' + storageSize(r.bytes) +
        '，受保护 ' + (r.protected ?? plan.protected) + '，跳过 ' + (r.skipped ?? 0) + '，失败 ' + (r.failed ?? r.warnings.length);
      notify(r.warnings.length ? 'warning' : 'success',
        (r.policy ? '规则已应用，' : '') + (r.warnings.length ? '部分内容已保留' : r.files || r.directories ? '清理完成' : '无需清理'), summary);
      if (r.warnings.length) setDetails([summary, ...r.warnings.map(settingsError)]);
      if (section !== 'retention') await refresh();
    } catch (e) {
      setError(settingsError(e));
    } finally {
      setBusy(false);
    }
  };
  const availableCleanup = cleanupActions.flatMap<{ kind: CleanupKind; label: string; summary: string }>(([kind, label]) => {
    const estimate = cleanupEstimates?.[kind];
    if (!estimate || (!estimate.files && !estimate.directories)) return [];
    const summary = estimate.bytes > 0
      ? '预计释放 ' + storageSize(estimate.bytes)
      : estimate.files > 0 ? estimate.files + ' 个文件' : estimate.directories + ' 个空目录';
    return [{ kind, label, summary }];
  });
  if (usage?.legacy.pending && usage.legacy.bytes > 0)
    availableCleanup.push({
      kind: 'legacy-success',
      label: '旧版成功任务快照',
      summary: usage.legacy.successBytes > 0
        ? '预计释放 ' + storageSize(usage.legacy.successBytes)
        : '核对保留范围',
    });
  const groups = usage ? storageGroups.map(({ key, label, details }) => {
    const items = details.map(([field, name]) => ({ name, bytes: usage[field] ?? 0 })).filter(({ bytes }) => bytes > 0);
    return { key, label, items, bytes: items.reduce((total, item) => total + item.bytes, 0) };
  }).filter(({ bytes }) => bytes > 0) : [];
  const selectedCleanup = availableCleanup.find(({ kind }) => kind === cleanupKind);
  return (
    <SettingsGroup
      title={
        section === 'usage'
          ? '存储占用与清理'
          : section === 'retention'
            ? '保留规则'
            : '数据占用与产物保留'
      }
      panelClassName={section === 'retention' ? 'settings-retention-panel' : 'settings-panel-content'}
      action={
        section !== 'retention' && (
          <div className="row">
          <Button
            variant="link" size="compact"
            disabled={busy || loadingUsage}
            onClick={() => {
              setError('');
              void refresh(true);
            }}
          >
            刷新
          </Button>
          <Button variant="neutral" size="compact" disabled={!usage || busy || loadingUsage || loadingCleanup}
            onClick={() => void openCleanup()}>
            清理
          </Button>
          </div>
        )
      }
    >
      {section !== 'retention' && !usage && loadingUsage && <p className="muted" role="status">正在统计占用…</p>}
      {section !== 'retention' && usage && (
        <>
          <div className="storage-overview" ref={usageRef}>
            <div className="storage-overview-total">
              <span>数据目录总占用</span>
              <strong>{storageSize(usage.total)}</strong>
              {loadingUsage ? <small className="note" role="status">正在更新…</small>
                : usage.measuredAt && <small className="note">统计于 {new Date(usage.measuredAt).toLocaleString()}</small>}
            </div>
            {groups.length > 0 && (
              <div className="storage-overview-bar" aria-hidden="true">
                {groups.map(({ key, label, bytes }) => (
                  <span key={key} data-storage={key} style={{ flexGrow: bytes }}
                    title={label + ' · ' + storageSize(bytes)} />
                ))}
              </div>
            )}
            {groups.length > 0 && <dl className="storage-overview-legend">
              {groups.map(({ key, label, bytes }) => (
                <div key={key} data-storage={key}>
                  <dt>{label}</dt>
                  <dd>{storageSize(bytes)}</dd>
                </div>
              ))}
            </dl>}
          </div>
          {groups.length > 0 && (
            <details className="storage-details">
              <summary>占用明细</summary>
              <dl className="storage-usage">
                {groups.flatMap(({ items }) => items).map(({ name, bytes }) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{storageSize(bytes)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          {usage.legacy.pending && (
            <div className="notice" role="status">
              <strong>发现旧版产物，需要你确认后清理</strong>
              <p>
                已识别旧产物 {storageSize(usage.legacy.bytes)}，其中成功任务占{' '}
                {storageSize(usage.legacy.successBytes)}
                。建议先清理成功任务的产物；失败和中断任务默认保留。
              </p>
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
        <div className="retention-policy">
          {historyFields}
          <section className="retention-card artifact-retention-card">
          <header><h3>产物快照（JAR）</h3><p className="note">部署使用的本机 JAR 副本，用于任务重试和历史回看。清理范围仅限本机。</p></header>
          <div className="retention-options" role="radiogroup" aria-label="产物保留方式">
            {artifactModes.map(([mode, label, detail]) => {
              const optionId = `${artifactGroup}-${mode}`;
              const chooseMode = () => setValue((current) => current.mode === mode ? current : { ...current, mode });
              return <div key={mode} data-selected={value.mode === mode} onClick={(event) => {
                if (!busy && !(event.target as HTMLElement).closest('label, input, .retention-unit')) chooseMode();
              }}>
                <input id={optionId} type="radio" name={artifactGroup} checked={value.mode === mode}
                  disabled={busy} onChange={chooseMode} />
                <div className="retention-option-content">
                  <div className="retention-option-line">
                    <label htmlFor={optionId}>{label}</label>
                    {mode === 'success' && <span className="retention-default">默认</span>}
                    {mode === 'count' && <span className="retention-unit">
                      <input type="number" aria-label="保留不同 JAR 的数量" min="1" max="10000"
                        value={value.maxCount || ''} readOnly={busy}
                        onChange={(e) => setValue({ ...value, mode: 'count', maxCount: Number(e.target.value) })} />
                      <span>个不同内容的 JAR</span>
                      {value.maxCount !== defaults.maxCount && <Button variant="link" size="compact" disabled={busy}
                        onClick={() => setValue({ ...value, maxCount: defaults.maxCount })}>恢复默认</Button>}
                    </span>}
                    {mode === 'size' && <span className="retention-unit">
                      <input type="number" aria-label="产物占用上限（GB）" min="0.01" max="1024" step="0.01"
                        value={value.maxGB || ''} readOnly={busy}
                        onChange={(e) => setValue({ ...value, mode: 'size', maxGB: Number(e.target.value) })} />
                      <span>GB</span>
                      {value.maxGB !== defaults.maxGB && <Button variant="link" size="compact" disabled={busy}
                        onClick={() => setValue({ ...value, maxGB: defaults.maxGB })}>恢复默认</Button>}
                    </span>}
                  </div>
                  {mode === 'size' && value.mode === mode && !validCapacity(value.maxGB) &&
                    <p role="alert" className="warning">请输入 0.01–1024 GB，最多两位小数。</p>}
                  <p className="note retention-option-detail">{detail}</p>
                </div>
              </div>;
            })}
          </div>
          <div className="retention-shared-field">
            <label htmlFor={`${artifactGroup}-failed`}>失败、取消或中断</label>
            <span className="retention-unit">
              <input id={`${artifactGroup}-failed`} type="number" min="1" max="3650" value={value.failedDays || ''}
                aria-describedby={`${artifactGroup}-failed-hint`} readOnly={busy}
                onChange={(e) => setValue({ ...value, failedDays: Number(e.target.value) })} />
              <span>天后清理</span>
              {value.failedDays !== defaults.failedDays && <Button variant="link" size="compact" disabled={busy}
                onClick={() => setValue({ ...value, failedDays: defaults.failedDays })}>恢复默认</Button>}
            </span>
            <p id={`${artifactGroup}-failed-hint`} className="note">
              三种方式都适用。应用时清理一次，任务结束或启动时按规则清理。中断待核实的快照始终保留。
            </p>
          </div>
          <RetentionFooter dirty={dirtyPolicy} estimate={!validPolicy ? '请输入有效的保留范围。'
            : disabled ? '任务结束后可试算。' : artifactEstimate?.failed ? '打开预览可检查清理范围。'
              : !snapshotEstimate ? '正在试算…'
                : snapshotEstimate.files ? `预计清理 ${snapshotEstimate.files} 份快照，释放约 ${storageSize(snapshotEstimate.bytes)}。保留 ${snapshotEstimate.totalFiles - snapshotEstimate.files} 份${snapshotProtection}。`
                  : `按当前设置无需清理。已登记 ${snapshotEstimate.totalFiles} 份快照，共 ${storageSize(snapshotEstimate.totalBytes)}${snapshotProtection}。`}
            applied={artifactApplied && <>最近应用 {retentionAppliedTime(artifactApplied.appliedAt)} · {artifactApplied.policy.mode === 'count'
              ? `最多 ${artifactApplied.policy.maxCount} 份` : artifactApplied.policy.mode === 'size'
                ? `上限 ${artifactApplied.policy.maxGB} GB` : '成功后删除'} · 失败或取消保留 {artifactApplied.policy.failedDays} 天 · 已清理 {artifactApplied.files} 份，释放 {storageSize(artifactApplied.bytes)}</>}
            actions={<>
              {dirtyPolicy && <Button variant="link" size="compact" disabled={busy} onClick={() => {
                setValue(currentPolicy); setError('');
              }}>还原</Button>}
              <Button ref={policyPreviewButton} variant={dirtyPolicy ? 'default' : 'neutral'} size="compact"
                aria-disabled={busy || disabled || !dirtyPolicy || !validPolicy} onClick={() => {
                  if (!busy && !disabled && dirtyPolicy && validPolicy) void preview('policy');
                }}>
                {dirtyPolicy ? '预览并应用' : '没有更改'}
              </Button>
            </>}
          />
          </section>
          <p className="note">运行中、取消中和中断待核实的任务受保护，实际占用可能超过设定范围。清理仅影响本机，远程备份独立管理。</p>
        </div>
      )}
      {error && !choosingCleanup && !plan && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      {!!details.length && <details><summary>查看清理结果</summary>
        {details.map((item, i) => <p key={i} className="note">{item}</p>)}
      </details>}
      {(choosingCleanup || plan) && (
        <Modal
          title={!plan ? '选择清理类型' : plan.kind === 'policy' ? '确认应用产物保留策略' : '确认清理本机文件'}
          closeDisabled={busy}
          returnFocus={plan?.kind === 'policy' ? policyPreviewButton.current ?? undefined : undefined}
          onClose={closeCleanup}
          footer={<>
            <Button variant="neutral" size="compact" disabled={busy} onClick={() => {
              if (choosingCleanup && plan) {
                setPlan(undefined);
                setError('');
              } else closeCleanup();
            }}>
              {choosingCleanup && plan ? '返回选择' : '取消'}
            </Button>
            {plan ? (
              <Button busy={busy} variant="default" size="compact"
                disabled={busy || (plan.kind !== 'policy' && plan.kind !== 'legacy-success' && !plan.files && !plan.directories)}
                onClick={() => void apply()}>
                {plan.kind === 'policy' ? '确认应用' : '确认清理'}
              </Button>
            ) : (
              <Button busy={busy} variant="default" size="compact" disabled={busy || loadingCleanup || !selectedCleanup}
                onClick={() => selectedCleanup && void preview(selectedCleanup.kind)}>
                预览清理
              </Button>
            )}
          </>}
        >
          {plan ? <>
          <div ref={previewSummary} tabIndex={-1}>
            {plan?.policy && <p>应用后执行一次清理。{plan.policy.mode === 'count' ? '保留最近 ' + plan.policy.maxCount + ' 份' :
              plan.policy.mode === 'size' ? '总占用不超过 ' + plan.policy.maxGB + ' GB' : '任务成功后删除本机副本'}，失败或中断保留 {plan.policy.failedDays} 天。</p>}
            {selectedCleanup && <><strong>{selectedCleanup.label}</strong><br /></>}
            将删除 {plan.files} 个文件{!!plan.directories && `和 ${plan.directories} 个目录`}，预计释放 <strong>{storageSize(plan.bytes)}</strong>。
            {plan.protected > 0 &&
              '有 ' + plan.protected + ' 项正在受任务或保留期限保护，不会删除。'}
          </div>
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
          </> : loadingCleanup ? <p className="muted" role="status">正在检查可清理项目…</p>
            : availableCleanup.length ? (
            <div className="storage-cleanup-list" role="radiogroup" aria-label="清理类型">
              {availableCleanup.map(({ kind, label, summary }) => (
                <label key={kind}>
                  <input type="radio" name={cleanupGroup} value={kind} checked={kind === cleanupKind}
                    ref={kind === cleanupKind ? cleanupChoice : undefined}
                    disabled={busy} onChange={() => setCleanupKind(kind)} />
                  <span>{label}</span>
                  <small className="note">{summary}</small>
                </label>
              ))}
            </div>
          ) : <p className="muted">暂无可清理项目</p>}
          {error && <p className="warning" role="alert">{error}</p>}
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
  usage: DataUsage['legacy'];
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
        已识别旧版产物 {storageSize(usage.bytes)}，其中成功任务占{' '}
        {storageSize(usage.successBytes)}。建议清理成功任务的产物，减少数据目录占用。
      </p>
      <p>
        失败、中断或无法确认来源的内容会保留。历史信息和远程备份不受影响；未经确认不会删除旧产物。
      </p>
      {usage.warnings.map((w, i) => (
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
                setError(settingsError(e));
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
