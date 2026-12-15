import { useContext, useMemo, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { copyText } from './clipboard';
import { Button } from './design/ui/button';
import { entryLevel, type DeploymentLogStage } from './deployment-log';
import { imageMavenStep, imageSize, type ImageJob } from './images';
import { LogActivity } from './LogActivity';
import { OpenImageDirectoryButton } from './OpenImageDirectoryButton';
import { VirtualLogs } from './LogViewer';
import { seconds } from './model';
import type { DesktopAPI } from './platform';
import { TaskStageStrip, taskStageIcons } from './TaskStageStrip';
import { ToastContext } from './Toast';
import { Badge, Modal } from './ui';
import { useImageLogs, useImageTime } from './use-image-jobs';

const statusText = {
  pending: '等待',
  running: '进行中',
  success: '已完成',
  failed: '失败',
  skipped: '已跳过',
};
const buildStatus = {
  running: { label: '构建中', kind: '' },
  success: { label: '构建成功', kind: 'good' },
  failed: { label: '构建失败', kind: 'danger' },
  interrupted: { label: '构建中断', kind: 'warn' },
  cancelled: { label: '已取消', kind: '' },
} as const;

function elapsed(started?: number, finished?: number) {
  return started !== undefined && finished !== undefined ? Math.max(0, finished - started) / 1000 : undefined;
}

export function ImageBuildStatus({ job, now }: { job: ImageJob; now: number }) {
  const status = buildStatus[job.status];
  const duration = elapsed(job.started, job.finished ?? (job.status === 'running' ? now : undefined));
  return <>
    <Badge kind={status.kind}>{status.label}</Badge>
    {duration !== undefined && <span className="task-duration">
      <Clock3 size={14} aria-hidden="true" />{seconds(duration)}
    </span>}
  </>;
}

export function ImageBuildTask({
  api, job, followLogs,
}: {
  api: DesktopAPI;
  job: ImageJob;
  followLogs: boolean;
}) {
  const running = job.status === 'running';
  const now = useImageTime(running);
  const notify = useContext(ToastContext);
  const { entries, error } = useImageLogs(api, job.id);
  const [focusLine, setFocusLine] = useState<{ id: string; nonce: number }>();
  const [showArchive, setShowArchive] = useState(false);
  const archive = job.archiveRemoved ? undefined : job.archive;
  const logs = useMemo(() => entries.filter((line) =>
    line.kind !== 'step' && (line.kind === 'output' || line.text.trim())
  ), [entries]);
  const stages: DeploymentLogStage[] = job.stages.map((stage, index) => {
    const end = stage.finished ?? (stage.status === 'running' && running ? now : undefined);
    const duration = elapsed(stage.started, end);
    const stopped = stage.status === 'failed' && (job.status === 'cancelled' || job.status === 'interrupted');
    const ungroupedStep = 'image-stage-' + index;
    return {
      name: stage.name,
      status: stopped ? 'warning' : stage.status,
      summary: stopped ? buildStatus[job.status].label : statusText[stage.status],
      duration: duration === undefined ? '—' : seconds(duration),
      unreached: !running && job.status !== 'success' && stage.status === 'pending',
      ungroupedStep,
      steps: [
        ...(stage.steps || []).map((step) => ({
          ...step,
          status: !running && step.status === 'running' ? 'failed' as const : step.status,
          elapsed: elapsed(step.startedAt, step.endedAt ?? (step.status === 'running' && running ? now : undefined)),
        })),
        // 阶段本身的输出（如清理警告）留在对应阶段，无须再加一个子步骤标题。
        { key: ungroupedStep, label: stage.name },
      ],
    };
  });
  const failed = job.stages.find((stage) => stage.status === 'failed');
  const failedLog = job.status === 'failed' && (
    logs.find((line) => line.step === failed?.name && entryLevel(line) === 'error') ||
    logs.find((line) => entryLevel(line) === 'error')
  );
  const received = logs.at(-1)?.time;
  const copy = async (text: string) => {
    try {
      await copyText(text);
      notify('info', '已复制');
    } catch {
      notify('error', '复制失败', '请重试，或选中文字后按 Ctrl+C。');
    }
  };

  return <div className="task-page image-task image-build-task">
    <TaskStageStrip key={job.id} pipeline="image" stages={stages} active={running} label="构建阶段"
      previewScope={String(focusLine?.nonce ?? '')} details={(index) => {
        const stage = stages[index];
        const steps = stage.steps.filter((step) => step.key !== stage.ungroupedStep);
        return steps.length > 0 && <ul className="task-step-list">
          {steps.map((step) => {
            const status = step.status ?? 'pending';
            const Icon = taskStageIcons[status];
            return <li key={step.key} className={'task-step-row task-tone-' + status}>
              <Icon size={14} aria-hidden="true" />
              <span>{step.label}</span>
              <span className="task-stage-detail-state">{statusText[status]}</span>
              <span className="task-stage-detail-duration">
                {step.elapsed === undefined ? '—' : seconds(step.elapsed)}
              </span>
            </li>;
          })}
        </ul>;
      }}
    />
    {job.message && <div className={'task-result-banner task-tone-' + (job.status === 'failed' ? 'failed' : 'warning')}
      role={job.status === 'failed' ? 'alert' : 'status'}>
      <span className="task-result-summary">{job.message}</span>
      {failedLog && <Button variant="link" size="compact"
        onClick={() => setFocusLine({ id: failedLog.id, nonce: Date.now() })}>
        查看失败日志
      </Button>}
    </div>}
    <div className="task-log-card image-logs">
      {error && <p className="warning" role="alert">{error}</p>}
      <VirtualLogs entries={logs} compact initialFollow={followLogs} focusLine={focusLine}
        deployment={{ running, stages, groupCommandOutput: true, untimedStep: imageMavenStep, onCopy: copy }} />
      {running && (received === undefined
        ? <p className="log-activity">正在等待构建输出</p>
        : <LogActivity received={received} />)}
      {archive && <div className="image-result log-activity row spread">
        <strong className="task-tone-success">镜像包已生成 · {imageSize(archive.size)}</strong>
        <Button variant="link" size="compact" onClick={() => setShowArchive(true)}>镜像包信息</Button>
      </div>}
    </div>
    {job.archiveRemoved && <p className="muted">本机镜像包已清理，重新构建后可导入。</p>}
    {archive && showArchive && <Modal title="镜像包信息" onClose={() => setShowArchive(false)}
      footer={<>
        <OpenImageDirectoryButton api={api} source={{ buildId: job.id }} />
        <Button variant="neutral" size="compact" onClick={() => setShowArchive(false)}>关闭</Button>
      </>}>
      <dl className="image-facts">
        <dt>文件路径</dt>
        <dd><code className="path">{archive.path}</code></dd>
        <dt>SHA-256</dt>
        <dd><code className="path">{archive.hash}</code></dd>
      </dl>
    </Modal>}
  </div>;
}
