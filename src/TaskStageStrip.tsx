import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, Circle, CircleAlert, CircleDot, Loader2, Minus, X } from 'lucide-react';
import type { DeploymentLogStage } from './deployment-log';

export const taskStageIcons = {
  pending: Circle,
  running: CircleDot,
  success: Check,
  failed: X,
  skipped: Minus,
  warning: CircleAlert,
};

type Stage = Pick<DeploymentLogStage, 'name' | 'status' | 'summary' | 'duration' | 'unreached'>;
type PreviewSource = 'pointer' | 'keyboard';

export function TaskStageStrip({
  stages, label, active, previewScope, details,
}: {
  stages: Stage[];
  label: string;
  active: boolean;
  previewScope?: string;
  details?: (index: number) => ReactNode;
}) {
  const id = useId();
  const [preview, setPreview] = useState<{
    index: number; scope?: string; active: boolean; source: PreviewSource;
  }>();
  const index = preview && preview.scope === previewScope && preview.active === active ? preview.index : -1;
  const shown = stages[index];
  const running = active ? stages.findIndex((stage) => stage.status === 'running') : -1;
  const failed = stages.findIndex((stage) => stage.status === 'failed');
  const show = (index: number, source: PreviewSource) => setPreview((previous) =>
    source === 'keyboard' && previous?.source === 'pointer' && previous.index === index &&
    previous.scope === previewScope && previous.active === active
      ? previous : { index, scope: previewScope, active, source },
  );
  const status = (stage: Stage) => stage.unreached ? '未执行' : stage.summary;

  return <div className="task-stage-area" role="group" aria-label={label}>
    <ol className="task-stages task-stage-strip" role="list">
      {stages.map((stage, position) => {
        const current = position === running;
        const next = stages[position + 1];
        const Icon = current ? Loader2 : stage.unreached ? Minus : taskStageIcons[stage.status];
        const connector = position + 1 === failed ? 'failed'
          : position + 1 === running ? 'running'
          : stage.status === 'success' && next?.status === 'success' ? 'success'
          : 'pending';
        const timeId = id + '-time-' + position;
        return <li className="task-stage-slot" key={stage.name}>
          <button type="button" className={'task-stage task-tone-' + stage.status}
            aria-label={stage.name + ' · ' + status(stage)}
            aria-describedby={index === position ? id : timeId}
            aria-current={current ? 'step' : undefined}
            data-highlighted={(shown ? index : running) === position ? '' : undefined}
            onMouseEnter={() => show(position, 'pointer')}
            onMouseLeave={() => setPreview((previous) => previous?.source === 'pointer' ? undefined : previous)}
            onFocus={() => show(position, 'keyboard')}
            onBlur={() => setPreview(undefined)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && index === position) {
                event.stopPropagation();
                setPreview(undefined);
              }
            }}
          >
            <span className="task-stage-glyph">
              <Icon size={16} className={current ? 'spin' : undefined} aria-hidden="true" />
            </span>
            <span className="task-stage-name">{stage.name}</span>
            <span className="task-stage-time" id={timeId}>{stage.duration}</span>
          </button>
          {next && <span className="task-stage-connector" data-tone={connector} aria-hidden="true" />}
        </li>;
      })}
    </ol>
    {shown && <div className="task-stage-panel" id={id} role="tooltip"
      style={{ '--stage-position': ((index + 0.5) / stages.length) * 100 + '%' } as CSSProperties}>
      <div className="task-stage-detail-title">
        <strong>{shown.name}详情</strong>
        <span className="task-stage-detail-state">{status(shown)}</span>
        <span className="task-stage-detail-duration">{shown.duration}</span>
      </div>
      {details?.(index)}
    </div>}
  </div>;
}
