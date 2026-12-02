import { Button } from './design/ui/button';
import { deploymentStage, deploymentStages, stepNames as names } from './step-names';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Circle, CircleAlert, CircleDot, Clock3, Loader2, Minus, X } from 'lucide-react';
import { desktop } from './platform';
import { Badge, Card, Demo, download } from './ui';
import { MoreMenu, type MenuAction } from './EntityActions';
import { useTaskClock } from './task-clock';
import { UploadProgress } from './UploadProgress';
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
      : { tone: 'failed', text: '试运行未通过。请查看失败位置并重新检查。' };
  if (task.buildSteps.some((step) => step.status === 'failed'))
    return { tone: 'failed', text: '本机构建或产物准备失败。请查看失败位置。' };
  if (run?.status === 'rolledback')
    return { tone: 'warning', text: '新版本部署失败，已自动恢复旧版本。请查看失败位置。' };
  if (
    run?.remote?.finalState === 'ROLLBACK_FAILED' ||
    run?.steps.some((s) => s.key === 'rollback' && s.status === 'failed')
  )
    return { tone: 'failed', text: '回滚失败。当前运行版本待核实，请查看失败位置。' };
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
  if (!run) return { tone: 'failed', text: '未能准备部署文件，尚未执行任何目标。请查看日志。' };
  const failed = run.steps.find((s) => s.status === 'failed');
  const reason = failed
    ? (names[failed.key] || failed.label) + '失败'
    : failureAdvice(run?.error || '').reason;
  const replaced = run.steps.some((step) => step.key === 'replace' && step.status === 'success');
  return {
    tone: 'failed',
    text: reason + (replaced ? '。部署文件已替换，请核实服务状态。' : '。请查看失败位置。'),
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
    else if (skippedBuild || steps.every((s) => s.status === 'skipped')) status = 'skipped';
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
          : status === 'success' || status === 'running'
            ? statusText[status] + ' · ' + seconds(elapsed)
            : statusText[status];
    return {
      name,
      steps: skippedBuild ? steps.filter((s) => s.key !== 'build') : steps,
      status,
      summary,
    };
  });
  const failedStage = stages.findIndex((s) => s.status === 'failed');
  const runningStage = active ? stages.findIndex((s) => s.status === 'running') : -1;
  const [selection, setSelection] = useState<{
    target: number;
    stage: number | null;
    active: boolean;
    failure: number;
  }>();
  const [logFocus, setLogFocus] = useState<{ names: string[]; nonce: number }>();
  const [logError, setLogError] = useState<number>();
  const [retryIssue, setRetryIssue] = useState<{ reason: string; failed: boolean }>();
  const [retrying, setRetrying] = useState(false);
  const stage =
    selection?.target === inspected &&
    selection.active === active &&
    selection.failure === failedStage
      ? selection.stage
      : failedStage >= 0
        ? failedStage
        : null;
  const stagePanel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = stagePanel.current;
    const failure = panel?.querySelector<HTMLElement>('li.task-tone-failed');
    if (!panel || !failure) return;
    // 窗口变窄或日志加载后面板可能缩短，仍将失败步骤保留在可视范围内。
    const locate = () => {
      panel.scrollTop += failure.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    };
    locate();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(locate);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [stage, failedStage]);
  const logs = [...task.buildLogs, ...(run?.logs || [])];
  const targetId = run?.target.id || 'none';
  const choose = (index: number) => {
    setSelection({
      target: inspected,
      stage: stage === index ? null : index,
      active,
      failure: failedStage,
    });
    setLogFocus(
      stage === index
        ? undefined
        : {
            names: stages[index].steps.map((step) => step.label),
            nonce: Date.now(),
          },
    );
  };
  const locateFailure = () => {
    if (failedStage >= 0)
      setSelection({ target: inspected, stage: failedStage, active, failure: failedStage });
    if (failedStage >= 0 && stages[failedStage].steps.some((step) => step.status === 'failed')) {
      setLogFocus({
        names: stages[failedStage].steps
          .filter((step) => step.status === 'failed')
          .map((step) => step.label),
        nonce: Date.now(),
      });
    } else setLogError(Date.now());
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
            · {task.preparation ? '定时发布准备' : operationLabel(task)}
          </h1>
        </div>
        <Badge kind={active ? '' : result.tone === 'success' ? 'good' : 'warn'}>
          {task.status === 'cancelling'
            ? '安全取消中'
            : task.status === 'success' && result.tone === 'success'
              ? task.preparation ? '产物准备完成' : task.dryRun
                ? '试运行通过'
                : task.operation === 'rollback'
                  ? '已回滚成功'
                  : '已部署成功'
              : taskResult(task)}
        </Badge>
        <span className="task-duration">
          <Clock3 size={14} />
          {seconds(task.elapsed)}
        </span>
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
      {!active && result.tone !== 'success' && !task.preparation && (
        <div className={'task-result-banner task-tone-' + result.tone} role="status">
          <strong>{result.text}</strong>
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
                setSelection(undefined);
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
      <div className="task-stages" role="group" aria-label="部署阶段">
        {stages.map((entry, index) => {
          const spinning = index === runningStage;
          const Icon = spinning ? Loader2 : icons[entry.status];
          return (
            <button
              className={'task-stage task-tone-' + entry.status}
              key={entry.name}
              aria-pressed={stage === index}
              aria-expanded={stage === index}
              aria-controls="task-stage-detail"
              onClick={() => choose(index)}
            >
              <Icon
                size={16}
                className={spinning ? 'spin' : undefined}
                aria-hidden="true"
              />
              <span>
                <strong>{entry.name}</strong>
                <small>{entry.summary}</small>
              </span>
            </button>
          );
        })}
      </div>
      {stage !== null && (
        <div className="task-stage-panel" ref={stagePanel}>
          <Card title={stages[stage].name + '详情'}>
            <div id="task-stage-detail">
              {stages[stage].steps.length ? (
                <ul className="task-step-list">
                  {stages[stage].steps.map((step, index) => {
                    const status = step.status || 'pending',
                      Icon = icons[status];
                    const label =
                      step.key === 'upload' && task.operation === 'rollback'
                        ? '准备历史备份'
                        : names[step.key] || step.label;
                    return (
                      <li key={step.key + index} className={'task-tone-' + status}>
                        <div className="task-step-row">
                          <Icon
                            size={15}
                            aria-label={statusText[status]}
                          />
                          <Button
                            variant="link" size="compact"
                            title={step.label}
                            onClick={() => setLogFocus({ names: [step.label], nonce: Date.now() })}
                          >
                            {label}
                          </Button>
                          {(status === 'running' || status === 'success') && (
                            <small>{seconds(step.elapsed || 0)}</small>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">此阶段没有步骤记录。</p>
              )}
              {stage === failedStage && run?.error && (
                <p className="warning">
                  {run.error}
                  {run.recovery && (
                    <>
                      <br />
                      {run.recovery}
                    </>
                  )}
                </p>
              )}
            </div>
          </Card>
        </div>
      )}
      <div className="task-process">
        <Card className="task-log-card">
          {desktop ? (
            <NativeLogPanel
              key={targetId}
              initialFollow={initialFollow}
              taskId={task.id}
              targetId={targetId}
              initial={logs}
              compact
              running={active}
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
              compact
              initialFollow={initialFollow}
              trailing={
                run?.steps.find((s) => s.key === 'upload')?.status === 'running' && run.upload ? (
                  <UploadProgress upload={run.upload} />
                ) : undefined
              }
              entries={logs.map((text, index) => ({ id: String(index), text }))}
            />
          )}
        </Card>
      </div>
    </section>
  );
}
