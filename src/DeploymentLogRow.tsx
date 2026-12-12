import { Check, ChevronDown, Circle, Loader2, Minus, TriangleAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { entryLevel, isDeploymentSuccess, type DeploymentLogRow } from './deployment-log';
import { imageMavenStep } from './images';
import { fmtTime, seconds } from './model';
import { stepNames } from './step-names';

const states = {
  pending: { Icon: Circle, label: '等待' },
  running: { Icon: Loader2, label: '进行中' },
  success: { Icon: Check, label: '已完成' },
  warning: { Icon: TriangleAlert, label: '警告' },
  failed: { Icon: X, label: '失败' },
  skipped: { Icon: Minus, label: '未执行' },
};
function State({ status, running = false }: { status: keyof typeof states; running?: boolean }) {
  const { Icon, label } = states[status];
  return <span className={'deploy-log-icon task-tone-' + status} role="img" aria-label={label} title={label}>
    <Icon size={14} className={running && status === 'running' ? 'spin' : undefined} aria-hidden="true" />
  </span>;
}
function Time({ value }: { value?: number }) {
  if (value === undefined) return <time title="时间未记录">—</time>;
  const full = fmtTime(new Date(value).toISOString());
  return <time title={full}>{full.slice(-8)}</time>;
}

export function DeploymentLogRowView({ row, collapsed, toggle, onCopy, trailing, located, sticky, covered, running }: {
  row: DeploymentLogRow;
  collapsed: boolean;
  toggle: (id: string) => void;
  onCopy: (text: string) => void;
  trailing?: ReactNode;
  located?: string;
  sticky?: boolean;
  covered?: boolean;
  running?: boolean;
}) {
  if (row.kind === 'phase') {
    const { stage } = row;
    return <div className="deploy-log-phase" data-log-row={sticky ? undefined : row.id}
      data-covered={covered || undefined}>
      <button type="button" disabled={!row.collapsible} aria-expanded={row.collapsible ? !collapsed : undefined}
        title={stage.name + ' · ' + (stage.unreached ? '未执行' : stage.summary)}
        onClick={() => toggle(row.id)}>
        {stage.status === 'running' ? (
          <span><span className="compact-visually-hidden">进行中</span></span>
        ) : (
          <State status={stage.unreached ? 'skipped' : stage.status} />
        )}
        <ChevronDown size={13} className="deploy-log-chevron" aria-hidden="true" />
        <strong>
          {stage.name}
          {(stage.unreached || stage.status === 'skipped' || stage.status === 'warning') &&
            <small> · {stage.unreached ? '未执行' : stage.summary}</small>}
        </strong>
        <span className="task-tone-warning">{row.warnings > 0 && row.warnings + ' 条警告'}</span>
        <span className="deploy-log-duration" data-running={running && stage.status === 'running' || undefined}>
          {stage.duration}
        </span>
      </button>
    </div>;
  }
  if (row.kind === 'step') {
    const status = row.step.status || 'pending';
    return <div className="deploy-log-row deploy-log-step" data-log-row={row.id}>
      <Time value={row.time} />
      <State status={status} running={running} />
      <strong className={status === 'failed' ? 'task-tone-failed' : undefined}>
        {stepNames[row.step.key] || row.step.label}
      </strong>
      <span className="deploy-log-duration" data-running={running && status === 'running' || undefined}>
        {row.step.elapsed !== undefined && ['success', 'failed', 'running'].includes(status)
          ? seconds(row.step.elapsed) : '—'}
      </span>
    </div>;
  }
  if (row.kind === 'output') {
    return <div className="deploy-log-row" data-log-row={row.id}>
      <button type="button" className={'deploy-log-output' + (row.error ? ' task-tone-failed' : '')}
        aria-expanded={row.open} onClick={() => toggle(row.id)}>
        <ChevronDown size={13} className="deploy-log-chevron" aria-hidden="true" />
        <span>{row.error ? '错误输出' : '命令输出'} · {row.count} 行</span>
      </button>
    </div>;
  }
  if (row.kind === 'upload') {
    if (!row.line) return <div className="deploy-log-row" data-log-row={row.id}>
      <div className="deploy-log-body">{trailing}</div>
    </div>;
    const percent = Number(row.line.text.match(/(\d+)%/)?.[1] || 0);
    return <div className="deploy-log-row" data-log-row={row.id}>
      <Time value={row.line.time} />
      <State status={row.line.level === 'error' ? 'failed' : row.line.level === 'warning' ? 'warning' : 'success'} />
      <div className="deploy-log-body deploy-log-transfer" data-level={row.line.level}>
        <progress aria-label="最终文件上传进度" value={percent} max={100} />
        <span>{row.line.text}</span>
      </div>
    </div>;
  }
  const { line } = row;
  if (row.kind === 'command') {
    const command = line.command || line.text.replace(/^执行命令（[^）]+）：/, '');
    const display = line.stepKey === imageMavenStep ? line.text : command;
    const source = line.stepKey === imageMavenStep && display.startsWith('& ') ? '本机 · PowerShell'
      : line.source === 'local' || (!line.source && line.id.startsWith('build:')) ? '本机'
      : line.source === 'container' ? '容器内' : '远端 · bash';
    const buildCommand = line.stepKey === 'build' || (source === '本机' && line.id.startsWith('build:'));
    return <div className="deploy-log-row" data-log-row={row.id}>
      {!buildCommand && !row.untimed && <Time value={line.time} />}
      <div className="deploy-log-body">
        <div className="deploy-log-command">
          <span title={source}>{source}</span>
          <code>{display}</code>
          <button type="button" onClick={() => onCopy(command)} aria-label="复制命令">复制</button>
        </div>
      </div>
    </div>;
  }

  const level = entryLevel(line);
  const mavenOutput = row.untimed || line.kind === 'output' && line.stepKey === 'build' ||
    !line.kind && line.id.startsWith('build:') && /^\[(?:INFO|WARNING|WARN|ERROR|DEBUG|TRACE)\]/.test(line.text);
  const resultStatus = level === 'error' ? 'failed'
    : level === 'warning' ? 'warning'
    : isDeploymentSuccess(line) ? 'success' : undefined;
  const hash = line.text.match(/^((?:JAR 完整性校验通过，)?SHA-256：)([0-9a-f]{64})$/i);
  const content = hash ? <>{hash[1]}{hash[2].slice(0, 8)}…{hash[2].slice(-6)}
    <button className="deploy-log-copy-hash" type="button" onClick={() => onCopy(hash[2])}>复制完整哈希</button>
  </> : line.text || ' ';
  return <div className={'deploy-log-row deploy-log-line' + (line.id === located ? ' log-match' : '')}
    data-log-row={row.id} data-log-line data-level={level} data-output={line.kind === 'output' || mavenOutput || undefined}
    data-maven-output={mavenOutput || undefined} data-error-output={row.errorOutput || undefined}>
    {!mavenOutput && <Time value={line.time} />}
    {!mavenOutput && resultStatus && <State status={resultStatus} />}
    <span className="deploy-log-body log-text">
      {level === 'warning' ? <span className="deploy-log-warning-text">{content}</span> : content}
    </span>
  </div>;
}
