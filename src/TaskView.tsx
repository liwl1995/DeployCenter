import { Button } from './design/ui/button';
import { deploymentStage, deploymentStages, stepNames as names } from './step-names';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, Check, Circle, CircleAlert, CircleDot, Clock3, Loader2, Minus, X } from 'lucide-react';
import { desktop } from './platform';
import { Badge, Card, Demo, download } from './ui';
import { MoreMenu, type MenuAction } from './EntityActions';
import { useTaskClock } from './task-clock';
import { UploadProgress } from './UploadProgress';
import type { DeploymentLog } from './deployment-log';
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
  unverified: '成功，健康未验证',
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
const icons = {
  pending: Circle,
  running: CircleDot,
  success: Check,
  failed: X,
  skipped: Minus,
  warning: CircleAlert,
};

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
    return { tone: 'warning', text: '已部署，但无法确认应用可用。此目标未执行健康检查。' };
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
  onCopy,
  onLog,
  onHealth,
  onRecover,
  onObserve,
  onBackups,
}: {
  task: Task;
  initialFollow?: boolean;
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
  const groups = (task.preparation ? ['产物准备', '只读检查'] : deploymentStages).map((name, index) => ({
    name,
    steps: index === 0 ? task.buildSteps : (run?.steps || []).filter((s) => deploymentStage(s.key) === index),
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
    else if (steps.some((s) => s.status === 'success')) status = 'success';
    const summary =
      index === 2 &&
      status === 'skipped' &&
      run?.backup.enabled &&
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
  const runningStage = active ? stages.findIndex((s) => s.status === 'running') : -1;
  const unreached = (index: number) =>
    failedStage >= 0 && index > failedStage &&
    (stages[index].status === 'pending' || stages[index].status === 'skipped');
  const [preview, setPreview] = useState<{
    target: number;
    index: number;
    active: boolean;
    source: 'pointer' | 'keyboard';
  }>();
  const [logFocus, setLogFocus] = useState<{ names: string[]; nonce: number; fallbackToError?: boolean }>();
  const [logError, setLogError] = useState<number>();
  const [retryIssue, setRetryIssue] = useState<{ reason: string; failed: boolean }>();
  const [retrying, setRetrying] = useState(false);
  const stage = preview?.target === inspected && preview.active === active ? preview.index : null;
  const logs = [...task.buildLogs, ...(run?.logs || [])];
  const targetId = run?.target.id || 'none';
  const logLayout: DeploymentLog | undefined = deployment ? {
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
  const showStage = (index: number, source: 'pointer' | 'keyboard') => {
    setPreview((previous) =>
      source === 'keyboard' && previous?.source === 'pointer' &&
      previous.index === index && previous.target === inspected && previous.active === active
        ? previous
        : { target: inspected, index, active, source },
    );
  };
  const locateFailure = () => {
    setPreview(undefined);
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
    task.status === 'running'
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
                  label: retrying ? '检查重试条件…' : '重试失败目标',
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
  const bannerAction =
    result.tone === 'failed' || run?.status === 'rolledback'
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
        <div className="task-title-meta" data-tone={active ? 'running' : result.tone}>
          <Badge kind={active ? '' : result.tone === 'success' ? 'good' : 'warn'}>
            {task.status === 'cancelling'
              ? '安全取消中'
              : task.status === 'success' && result.tone === 'success'
                ? task.preparation ? '产物准备完成' : task.dryRun
                  ? '试运行通过'
                  : task.operation === 'rollback'
                    ? '已回滚成功'
                    : '已部署成功'
                : active && deployment
                  ? '部署中'
                  : taskResult(task)}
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
            <Button variant="default" size="compact" disabled={retrying} onClick={primary.action}>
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
                setPreview(undefined);
                setLogFocus(undefined);
                setLogError(undefined);
                setInspected(index);
              }}
            >
              <span className={'task-status-dot task-target-' + entry.status} aria-hidden="true" />
              {entry.target.name} ·{' '}
              {task.dryRun && entry.status === 'success' ? '检查通过' : targetStatus[entry.status]}
            </Button>
          ))}
        </div>
      )}
      <div className="task-stage-area" role="group" aria-label="部署阶段">
        <ol className="task-stages task-stage-strip" role="list">
          {stages.map((entry, index) => {
            const current = index === runningStage;
            const Icon = current ? Loader2 : unreached(index) ? Minus : icons[entry.status];
            const label = entry.name + ' · ' + (unreached(index) ? '未执行' : entry.summary);
            const next = stages[index + 1];
            const connector = index + 1 === failedStage ? 'failed'
              : index + 1 === runningStage ? 'running'
              : entry.status === 'success' && next?.status === 'success' ? 'success'
              : 'pending';
            return (
              <li className="task-stage-slot" key={entry.name}>
                <button
                  type="button"
                  className={'task-stage task-tone-' + entry.status}
                  aria-label={label}
                  aria-describedby={stage === index ? 'task-stage-detail' : 'task-stage-time-' + index}
                  aria-current={current ? 'step' : undefined}
                  data-highlighted={(stage ?? runningStage) === index ? '' : undefined}
                  onMouseEnter={() => showStage(index, 'pointer')}
                  onMouseLeave={() => setPreview((shown) => shown?.source === 'pointer' ? undefined : shown)}
                  onFocus={() => showStage(index, 'keyboard')}
                  onBlur={() => setPreview(undefined)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && stage === index) {
                      event.stopPropagation();
                      setPreview(undefined);
                    }
                  }}
                >
                  <span className="task-stage-glyph">
                    <Icon size={16} className={current ? 'spin' : undefined} aria-hidden="true" />
                  </span>
                  <span className="task-stage-name">{entry.name}</span>
                  <span className="task-stage-time" id={'task-stage-time-' + index}>
                    {entry.duration}
                  </span>
                </button>
                {next && <span className="task-stage-connector" data-tone={connector} aria-hidden="true" />}
              </li>
            );
          })}
        </ol>
        {stage !== null && (
          <div
            className="task-stage-panel"
            id="task-stage-detail"
            role="tooltip"
            style={{ '--stage-position': ((stage + 0.5) / stages.length) * 100 + '%' } as CSSProperties}
          >
            <div className="task-stage-detail-title">
              <strong>{stages[stage].name}详情</strong>
              <span className="task-stage-detail-state">{unreached(stage) ? '未执行' : stages[stage].summary}</span>
              <span className="task-stage-detail-duration">{stages[stage].duration}</span>
            </div>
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
          </div>
        )}
      </div>
      {!active && result.tone !== 'success' && !task.preparation && (
        <div className={'task-result-banner task-tone-' + result.tone} role="status">
          <span className="task-result-summary">{result.text}</span>
          {!active && result.tone === 'failed' && task.operation === 'deploy' && onRollback && (
            <Button variant="neutral" size="compact" onClick={onRollback}>
              回滚到本次部署之前
            </Button>
          )}
          {bannerAction && (
            <Button variant="link" size="compact" onClick={bannerAction.action}>
              {bannerAction.label}
            </Button>
          )}
        </div>
      )}
      <div className="task-process">
        <Card className="task-log-card">
          {desktop ? (
            <NativeLogPanel
              key={task.id + ':' + targetId}
              initialFollow={initialFollow}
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
