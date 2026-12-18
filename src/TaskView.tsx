import { Button } from './design/ui/button';
import { deploymentStage, deploymentStages, stepNames as names } from './step-names';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CircleAlert, Clock3, LoaderCircle, LocateFixed, Square } from 'lucide-react';
import { desktop } from './platform';
import { Badge, Card, Demo, download } from './ui';
import { MoreMenu, type MenuAction } from './EntityActions';
import { useTaskClock } from './task-clock';
import { UploadProgress } from './UploadProgress';
import type { DeploymentLog } from './deployment-log';
import { TaskStageStrip, taskStageIcons as icons } from './TaskStageStrip';
import { NativeLogPanel } from './NativeLogPanel';
import { VirtualLogs } from './LogViewer';
import { diagnostics } from './validation';
import { seconds, type RunTarget, type Task } from './model';
import { failureAdvice, operationLabel, taskResult } from './presentation';
import type { DiagnosticKind } from './features';
import { workspaceIcons } from './design/shell/workspace-icons';

const TaskIcon = workspaceIcons.task;

const targetStatus: Record<RunTarget['status'], string> = {
  pending: '等待',
  running: '进行中',
  success: '成功',
  unverified: '健康未验证',
  failed: '失败',
  rollingback: '回滚中',
  rolledback: '失败，已回滚',
  skipped: '已跳过',
  cancelled: '已取消',
  unknown: '待核实',
};
const statusText = {
  pending: '等待',
  running: '进行中',
  success: '已完成',
  failed: '失败',
  skipped: '已跳过',
  warning: '需关注',
};
type Status = keyof typeof statusText;
function resultFor(task: Task, run?: RunTarget): { tone: Status; text: string } {
  if (task.preparation)
    return {
      tone: task.status === 'success' ? 'success' : 'warning',
      text:
        task.status === 'success'
          ? '定时发布准备完成，尚未上传或修改远端。请在发布计划中查看时间。'
          : '定时发布准备尚未完成，请查看日志并在发布计划中处理。',
    };
  if (task.status === 'cancelled')
    return { tone: 'skipped', text: '任务已取消。请查看已完成目标的结果。' };
  if (task.status === 'interrupted')
    return { tone: 'warning', text: '执行结果待核实。请核实原任务，再决定是否重试。' };
  if (task.dryRun)
    return task.status === 'success'
      ? { tone: 'success', text: '试运行通过。可进入正式部署确认。' }
      : { tone: 'failed', text: '试运行未通过，请重新检查。' };
  const failedBuild = task.buildSteps.find((step) => step.status === 'failed');
  if (failedBuild)
    return { tone: 'failed', text: (names[failedBuild.key] || failedBuild.label) + '失败。' };
  if (run?.status === 'rolledback')
    return { tone: 'warning', text: '新版本部署失败，已自动恢复旧版本。' };
  if (
    run?.remote?.finalState === 'ROLLBACK_FAILED' ||
    run?.steps.some((s) => s.key === 'rollback' && s.status === 'failed')
  )
    return { tone: 'failed', text: '回滚失败。当前运行版本待核实。' };
  if (run?.status === 'unverified')
    return { tone: 'warning', text: task.operation === 'rollback'
      ? '已回滚，健康未验证。' : '已部署，未执行健康检查。' };
  if (run?.status === 'success')
    return {
      tone: 'success',
      text: task.operation === 'rollback' ? '已回滚成功。' : '已部署成功。',
    };
  if (run?.status === 'skipped')
    return { tone: 'skipped', text: '此目标已跳过。可切换目标查看执行结果。' };
  if (run?.status === 'cancelled')
    return { tone: 'skipped', text: '此目标已取消。请查看已执行的步骤。' };
  if (run?.status === 'unknown')
    return { tone: 'warning', text: '此目标的结果待核实。请先核实原任务。' };
  if (!run) return { tone: 'failed', text: '未能准备部署文件，尚未执行任何目标。' };
  const failed = run.steps.find((s) => s.status === 'failed');
  const reason = failed
    ? (names[failed.key] || failed.label) + '失败'
    : failureAdvice(run?.error || '').reason;
  const replaced = run.steps.some((step) => step.key === 'replace' && step.status === 'success');
  return {
    tone: 'failed',
    text: reason + (replaced ? '。部署文件已替换，请核实服务状态。' : '。'),
  };
}

