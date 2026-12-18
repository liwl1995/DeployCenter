import { ArrowLeft } from 'lucide-react';
import { HistoryDetail } from './HistoryDetail';
import type { Database, History } from './model';
import type { WorkspacePage } from './workspace-model';
import { Button } from './design/ui/button';
import { workspaceIcons } from './design/shell/workspace-icons';

const HistoryIcon = workspaceIcons.history;

export function HistorySnapshotWorkspace({
  historySnapshot, hit, relatedTargets, taskRecord, setHistorySnapshot, taskReturnPage, returnFromTask, canRollback, rollbackRestriction, onRollback, onExport, onDownload,
}: {
  historySnapshot: History;
  hit?: import('./features').SearchHit;
  relatedTargets: History[];
  taskRecord: Database['taskHistory'][string] | undefined;
  setHistorySnapshot: (record: History) => void;
  taskReturnPage: WorkspacePage;
  returnFromTask: () => void;
  canRollback: boolean;
  rollbackRestriction?: string;
  onRollback: () => void;
  onExport: () => void;
  onDownload?: () => void;
}) {
  return (
    <section className="task-page history-snapshot-page">
      <header className="task-page-header">
        <div className="task-title">
          <HistoryIcon className="task-title-icon" aria-hidden="true" size={20} strokeWidth={1.5} />
          <h1>{historySnapshot.service.name} · {historySnapshot.target.name} · 历史记录</h1>
        </div>
        <Button variant="neutral" size="compact" onClick={returnFromTask}>
          <ArrowLeft size={15} />{taskReturnPage === 'deploy' ? '返回发布记录' : '返回部署历史'}
        </Button>
      </header>
      {relatedTargets.length > 1 && (
        <div className="task-target-tabs" role="group" aria-label="选择任务目标">
          {relatedTargets.map((record) =>
            <Button key={record.id} variant="neutral" size="compact"
              aria-pressed={record.id === historySnapshot.id}
              onClick={() => setHistorySnapshot(record)}>{record.target.name}</Button>)}
        </div>
      )}
      <div className="history-snapshot-scroll" key={historySnapshot.id}>
        <HistoryDetail value={historySnapshot} fullPage hit={hit?.targetId === historySnapshot.target.id ? hit : undefined}
          taskRecord={taskRecord} canRollback={canRollback} rollbackRestriction={rollbackRestriction} onRollback={onRollback} onExport={onExport} onDownload={onDownload} />
      </div>
    </section>
  );
}
