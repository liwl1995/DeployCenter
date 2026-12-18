import { Box } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { DeploymentTargetRow } from './DeploymentTargetRow';
import { TargetObservationOverride } from './TargetObservationOverride';
import { Button } from './design/ui/button';
import { SegmentedControl } from './design/ui/segmented-control';
import type { Backup, Server, Target } from './model';

type Environment = 'all' | 'test' | 'production';
type ObservationOverrides = Record<string, { enabled: boolean; duration: number }>;

export function DeploymentTargetList({
  servers, targets, visibleTargets, chosen, selected, expanded, setExpanded, targetEnvironment, setTargetEnvironment,
  effective, overrides, changeBackup, onResetBackup, onEdit, onLogs, onCreate, toggleTarget, copy,
  observationOverrides, setObservationOverrides,
}: {
  servers: Server[];
  targets: Target[];
  visibleTargets: Target[];
  chosen: Target[];
  selected: string[];
  expanded: string[];
  setExpanded: Dispatch<SetStateAction<string[]>>;
  targetEnvironment: Environment;
  setTargetEnvironment: (value: Environment) => void;
  effective: (target: Target) => Backup;
  overrides: Record<string, Backup>;
  changeBackup: (id: string, value: Backup) => void;
  onResetBackup: (id: string) => void;
  onEdit: (target: Target) => void;
  onLogs?: (target: Target) => void;
  onCreate: () => void;
  toggleTarget: (target: Target) => void;
  copy: (text: string) => Promise<void>;
  observationOverrides: ObservationOverrides;
  setObservationOverrides: Dispatch<SetStateAction<ObservationOverrides>>;
}) {
  return (
    <>
      <div className="target-toolbar">
        <SegmentedControl aria-label="环境筛选" size="sm" value={targetEnvironment} onValueChange={setTargetEnvironment}
          items={[{ value: 'all', label: '全部目标' }, { value: 'test', label: '非正式' }, { value: 'production', label: '正式' }]} />
        {chosen.some((target) => !visibleTargets.includes(target)) && (
          <span className="muted">有已选目标被当前筛选隐藏</span>
        )}
        <span className="grow" />
        {!!expanded.length && <Button size="compact" variant="quiet" onClick={() => setExpanded([])}>全部收起</Button>}
      </div>
      <div className="deployment-targets">
        {visibleTargets.map((t) => {
          const s = servers.find((server) => server.id === t.serverId);
          const b = effective(t);
          const open = expanded.includes(t.id);
          const toggleDetails = () => setExpanded((old) => open ? old.filter((id) => id !== t.id) : [...old, t.id]);
          return <DeploymentTargetRow key={t.id} target={t} server={s}
            checked={selected.includes(t.id)} onChecked={() => toggleTarget(t)} open={open} onOpen={toggleDetails}
            backup={b} onBackup={(value) => changeBackup(t.id, value)} overridden={!!overrides[t.id]}
            onRestore={() => onResetBackup(t.id)}
            onCopy={(value) => void copy(value)} onEdit={() => onEdit(t)}
            onLogs={onLogs ? () => onLogs(t) : undefined}>
            {onLogs && <TargetObservationOverride target={t} override={observationOverrides[t.id]}
              onChange={(value) => setObservationOverrides((old) => {
                const next = { ...old };
                if (value) next[t.id] = value;
                else delete next[t.id];
                return next;
              })} />}
          </DeploymentTargetRow>;
        })}
        {!targets.length && <div className="empty service-empty"><Box size={25} strokeWidth={1.4} /><strong>还没有部署目标</strong>
          {!servers.length && <span>先添加服务器，再创建部署目标。</span>}
          <Button variant="neutral" onClick={onCreate}>{servers.length ? '添加部署目标' : '去添加服务器'}</Button></div>}
        {!!targets.length && !visibleTargets.length && <p className="empty">没有匹配的部署目标。<Button size="compact" variant="quiet" onClick={() => setTargetEnvironment('all')}>清除筛选</Button></p>}
      </div>
    </>
  );
}