export function TaskView({
  task: snapshot,
  historyHit,
  initialFollow,
  inspected,
  setInspected,
  backLabel,
  onBack,
  onCancel,
  onFailure,
  demoMode,
  onRetry,
  onPrepareAgain,
  onPromote,
  onRecheck,
  onDiagnose,
  onRuntimeStatus,
  onIdentity,
  onReport,
  onRollback,
  onDownloadBackup,
  onCopy,
  onLog,
  onHealth,
  onRecover,
  onObserve,
  onBackups,
}: {
  task: Task;
  initialFollow?: boolean;
  historyHit?: import('./features').SearchHit;
  inspected: number;
  setInspected: (index: number) => void;
  backLabel: string;
  onBack: () => void;
  onCancel: () => void;
  onFailure: (kind?: 'application' | 'containerHash') => void;
  demoMode: boolean;
  onRetry: (failed: boolean) => Promise<import('./features').SnapshotAvailability | undefined>;
  onPrepareAgain: (failed?: boolean) => void;
  onPromote?: () => void;
  onRecheck?: () => void;
  onDiagnose?: (kind: DiagnosticKind) => void;
  onRuntimeStatus?: () => void;
  onIdentity: () => void;
  onReport?: () => void;
  onRollback?: () => void;
  onDownloadBackup?: () => void;
  onCopy: (text: string) => void;
  onLog: (text: string) => void;
  onHealth?: () => void;
  onRecover?: () => void;
  onObserve?: () => void;
  onBackups?: () => void;
}) {
  const task = useTaskClock(snapshot);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => back.current?.focus({ preventScroll: true }), []);
  const run = task.targets[inspected];
  const active = task.status === 'running' || task.status === 'cancelling';
  const result = resultFor(task, run);
  const deployment = task.operation === 'deploy' && !task.dryRun && !task.preparation;
  // 页头汇总整次部署，切换查看的目标只改变下方详情。
  const unverified = deployment && task.status === 'success'
    ? task.targets.filter((target) => target.status === 'unverified').length : 0;
  const titleTone = active ? 'running' : unverified || task.status === 'partial' ? 'warning' : result.tone;
  const titleStatus = () => {
    if (task.status === 'cancelling') return '安全取消中';
    if (active && deployment) return '部署中';
    if (unverified) return task.targets.length > 1 ? unverified + ' 个目标健康未验证' : '健康未验证';
    if (task.status !== 'success' || titleTone !== 'success') return taskResult(task);
    if (task.preparation) return '产物准备完成';
    if (task.dryRun) return '试运行通过';
    return task.operation === 'rollback' ? '已回滚成功' : '已部署成功';
  };
  const trial = task.dryRun && !task.preparation;
  const stageNames = trial ? ['本机检查', '远端只读检查']
    : task.preparation ? ['产物准备', '只读检查'] : deploymentStages;
  const groups = stageNames.map((name, index) => ({
    name,
    steps: index === 0 ? task.buildSteps : (run?.steps || []).filter((s) => trial || deploymentStage(s.key) === index),
  }));
  const stages = groups.map(({ name, steps }, index) => {
    const skippedBuild = index === 0 && task.build === 'existing' && !task.dryRun;
    const elapsed = steps.reduce((total, step) => total + (step.elapsed || 0), 0);
    let status: Status = 'pending';
    if (steps.some((s) => s.status === 'running')) status = 'running';
    else if (steps.some((s) => s.status === 'failed')) status = 'failed';
    else if (index === 4 && run?.status === 'unverified') status = 'warning';
    else if (skippedBuild || (steps.length && steps.every((s) => s.status === 'skipped')))
      status = 'skipped';
    else if (steps.some((s) => s.status === 'success')) {
      // 子步骤结束和下一步开始分别推送快照，交接期间不能提前结束当前阶段。
      const betweenSteps = (deployment || trial) && task.status === 'running' &&
        (index === 0 || (task.active === inspected && run?.status === 'running')) &&
        steps.some((step) => step.status === 'pending') &&
        !groups.slice(index + 1).some((group) => group.steps.some((step) =>
          step.status === 'running' || step.status === 'success' || step.status === 'failed',
        ));
      status = betweenSteps ? 'running' : 'success';
    }
    const summary =
      index === 2 &&
      status === 'skipped' &&
      run?.backup.enabled &&
      run.steps.some((step) => step.key === 'connect' && step.status === 'success') &&
      !run.target.hasOldJar &&
      steps.length > 0
        ? '首次部署，无旧版本'
        : status === 'warning'
          ? '未验证'
          : statusText[status];
    const timed = status !== 'pending' && status !== 'skipped' &&
      steps.some((step) => step.status !== 'pending' && step.status !== 'skipped' &&
        (step.startedAt !== undefined || step.elapsed !== undefined));
    return {
      name,
      steps: skippedBuild ? steps.filter((s) => s.key !== 'build') : steps,
      status,
      summary,
      duration: timed ? seconds(elapsed) : '—',
    };
  });
  const failedStage = stages.findIndex((s) => s.status === 'failed');
  const unreached = (index: number) =>
    failedStage >= 0 && index > failedStage &&
    (stages[index].status === 'pending' || stages[index].status === 'skipped');
  const [logFocus, setLogFocus] = useState<{ names: string[]; nonce: number; fallbackToError?: boolean }>();
  const [logError, setLogError] = useState<number>();
  const [retryIssue, setRetryIssue] = useState<{ reason: string; failed: boolean }>();
  const [retrying, setRetrying] = useState(false);
  const [snapshotStatus, setSnapshotStatus] = useState<{ taskId: string; reason: string }>();
  useEffect(() => {
    if (!desktop || active || task.operation !== 'deploy' || !task.artifact.snapshotId) return;
    let current = true;
    void desktop.snapshotAvailability(task.id).then((status) => {
      if (current) setSnapshotStatus({ taskId: task.id, reason: status.available ? '本机产物快照可用' : status.reason });
    }).catch(() => { if (current) setSnapshotStatus({ taskId: task.id, reason: '暂时无法确认本机产物快照是否可用' }); });
    return () => { current = false; };
  }, [task.id, task.artifact.snapshotId, task.artifact.snapshotRemoved, task.operation, active]);
  const logs = [...task.buildLogs, ...(run?.logs || [])];
  const targetId = run?.target.id || 'none';
  const logLayout: DeploymentLog | undefined = deployment || trial ? {
    running: active,
    upload: run?.upload,
    onCopy,
    stages: stages.map((entry, index) => ({
      ...entry,
      steps: groups[index].steps,
      unreached: unreached(index) || (!active && (task.status === 'cancelled' || run?.status === 'skipped') &&
        groups[index].steps.every((step) => step.status === 'pending' || step.status === 'skipped')),
    })),
  } : undefined;
  const locateFailure = () => {
    const nonce = Date.now();
    const names = stages[failedStage]?.steps
      .filter((step) => step.status === 'failed')
      .map((step) => step.label);
    setLogFocus(names?.length ? { names, nonce, fallbackToError: true } : undefined);
    setLogError(names?.length ? undefined : nonce);
  };
  const retry = async (failed: boolean) => {
    if (retrying) return;
    setRetryIssue(undefined);
    setRetrying(true);
    try {
      const issue = await onRetry(failed);
      if (issue && !issue.available) setRetryIssue({ reason: issue.reason, failed });
    } finally {
      setRetrying(false);
    }
  };
  const failedTargets = task.targets.some((entry) =>
    ['failed', 'rolledback'].includes(entry.status),
  );
  const canRetry =
    !active && !task.dryRun && !task.preparation && task.status !== 'interrupted' && task.operation === 'deploy';
  const openLogs = () => onLog('模拟应用日志 · 服务初始化中…');
  const more: MenuAction[] = [];
  if (run) more.push({ label: '查看应用日志', onClick: openLogs });
  if (run)
    more.push({
      label: '复制排查命令',
      onClick: () => onCopy(diagnostics(run.server, run.target)),
    });
  if (!active) {
    if (onDownloadBackup) more.push({ label: '下载远程备份（待核实）', onClick: onDownloadBackup });
    if (onRollback && !task.dryRun) more.push({ label: '回滚到本次部署之前', onClick: onRollback });
    if (onReport) more.push({ label: '导出部署报告', onClick: onReport });
    if (canRetry && task.targets.length)
      more.push({ label: '重新部署本次目标', onClick: () => void retry(false) });
    if (task.dryRun && onRecheck && task.status === 'success')
      more.push({ label: '重新检查', onClick: onRecheck });
    if (onObserve) more.push({ label: '查看或停止日志观察', onClick: onObserve });
    if (onBackups) more.push({ label: '查看远程备份保留建议', onClick: onBackups });
    if (run?.error && onRuntimeStatus) more.push({ label: '查看运行状态', onClick: onRuntimeStatus });
    if (run?.error && onDiagnose) {
      const advice = failureAdvice(run.error);
      if (advice.action === 'identity') more.push({ label: '查看服务器配置', onClick: onIdentity });
      if (advice.action === 'diagnose')
        more.push({
          label: '只读检查目录或空间',
          onClick: () => onDiagnose(/空间/.test(advice.reason) ? 'disk' : 'directory'),
        });
    }
  }
  const primary =
    active
      ? {
          label: task.preparation ? '取消准备' : task.dryRun ? '取消检查' : task.operation === 'rollback' ? '取消回滚' : '取消部署',
          action: onCancel,
        }
      : onRecover && task.status === 'interrupted'
        ? { label: '核实原任务', action: onRecover }
        : task.dryRun && task.status === 'success' && onPromote
          ? { label: '正式部署', action: onPromote }
          : task.dryRun && !active && task.status !== 'interrupted' && onRecheck
            ? { label: '重新检查', action: onRecheck }
            : canRetry && failedTargets
              ? {
                  label: '重试失败目标',
                  action: () => void retry(true),
                }
              : canRetry && task.status === 'failed'
                ? { label: '重新准备部署', action: () => onPrepareAgain(false) }
                : undefined;
  const [exportError, setExportError] = useState('');
  more.push({
    label: '导出完整日志',
    onClick: () => {
      if (desktop)
        void desktop.exportLogs(task.id, targetId).catch((error) => setExportError(String(error)));
      else download('任务日志.log', logs.join('\n'));
    },
  });
  const failureLocation = result.tone === 'failed' || run?.status === 'rolledback';
  const bannerAction =
    failureLocation
      ? { label: '查看失败位置', action: locateFailure }
      : run?.status === 'unverified' && task.status !== 'interrupted' && !active && onHealth
        ? { label: '去配置健康检查', action: onHealth }
        : undefined;

  return (
    <section className="task-page">
      <header className="task-page-header">
        <div className="task-title">
          <TaskIcon className="task-title-icon" aria-hidden="true" size={20} strokeWidth={1.5} />
          <h1>
            {task.service.name} ·{' '}
            {task.targets.length > 1
              ? task.targets.length + ' 个环境'
              : run?.target.name || '本机构建'}{' '}
            {!deployment && ('· ' + (task.preparation ? '定时发布准备' : operationLabel(task)))}
          </h1>
        </div>
        <div className="task-title-meta" data-tone={titleTone}>
          <Badge kind={active ? (deployment ? 'deploy-running' : '') : titleTone === 'success' ? 'good' : 'warn'}>
            {active && deployment && <LoaderCircle size={12} aria-hidden="true" />}
            {unverified > 0 && <CircleAlert size={12} aria-hidden="true" />}
            {deployment && task.status === 'success' && titleTone === 'success' && <Check size={12} aria-hidden="true" />}
            {titleStatus()}
          </Badge>
          <span className="task-duration">
            <Clock3 size={14} />
            {seconds(task.elapsed)}
          </span>
        </div>
        <div className="task-header-actions">
          <Button ref={back} variant="neutral" size="compact" onClick={onBack}>
            <ArrowLeft size={15} />
            {backLabel}
          </Button>
          {primary && (
            <Button variant={deployment && (active || canRetry) ? 'neutral' : 'default'}
              className={active && deployment ? 'deploy-cancel' : undefined}
              size="compact" busy={retrying || task.status === 'cancelling'} onClick={primary.action}>
              {active && deployment && <Square size={14} aria-hidden="true" />}
              {primary.label}
            </Button>
          )}
          {!!more.length && <MoreMenu label="更多任务操作" actions={more} />}
        </div>
      </header>
      {task.preparation && <p className="note">{result.text}</p>}
      {exportError && (
        <p className="warning" role="alert">
          {exportError}
        </p>
      )}
      {run?.cleanupWarning && (
        <p className="warning" role="status">
          {run.cleanupWarning}
        </p>
      )}
      {retryIssue && (
        <div className="notice" role="status">
          <p>{retryIssue.reason}</p>
          <Button variant="link" size="compact" onClick={() => onPrepareAgain(retryIssue.failed)}>
            重新构建或选择现有 JAR
          </Button>
        </div>
      )}
      {demoMode && task.status === 'running' && (
        <Demo>
          <Button variant="link" size="compact" onClick={() => onFailure()}>
            模拟当前目标启动 / 健康检查失败
          </Button>
          {task.targets[task.active]?.target.mode === 'docker' && (
            <Button variant="link" size="compact" onClick={() => onFailure('containerHash')}>
              模拟容器内哈希不一致
            </Button>
          )}
        </Demo>
      )}
      {task.targets.length > 1 && (
        <div className="task-target-tabs" role="group" aria-label="选择任务目标">
          {task.targets.map((entry, index) => (
            <Button
              variant="neutral" size="compact"
              aria-pressed={inspected === index}
              key={entry.target.id}
              onClick={() => {
                setLogFocus(undefined);
                setLogError(undefined);
                setInspected(index);
              }}
            >
              {entry.status === 'unverified'
                ? <CircleAlert className="task-target-unverified" size={14} aria-hidden="true" />
                : <span className={'task-status-dot task-target-' + entry.status} aria-hidden="true" />}
              {entry.target.name} ·{' '}
              {task.dryRun && entry.status === 'success' ? '检查通过' : targetStatus[entry.status]}
            </Button>
          ))}
        </div>
      )}
      <TaskStageStrip
        key={task.id + ':' + inspected}
        pipeline={trial ? 'trial' : deployment ? 'deploy' : undefined}
        stages={stages.map((entry, index) => ({ ...entry, unreached: unreached(index) }))}
        active={active}
        label="部署阶段"
        previewScope={inspected + ':' + (logFocus?.nonce ?? logError ?? '')}
        details={(stage) => <>
            {stages[stage].steps.length ? (
              <ul className="task-step-list">
                {stages[stage].steps.map((step, index) => {
                  const status = step.status || 'pending';
                  const Icon = icons[status];
                  const label =
                    step.key === 'upload' && task.operation === 'rollback'
                      ? '准备历史备份'
                      : names[step.key] || step.label;
                  return (
                    <li key={step.key + index} className={'task-step-row task-tone-' + status}>
                      <Icon size={14} aria-hidden="true" />
                      <span>{label}</span>
                      <span className="task-stage-detail-state">{unreached(stage) ? '未执行' : statusText[status]}</span>
                      <span className="task-stage-detail-duration">
                        {step.elapsed !== undefined && (status === 'running' || status === 'success')
                          ? seconds(step.elapsed)
                          : '—'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">此阶段没有步骤记录。</p>
            )}
            {stage === failedStage && run?.error && (
              <div className="task-tone-failed">
                <p>{run.error}</p>
                {run.recovery && <p>{run.recovery}</p>}
              </div>
            )}
        </>}
      />
      {!active && result.tone !== 'success' && !task.preparation && (
        <div className={'task-result-banner task-tone-' + result.tone} role="status">
          <span className="task-result-summary">{result.text}</span>
          {!active && result.tone === 'failed' && task.operation === 'deploy' && onRollback && (
            <Button variant="neutral" size="compact" onClick={onRollback}>
              回滚到本次部署之前
            </Button>
          )}
          {bannerAction && (
            <Button variant={deployment && failureLocation ? 'default' : 'link'} size="compact" onClick={bannerAction.action}>
              {deployment && failureLocation && <LocateFixed size={14} aria-hidden="true" />}
              {bannerAction.label}
            </Button>
          )}
        </div>
      )}
      {!active && <div className="row wrap note">
        {snapshotStatus?.taskId === task.id && <span>{snapshotStatus.reason}</span>}
        {run?.backupPath && <span>{onDownloadBackup ? '远程备份待核实' : '当前记录的远程备份不可用或无法确认来源'}</span>}
      </div>}
      <div className="task-process">
        <Card className="task-log-card">
          {desktop ? (
            <NativeLogPanel
              key={task.id + ':' + targetId}
              initialFollow={historyHit?.taskId === task.id && historyHit.line ? false : initialFollow}
              historyHit={historyHit?.taskId === task.id && (!historyHit.targetId || historyHit.targetId === targetId) ? historyHit : undefined}
              taskId={task.id}
              targetId={targetId}
              initial={logs}
              compact
              running={active}
              deployment={logLayout}
              trailing={
                run?.steps.find((s) => s.key === 'upload')?.status === 'running' && run.upload ? (
                  <UploadProgress upload={run.upload} />
                ) : undefined
              }
              focusStep={logFocus}
              focusError={logError}
            />
          ) : (
            <VirtualLogs
              key={task.id + ':' + targetId}
              compact
              deployment={logLayout}
              initialFollow={initialFollow}
              trailing={
                run?.steps.find((s) => s.key === 'upload')?.status === 'running' && run.upload ? (
                  <UploadProgress upload={run.upload} />
                ) : undefined
              }
              focusError={logError ?? (logFocus?.fallbackToError ? logFocus.nonce : undefined)}
              entries={logs.map((text, index) => ({ id: String(index), text }))}
            />
          )}
        </Card>
      </div>
    </section>
  );
}
