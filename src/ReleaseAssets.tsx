import { useEffect, useState } from 'react';
import { Button } from './design/ui/button';
import { Field, Modal } from './ui';
import { MoreMenu } from './EntityActions';
import { shortReason } from './compact-list';
import { fmtTime, seconds } from './model';
import type { DesktopAPI } from './platform';
import type { ReleaseComposition, ReleaseHistorySummary, ReleaseTemplate } from './serial-release';

type TemplateOperation = { kind: 'save' | 'rename' | 'copy' | 'remove' | 'load'; template?: ReleaseTemplate };

export function ReleaseTemplates({ api, composition, onLoad, onClose }: {
  api: DesktopAPI; composition: ReleaseComposition; onLoad: (value: ReleaseComposition) => void; onClose: () => void;
}) {
  const [templates, setTemplates] = useState<ReleaseTemplate[]>();
  const [operation, setOperation] = useState<TemplateOperation>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api.releaseWorkspace().then((workspace) => setTemplates(workspace.templates))
      .catch((failure) => setError(shortReason(String(failure))));
  }, [api]);
  const begin = (kind: TemplateOperation['kind'], template?: ReleaseTemplate) => {
    setError('');
    setOperation({ kind, template });
    setName(kind === 'copy' && template ? template.name + '副本' : template?.name ?? '');
  };
  const confirm = async () => {
    if (!operation || busy) return;
    const { kind, template } = operation;
    if (kind === 'load' && template) {
      onLoad(template.composition);
      onClose();
      return;
    }
    setError('');
    setBusy(true);
    try {
      setTemplates(kind === 'remove'
        ? await api.removeReleaseTemplate(template!.id)
        : await api.saveReleaseTemplate(template?.composition ?? composition, name, kind === 'rename' ? template?.id : undefined));
      setOperation(undefined);
    } catch (failure) { setError(shortReason(String(failure))); }
    finally { setBusy(false); }
  };
  const editing = operation && ['save', 'copy', 'rename'].includes(operation.kind);
  const action = operation?.kind === 'load' ? '载入模板' : operation?.kind === 'remove' ? '删除模板' : '保存模板';
  return <Modal title={operation ? action : '发布清单模板'} size="picker" closeDisabled={busy} onClose={onClose} footer={<>
    <Button variant="neutral" size="compact" disabled={busy} onClick={() => operation ? setOperation(undefined) : onClose()}>
      {operation ? '返回列表' : '关闭'}
    </Button>
    {operation && <Button size="compact" variant={operation.kind === 'remove' ? 'stop' : 'default'}
      busy={busy} disabled={!!editing && !name.trim()} onClick={() => void confirm()}>{action}</Button>}
    {!operation && <Button size="compact" disabled={!composition.rows.length || !templates} onClick={() => begin('save')}>保存当前清单</Button>}
  </>}>
    <div className="stack">
      {editing && <Field label="模板名称" error={error || undefined}><input value={name} maxLength={80}
        disabled={busy} onChange={(event) => { setError(''); setName(event.target.value); }} data-autofocus /></Field>}
      {operation?.kind === 'remove' && <p>删除模板「{operation.template?.name}」？</p>}
      {operation?.kind === 'load' && <p>载入「{operation.template?.name}」会替换当前编排。正式目标需要重新选择。</p>}
      {!operation && <>
        <p className="note">保存服务顺序、构建方式、非正式目标和两级失败策略。</p>
        {!templates && !error && <p role="status" className="note">正在读取模板…</p>}
        {templates?.length === 0 && <p className="empty">还没有清单模板。</p>}
        {templates?.map((template) => <div className="row list-row" key={template.id}>
          <span className="grow">{template.name} · {template.composition.rows.length} 个服务</span>
          <Button variant="neutral" size="compact" onClick={() => begin('load', template)}>载入</Button>
          <MoreMenu label={template.name + ' 模板操作'} actions={[
            { label: '重命名', onClick: () => begin('rename', template) },
            { label: '复制模板', onClick: () => begin('copy', template) },
            { label: '删除模板', destructive: true, onClick: () => begin('remove', template) },
          ]} />
        </div>)}
      </>}
      {error && !editing && <p className="warning" role="alert">{error}</p>}
    </div>
  </Modal>;
}

export function ReleaseHistoryList({ api, labels, onTask, onHistory, onClose }: {
  api: DesktopAPI; labels: Record<ReleaseHistorySummary['rows'][number]['state'], string>;
  onTask: (id: string) => void; onHistory: (id: string) => void; onClose: () => void;
}) {
  const [rows, setRows] = useState<ReleaseHistorySummary[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  async function load(offset: number) {
    setBusy(true);
    setError('');
    try {
      const result = await api.releaseHistory(offset);
      setRows((previous) => offset ? [...previous, ...result] : result);
      setMore(result.length === 50);
    } catch (failure) { setError(shortReason(String(failure))); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(0); }, [api]);
  return <Modal title="清单历史" size="flow" wide onClose={onClose} footer={<Button variant="neutral" onClick={onClose}>关闭</Button>}>
    <div className="stack">
      {rows.map((run) => <details key={run.id} className="workspace-disclosure">
        <summary>{fmtTime(new Date(run.finishedAt).toISOString())} · {run.message} · {run.rows.length} 个服务</summary>
        <p className="note">{run.id} · {run.failurePolicy === 'stop' ? '失败后停止后续服务' : '失败后继续其他服务'}
          {run.startedAt && ' · 总耗时 ' + seconds(Math.max(0, run.finishedAt - run.startedAt) / 1000)}</p>
        {run.pauses?.length ? <details className="workspace-disclosure"><summary>暂停记录 · {run.pauses.length} 次</summary>
          {run.pauses.map((pause, index) => <p className="note" key={index}>{fmtTime(new Date(pause.time).toISOString())} · {pause.reason}</p>)}
        </details> : null}
        {run.rows.map((row, index) => <div className="row list-row" key={index}>
          <div className="grow"><strong>{index + 1}. {row.name} · {labels[row.state]}</strong>
            <p className="note">{row.targets.join('、')}{row.unverifiedTargets ? ' · ' + row.unverifiedTargets + ' 个目标健康未验证' : ''}</p>
            {row.detail && <p className="note">{row.failureTarget && row.failureTarget + ' · '}{row.detail}</p>}</div>
          {row.taskId && <Button variant="link" size="compact" onClick={() => onTask(row.taskId!)}>执行日志</Button>}
        </div>)}
        <Button variant="link" size="compact" onClick={() => onHistory(run.id)}>查看关联部署记录</Button>
      </details>)}
      {!rows.length && !busy && !error && <p className="empty">暂无清单历史。</p>}
      {busy && <p role="status" className="note">正在读取清单历史…</p>}
      {error && <p role="alert" className="warning">{error}</p>}
      {more && <Button variant="neutral" size="compact" busy={busy} onClick={() => void load(rows.length)}>显示更多</Button>}
    </div>
  </Modal>;
}
