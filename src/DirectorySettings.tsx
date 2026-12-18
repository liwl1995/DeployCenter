import { settingsError } from './settings-validation';
import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { DesktopAPI } from './platform';
import type { DataUsage, DirectoryCheck, DirectoryInfo, DirectoryNotice, ExistingDirectoryCheck, MigrationProgress } from './features';
import { Button } from './design/ui/button';
import { Field, Modal, WorkflowSteps } from './ui';
import { SettingsGroup } from './SettingsGroup';
import { storageSize } from './DataSettings';
import { migrationPercent, migrationDestinationPreview, migrationPhase } from './migration-view';

type Mode = 'migrate' | 'switch';
type Counts = Pick<ExistingDirectoryCheck, 'services' | 'targets' | 'servers' | 'history'>;
const counts: [keyof Counts, string][] = [
  ['services', '服务'], ['targets', '部署目标'], ['servers', '服务器'], ['history', '部署历史'],
];


function DirectoryComparison({ current, target }: { current?: Counts; target: ExistingDirectoryCheck }) {
  return (
    <table className="directory-comparison">
      <thead><tr><th scope="col">内容</th><th scope="col">当前目录</th><th scope="col">切换后使用</th></tr></thead>
      <tbody>
        {counts.map(([key, label]) => (
          <tr key={key}><th scope="row">{label}</th><td>{current?.[key] ?? '—'}</td><td><strong>{target[key]}</strong></td></tr>
        ))}
      </tbody>
    </table>
  );
}

