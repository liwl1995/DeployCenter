import { workspaceIcons } from './design/shell/workspace-icons';
import { taskProgress } from './layout-state';
import type { Task } from './model';
import { workspacePages, type WorkspacePage } from './workspace-model';

const globalPages = ['targets', 'servers', 'tools', 'history', 'schedules', 'release-manifest', 'images'] as const;
const CurrentTaskIcon = workspaceIcons.task;

export function WorkspaceSidebarItems({ page, isVisible, onNavigate }: {
  page: WorkspacePage;
  isVisible: (page: WorkspacePage) => boolean;
  onNavigate: (page: (typeof globalPages)[number]) => void;
}) {
  return <>{globalPages.filter(isVisible).map((id) => {
    const name = workspacePages.find((entry) => entry.page === id)?.name;
    const Icon = workspaceIcons[id];
    return (
      <button className="sidebar-link" key={id} aria-label={name} aria-current={page === id ? 'page' : undefined}
        onClick={() => onNavigate(id)} title={name}>
        <Icon size={17} strokeWidth={1.6} aria-hidden="true" /><span>{name}</span>
      </button>
    );
  })}</>;
}

export function CurrentTaskSidebarItem({ task, current, onOpen }: { task: Task; current: boolean; onOpen: () => void }) {
  return <button className="sidebar-link sidebar-task" aria-current={current ? 'page' : undefined} onClick={onOpen} aria-label="当前任务">
    <CurrentTaskIcon size={16} aria-hidden="true" /><span>当前任务</span><small>{taskProgress(task)}%</small>
  </button>;
}