export function DirectorySettings({ api, blocked, beforeMigrate, usage, currentCounts }: {
  api: DesktopAPI;
  blocked?: string;
  beforeMigrate?: () => Promise<void>;
  usage?: DataUsage | null;
  currentCounts?: Counts;
}) {
  const [inspection, setInspection] = useState<import('./features').DataInspection>();
  const [inspecting, setInspecting] = useState(false);
  const [inspectionError, setInspectionError] = useState('');
  const inspectCurrentData = async (compact = false) => {
    setInspecting(true);
    setInspectionError('');
    try {
      setInspection(await (compact ? api.compactDatabase() : api.checkDataDirectory()));
    } catch (error) {
      setInspectionError(settingsError(error));
    } finally {
      setInspecting(false);
    }
  };
  const [info, setInfo] = useState<DirectoryInfo>();
  const [input, setInput] = useState('');
  const [check, setCheck] = useState<DirectoryCheck>();
  const [existing, setExisting] = useState<ExistingDirectoryCheck>();
  const [mode, setMode] = useState<Mode>('migrate');
  const [step, setStep] = useState<'method' | 'directory' | 'review'>('method');
  const [progress, setProgress] = useState<MigrationProgress>();
  const [wizard, setWizard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState('');
  const [oldConfirm, setOldConfirm] = useState(false);
  const [oldCleanupNotice, setOldCleanupNotice] = useState('');
  const [typed, setTyped] = useState('');
  const cancelRequested = useRef(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const stageBody = useRef<HTMLDivElement>(null);
  const cancelConfirmation = useRef<HTMLButtonElement>(null);
  const currentDirectory = useRef<HTMLInputElement>(null);
  const currentDirectoryId = useId();
  const sharedUsage = usage !== undefined;
  const bytes = sharedUsage ? usage?.total : info?.bytes;
  const refresh = async () => {
    const [location, state] = await Promise.all([api.directoryInfo(!sharedUsage), api.migrationState()]);
    setInfo(location);
    setProgress(state);
  };
  useEffect(() => {
    void refresh().catch((reason) => setError(settingsError(reason)));
    return api.onEvent((event) => {
      if (event.kind === 'migration') setProgress(event.progress);
    });
  }, [api, sharedUsage]);

  const active = !!progress && ['preparing', 'copying', 'verifying'].includes(progress.state);
  const pending = progress?.state === 'pending' || !!info?.pending || !!info?.pendingSwitch;
  const finished = progress && ['failed', 'cancelled'].includes(progress.state);
  const pendingPath = info?.pendingSwitch || info?.pending || (pending ? progress?.target : undefined);
  const displayMode = info?.pendingSwitch ? 'switch' : active || pending || finished ? 'migrate' : mode;
  const index = pending ? 3 : active || finished || step === 'review' ? 2 : step === 'directory' ? 1 : 0;

  useEffect(() => {
    if (!active) {
      setConfirmCancel(false);
      setCancelling(false);
    }
  }, [active]);
  useEffect(() => {
    if (!wizard) return;
    stageBody.current?.scrollTo?.({ top: 0 });
    (active ? cancelButton.current : stageBody.current)?.focus({ preventScroll: true });
  }, [wizard, index, active]);
  useEffect(() => {
    if (confirmCancel) cancelConfirmation.current?.focus({ preventScroll: true });
  }, [confirmCancel]);

  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (reason) {
      setError(settingsError(reason));
    } finally {
      setBusy(false);
    }
  };
  const changeInput = (value: string) => {
    setInput(value);
    setCheck(undefined);
    setExisting(undefined);
    setError('');
  };
  const inspect = async (value: string, intent: Mode) => {
    setCheck(undefined);
    setExisting(undefined);
    if (intent === 'migrate') setCheck(await api.inspectDirectory(value.trim()));
    else setExisting(await api.inspectExistingDirectory(value.trim()));
  };
  const open = () => {
    if (!active && !pending) {
      setStep('method');
      setMode('migrate');
      setProgress(undefined);
      changeInput('');
    }
    setError('');
    setWizard(true);
  };
  const choose = () => void action(async () => {
    const selected = await api.choose('directory');
    if (!selected) return;
    changeInput(selected);
    await inspect(selected, mode);
  });
  const start = () => void action(async () => {
    if (!check?.valid || blocked) return;
    cancelRequested.current = false;
    setProgress({
      state: 'preparing', copied: 0, total: bytes || 0, files: 0, totalFiles: 0,
      message: '正在准备迁移，原目录保留。', target: check.path,
    });
    try {
      await beforeMigrate?.();
      if (cancelRequested.current) {
        setProgress({
          state: 'cancelled', copied: 0, total: 0, files: 0, totalFiles: 0,
          message: '迁移已取消，继续使用原目录。',
        });
        return;
      }
      setProgress(await api.migrateDirectory(input.trim()));
      await refresh();
    } catch (reason) {
      const latest = await api.migrationState().catch(() => undefined);
      setProgress(latest?.target === check.path && (latest.state === 'failed' || latest.state === 'cancelled') ? latest : {
        state: cancelRequested.current ? 'cancelled' : 'failed',
        copied: 0, total: 0, files: 0, totalFiles: 0, message: String(reason), target: check.path,
      });
    }
  });
  const cancelMigration = () => {
    setConfirmCancel(false);
    cancelRequested.current = true;
    setCancelling(true);
    void api.cancelMigration().catch((reason) => {
      setError(settingsError(reason));
      setCancelling(false);
    });
  };
  const switchTo = () => void action(async () => {
    if (!existing || blocked) return;
    await beforeMigrate?.();
    try {
      await api.switchDirectory(existing.path, existing.proof);
    } catch (reason) {
      setExisting(undefined);
      setStep('directory');
      throw reason;
    }
    setInfo((value) => value && { ...value, pendingSwitch: existing.path });
    await refresh();
  });
  const enterSwitch = (value: string) => {
    setWizard(true);
    setMode('switch');
    setStep('directory');
    setProgress(undefined);
    changeInput(value);
    void action(() => inspect(value, 'switch'));
  };
  const close = () => {
    if (!active && !busy) {
      setWizard(false);
      setError('');
    }
  };
  const dismissNotice = (notice: DirectoryNotice) => void action(async () => {
    await api.dismissDirectoryNotice(notice);
    setInfo((current) => current && { ...current,
      [notice === 'migration' ? 'migrationNoticeDismissed' : 'switchNoticeDismissed']: true });
    currentDirectory.current?.focus({ preventScroll: true });
  });
  const dismissButton = (notice: DirectoryNotice, label: string) => (
    <Button size="icon-compact" variant="ghost" type="button" aria-label={label} title={label}
      disabled={busy} onClick={() => dismissNotice(notice)}><X size={15} /></Button>
  );
  const pct = progress ? migrationPercent(progress) : 0;
  return (
    <>
      <SettingsGroup title="数据位置" panelClassName="settings-panel-content"
        action={<Button variant="neutral" size="compact" disabled={!!blocked && !active && !pending} onClick={open}>
          {pending ? '查看待重启操作' : active ? '查看迁移进度' : '更换数据目录'}
        </Button>}>
        <div className="field">
          <div className="field-label"><label htmlFor={currentDirectoryId}>当前目录</label></div>
          <div className="directory-path">
            <input id={currentDirectoryId} ref={currentDirectory} readOnly value={info?.path || '读取中…'} title={info?.path} />
            <Button type="button" variant="link" size="compact" disabled={!info?.path}
              onClick={() => void api.openDataDir()}>打开目录</Button>
          </div>
        </div>
        <div className="directory-maintenance" role="group" aria-label="检查与维护">
          <div className="settings-action-row">
            <span>检查与维护</span>
            <div className="row wrap end">
              <Button type="button" variant="neutral" size="compact" disabled={!!blocked || busy || inspecting}
                onClick={() => void inspectCurrentData()}>检查数据目录</Button>
              <Button type="button" variant="neutral" size="compact" disabled={!!blocked || busy || inspecting}
                onClick={() => void inspectCurrentData(true)}>整理数据库</Button>
            </div>
          </div>
          {inspecting && <p role="status" className="note">正在处理数据库…</p>}
          {inspectionError && <p role="alert" className="warning">{inspectionError}</p>}
          {inspection && <div className="stack">
            <p role="status" className="note">数据库{inspection.valid ? '检查通过' : '需要核实'} · 占用 {storageSize(inspection.databaseBytes)}
              {' · 空闲页 ' + storageSize(inspection.reclaimableBytes)}
              {inspection.reclaimed !== undefined && ' · 已释放 ' + storageSize(inspection.reclaimed)}</p>
            {!!inspection.issues.length && <ul>{inspection.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
          </div>}
        </div>
        {blocked && <p className="warning" role="status">{blocked}</p>}
        {active && <p className="notice mt" role="status">{migrationPhase(progress.state)} · {pct}%</p>}
        {pending && (
          <div className="notice mt">
            <strong>等待重启</strong>
            <p className="path">{pendingPath}</p>
            <p className="note">重启前暂停配置和部署写入。</p>
            <Button variant="link" size="compact" disabled={busy} onClick={() => void action(() => api.restart())}>
              重启并复核
            </Button>
          </div>
        )}
        {info?.previous && !info.migrationNoticeDismissed && !pending && (
          <div className="notice mt">
            <div className="directory-notice-heading">
              <strong>原数据副本仍保留</strong>{dismissButton('migration', '关闭旧副本提醒')}
            </div>
            <p className="path">{info.previous}</p>
            <p className="note">核对新目录里的配置、历史和凭据后，可以清理已核对的旧文件。</p>
            <div className="row">
              {!info.previousKept && <Button variant="neutral" size="compact" disabled={busy}
                onClick={() => void action(async () => { await api.keepOldData(); await refresh(); })}>保留旧目录（默认）</Button>}
              <Button variant="link" size="compact" disabled={busy || !!blocked} onClick={() => {
                setTyped(''); setError(''); setOldCleanupNotice(''); setOldConfirm(true);
              }}>查看清理范围</Button>
            </div>
          </div>
        )}
        {info?.switchedFrom && !info.switchNoticeDismissed && !pending && (
          <div className="notice mt">
            <div className="directory-notice-heading">
              <strong>上一个数据目录</strong>{dismissButton('switch', '关闭上一个数据目录提醒')}
            </div>
            <p className="path">{info.switchedFrom}</p>
            <Button variant="link" size="compact" disabled={busy || !!blocked} onClick={() => enterSwitch(info.switchedFrom!)}>
              切回此目录…
            </Button>
          </div>
        )}
        {oldCleanupNotice && <p className="notice" role="status">{oldCleanupNotice}</p>}
        {!wizard && !oldConfirm && error && <p role="alert" className="warning">{error}</p>}
      </SettingsGroup>
      {wizard && (
        <Modal title="更换数据目录" wide size="directory" closeDisabled={active || busy} onClose={close}
          footer={<>
            {active ? (
              confirmCancel ? <>
                <Button ref={cancelConfirmation} variant="neutral" size="compact" onClick={() => setConfirmCancel(false)}>
                  继续迁移
                </Button>
                <Button variant="danger" size="compact" onClick={cancelMigration}>确认取消迁移</Button>
              </> : <Button ref={cancelButton} busy={cancelling} variant="neutral" size="compact"
                disabled={cancelling} onClick={() => setConfirmCancel(true)}>取消迁移</Button>
            ) : pending ? (
              <><Button variant="neutral" size="compact" disabled={busy} onClick={close}>稍后重启</Button>
                <Button variant="default" size="compact" busy={busy} onClick={() => void action(() => api.restart())}>重启并复核</Button></>
            ) : finished ? (
              <><Button variant="neutral" size="compact" onClick={close}>关闭</Button>
                <Button variant="default" size="compact" onClick={() => {
                  setProgress(undefined); changeInput(''); setStep('directory');
                }}>重新选择目录</Button></>
            ) : (
              <>{step !== 'method' && <Button className="directory-back" variant="neutral" size="compact" disabled={busy}
                  onClick={() => setStep(step === 'review' ? 'directory' : 'method')}>上一步</Button>}
                <Button variant="neutral" size="compact" disabled={busy} onClick={close}>取消</Button>
                {step === 'method' ? <Button variant="default" size="compact" onClick={() => setStep('directory')}>下一步</Button>
                  : step === 'review' ? <Button variant="default" size="compact" busy={busy} disabled={!existing || !!blocked} onClick={switchTo}>确认切换</Button>
                  : mode === 'switch' ? <Button variant="default" size="compact" disabled={busy || !existing || !!blocked} onClick={() => setStep('review')}>下一步</Button>
                  : <Button variant="default" size="compact" busy={busy} disabled={!check?.valid || !!blocked} onClick={start}>开始迁移</Button>}
              </>
            )}
          </>}>
          <WorkflowSteps className="directory-steps" label="更换数据目录步骤" current={index}
            labels={['方式', '目录', displayMode === 'migrate' ? '迁移' : '确认', '待重启']} />
          <div className="directory-stage" key={index + ':' + (finished ? progress.state : '')} tabIndex={-1} ref={stageBody}>
            {active ? (
              <>
                <p className="note">正在迁移到 <span className="path">{progress.target}</span></p>
                <div className="migration-progress">
                  <div className="row directory-progress-heading"><strong>{cancelling ? '正在取消迁移…' : migrationPhase(progress.state)}</strong><strong>{pct}%</strong></div>
                  <div className="update-progress" data-downloading={!cancelling || undefined}
                    role="progressbar" aria-label="数据迁移总进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                    <span className="update-progress-fill" style={{ width: pct + '%' }} />
                  </div>
                  <p className="note" aria-live="polite">
                    {progress.state === 'verifying'
                      ? '已校验 ' + (progress.verifiedFiles || 0) + ' / ' + progress.totalFiles + ' 个文件'
                      : '已复制 ' + progress.files + ' / ' + progress.totalFiles + ' 个文件'}
                  </p>
                  {progress.currentFile && <p className="path note">{progress.currentFile}</p>}
                  {(progress.bytesPerSecond || progress.remainingSeconds !== undefined) && <p className="note">
                    {progress.bytesPerSecond ? storageSize(progress.bytesPerSecond) + '/秒' : ''}
                    {progress.bytesPerSecond && progress.remainingSeconds !== undefined ? ' · ' : ''}
                    {progress.remainingSeconds !== undefined ? '本阶段预计剩余 ' + Math.ceil(progress.remainingSeconds) + ' 秒' : ''}
                  </p>}
                </div>
                {confirmCancel && <p className="notice" role="status">
                  取消后将尝试清理本次复制的文件。无法安全清理的文件会保留，并提示所在位置。
                </p>}
              </>
            ) : pending ? (
              <>
                <strong>{displayMode === 'switch' ? '已确认切换，等待重启' : '复制和校验完成，等待重启'}</strong>
                <div className="notice"><p className="note">新数据目录</p><p className="path">{pendingPath}</p></div>
                <p className="note">重启时会复核目标目录。当前目录仍保留，重启前暂停配置和部署写入。</p>
              </>
            ) : finished ? (
              <div className="notice" role="status">
                <h3>{progress.state === 'cancelled' ? '迁移已取消' : '迁移未完成'}</h3>
                <p>{progress.message}</p>
              </div>
            ) : step === 'method' ? (
              <>
                <p className="note">请选择如何更换数据目录。</p>
                <div className="directory-methods" role="radiogroup" aria-label="更换方式">
                  {([
                    ['migrate', '迁移当前数据', '复制当前的配置、历史和文件，校验通过后重启生效。原目录保留。'],
                    ['switch', '使用已有数据目录', '重启后使用目标目录的数据。两个目录各自保留。'],
                  ] as const).map(([value, label, detail]) => (
                    <label key={value}>
                      <input type="radio" name="directory-mode" checked={mode === value}
                        onChange={() => { setMode(value); changeInput(''); }} />
                      <span>
                        <strong>{label}</strong><small className="note">{detail}</small>
                        {value === 'migrate' && bytes !== undefined && <small className="note">
                          当前目录占用 {storageSize(bytes)}
                        </small>}
                      </span>
                    </label>
                  ))}
                </div>
              </>
            ) : step === 'review' && existing ? (
              <>
                <p className="note">原目录 <span className="path">{info?.path}</span></p>
                <p className="note">切换到 <span className="path">{existing.path}</span></p>
                {existing.warnings.length > 0 && <div className="notice">{existing.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div>}
                <DirectoryComparison current={currentCounts} target={existing} />
                <p className="note">当前目录保留，之后可以切回。已保存的 SSH 凭据可能需要重新输入。</p>
              </>
            ) : (
              <>
                <p className="note">当前目录 <span className="path">{info?.path}</span></p>
                <Field label={mode === 'migrate' ? '选择上级目录' : '选择已有数据目录'}
                  hint={mode === 'migrate' ? '在所选位置下使用 DeployCenter 子目录。' : '请选择直接包含 deploy-center.sqlite 的目录。'}>
                  <div className="path-input">
                    <input aria-label={mode === 'migrate' ? '选择上级目录' : '选择已有数据目录'} value={input}
                      disabled={busy} onChange={(event) => changeInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && input.trim() && !busy) {
                          event.preventDefault();
                          void action(() => inspect(input, mode));
                        }
                      }} />
                    <Button type="button" variant="neutral" size="compact" disabled={busy || !!blocked} onClick={choose}>浏览…</Button>
                    <Button type="button" variant="neutral" size="compact" disabled={busy || !input.trim()}
                      onClick={() => void action(() => inspect(input, mode))}>检查目录</Button>
                  </div>
                </Field>
                {mode === 'migrate' && input.trim() && (
                  <div className="notice">
                    <p className="note">最终数据目录</p>
                    <p className="path" data-testid="migration-final-path">{check?.path || migrationDestinationPreview(input)}</p>
                  </div>
                )}
                {busy && <p role="status" className="note">正在检查目录…</p>}
                {check?.valid && (
                  <div role="status">
                    <strong className="directory-check-good">目录检查通过</strong>
                    <p className="note">可用 {storageSize(check.available)} · 预计需要 {storageSize(check.required)}</p>
                  </div>
                )}
                {check && !check.valid && <div className="warning directory-check-warning" role="status">
                  <strong>目录不可用</strong>
                  {check.errors.map((item) => <p key={item}>{item}</p>)}
                  {check.hasExistingDatabase && <Button variant="link" size="compact" disabled={!!blocked || busy}
                    onClick={() => enterSwitch(check.path)}>改为使用该目录</Button>}
                </div>}
                {existing && <p role="status" className="directory-check-good">已识别数据目录，数据库检查通过</p>}
              </>
            )}
            {error && <p className="warning" role="alert">{error}</p>}
          </div>
        </Modal>
      )}
      {oldConfirm && info?.previous && (
        <Modal title="确认删除旧数据副本" returnFocus={currentDirectory.current ?? undefined} closeDisabled={busy}
          onClose={() => { if (!busy) setOldConfirm(false); }}
          footer={<>
            <Button variant="neutral" size="compact" disabled={busy} onClick={() => setOldConfirm(false)}>保留</Button>
            <Button variant="danger" size="compact" busy={busy} disabled={typed !== info.previous} onClick={() => void action(async () => {
              const removed = await api.removeOldData(typed);
              setInfo((value) => value && { ...value, previous: undefined, previousBytes: undefined });
              setOldCleanupNotice(removed ? '已清理旧数据副本。' : '已清理迁移清单中的文件。未核对内容保留在：' + typed);
              setOldConfirm(false);
              await refresh();
            })}>删除已核对的旧副本</Button>
          </>}>
          <p className="warning">将永久删除与迁移清单一致的文件，约 {info.previousBytes === undefined ? '无法读取' : storageSize(info.previousBytes)}。其余文件会留在原目录。</p>
          <p className="path">{info.previous}</p>
          <Field label="输入完整旧目录路径确认">
            <input data-autofocus value={typed} onChange={(event) => setTyped(event.target.value)} />
          </Field>
          {error && <p className="warning" role="alert">{error}</p>}
        </Modal>
      )}
    </>
  );
}
