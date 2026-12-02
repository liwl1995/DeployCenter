import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, FileText, RefreshCw } from 'lucide-react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { Button } from './design/ui/button';
import { Field, Modal } from './ui';
import { VirtualLogs } from './LogViewer';
import { dockerLogWindows, imageIdValue, type DockerLogRead, type DockerLogWindow, type DockerRead, type DockerReadResult, type DockerSnapshot, type DockerStorageRow, type DockerWrite } from './docker-management';

export const dockerError = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error:\s*)?/, '');

export type DockerReadFn = (request: DockerRead) => Promise<DockerReadResult>;
export type TextField = {
  name: string;
  label: string;
  value?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  optional?: boolean;
  yaml?: boolean;
};

export function DockerActionForm({ title, fields, note, draft, onClose, onSubmit }: {
  title: string;
  fields: TextField[];
  note?: string;
  draft?: Record<string, string>;
  onClose: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    draft ?? Object.fromEntries(fields.map((field) => [field.name, field.value ?? field.options?.[0]?.value ?? ''])));
  const [error, setError] = useState('');
  const update = (key: string, value: string) => setValues((previous) => ({ ...previous, [key]: value }));
  return (
    <Modal title={title} wide={fields.some((field) => field.yaml)} onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>取消</Button>
      <Button type="submit" form={id}>下一步</Button>
    </>}>
      <form id={id} className="docker-modal-stack" onSubmit={(event) => { event.preventDefault(); onSubmit(values); }}>
        {fields.map((field) => (
          <div key={field.name}>
            {field.yaml && <Field label="选择本机 YAML"><input type="file" accept=".yaml,.yml" onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > 256 * 1024) { setError('Compose 配置超过 256 KiB。'); return; }
              void file.text().then((text) => { setError(''); update(field.name, text); }).catch((reason) => setError(dockerError(reason)));
            }} /></Field>}
            <Field label={field.label}>{field.options ?
              <select value={values[field.name]} required={!field.optional} onChange={(e) => update(field.name, e.target.value)}>
                {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select> : field.yaml ?
                <textarea className="docker-yaml" rows={10} value={values[field.name]} required={!field.optional} onChange={(e) => update(field.name, e.target.value)} />
                : <input value={values[field.name]} placeholder={field.placeholder} required={!field.optional} onChange={(e) => update(field.name, e.target.value)} />}
            </Field>
          </div>
        ))}
        {note && <p className="note">{note}</p>}
        {error && <p className="warning" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}

function useDockerText(request: DockerRead, read: DockerReadFn, poll = false) {
  const [outcome, setOutcome] = useState<{ request: DockerRead; content: string; error: string }>();
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const result = await read(request);
        if (result.kind !== 'text') throw new Error('服务器返回了无效的日志或资源数据');
        if (alive) setOutcome({ request, content: result.text, error: '' });
      } catch (reason) {
        if (alive) setOutcome((previous) => ({ request, content: previous?.request === request ? previous.content : '', error: dockerError(reason) }));
        return;
      } finally {
        if (alive) setPending(false);
      }
      if (alive && poll) timer = setTimeout(load, 3000);
    };
    void load();
    return () => { alive = false; clearTimeout(timer); };
  }, [request, read, poll, refresh]);
  const current = outcome?.request === request ? outcome : undefined;
  return {
    content: current?.content || '', error: current?.error || '', pending: pending || !current,
    reload: () => { setPending(true); setRefresh((now) => now + 1); },
  };
}

export function DockerReadModal({ title, request, read, onClose }: {
  title: string; request: DockerRead; read: DockerReadFn; onClose: () => void;
}) {
  const { content, error, pending, reload } = useDockerText(request, read);
  return (
    <Modal title={title} wide onClose={onClose} footer={<>
      <Button variant="neutral" onClick={reload} disabled={pending}>刷新</Button>
      <Button variant="neutral" onClick={onClose}>关闭</Button>
    </>}>
      <div className="docker-modal-stack">
        {pending && <p className="note" role="status">正在读取服务器…</p>}
        {error && <p className="warning" role="alert">{error}</p>}
        {content && <pre className="docker-command-output">{content}</pre>}
      </div>
    </Modal>
  );
}

const dockerLogWindowLabels: Record<DockerLogWindow, string> = { '15m': '最近 15 分钟', '1h': '最近 1 小时', '24h': '最近 24 小时' };

export function DockerLogWorkspace({ name, server, request, read, followLogs, onBack, onExport, onNotify }: {
  name: string; server: string; request: DockerLogRead; read: DockerReadFn; followLogs: boolean; onBack: () => void;
  onExport: (name: string, content: string) => Promise<boolean>;
  onNotify: (message: string) => void;
}) {
  const [poll, setPoll] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [since, setSince] = useState<DockerLogWindow | ''>(request.since || '');
  const query = useMemo(() => ({ ...request, since: since || undefined }), [request, since]);
  const { content, error, pending, reload } = useDockerText(query, read, poll);
  async function exportLoaded() {
    setExporting(true);
    try {
      if (await onExport(name, content)) onNotify('已导出容器日志');
    } catch (reason) {
      onNotify(dockerError(reason));
    } finally {
      setExporting(false);
    }
  }
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus(); }, []);
  const entries = useMemo(() => (content ? content.replace(/\r?\n$/, '').split(/\r?\n/) : []).map((line, index) => {
    const timestamp = /^(\d{4}-\d{2}-\d{2}T\S+) (.*)$/.exec(line);
    const time = timestamp ? Date.parse(timestamp[1]) : NaN;
    return { id: index + ':' + line, time: Number.isFinite(time) ? time : undefined, text: timestamp && Number.isFinite(time) ? timestamp[2] : line };
  }), [content]);
  return <section className="docker-workspace" aria-label="容器日志">
    <AppPageHeader className="desktop-page-header" icon={<FileText size={20} strokeWidth={1.5} />} title={'容器日志 · ' + name} truncateTitle
      actions={<Button ref={back} variant="neutral" size="compact" onClick={onBack}><ArrowLeft size={15} />返回列表</Button>} />
    <div className="service-workspace-scroll online-log-workspace">
      <div className="online-logs">
        <div className="online-log-header">
          <span className="online-log-source" title={server + ' · ' + name}>只读 · 最多 300 行 · {pending ? '读取中' : error ? '读取失败' : '已读取'} · {server} · {name}</span>
          <div className="online-log-actions">
            <label className="row docker-log-window">时间范围
              <select value={since} onChange={(event) => setSince(event.target.value as DockerLogWindow | '')}>
                <option value="">最近 300 行</option>
                {dockerLogWindows.map((window) => <option key={window} value={window}>{dockerLogWindowLabels[window]}</option>)}
              </select>
            </label>
            <label className="check-row"><input type="checkbox" className="ui-checkbox" checked={poll} onChange={(e) => setPoll(e.target.checked)} />自动刷新</label>
            <Button variant="neutral" size="compact" onClick={reload} disabled={pending}><RefreshCw size={15} />刷新</Button>
            <Button variant="neutral" size="compact" onClick={() => void exportLoaded()} disabled={!content || exporting}
              title="导出当前时间范围内已读取的日志，包含本机筛选隐藏的行"><Download size={15} />{exporting ? '正在导出…' : '导出已加载日志'}</Button>
          </div>
        </div>
        {error && <p className="online-log-notice warning" role="alert">{error}</p>}
        <div className="online-log-console docker-container-logs">
          {entries.length ? <VirtualLogs grouped={false} label="容器日志内容" initialFollow={followLogs} entries={entries} />
            : <div className="online-log-empty" role="status">{pending ? '正在读取容器日志…' : error ? '可刷新重试。' : '所选范围内没有容器日志。'}</div>}
        </div>
      </div>
    </div>
  </section>;
}

export type DockerComposeDraft = { yaml: string; initialYaml: string; revision: string };

export function DockerComposeEditor({ name, files, read, locked, draft, onClose, onSave, onApply }: {
  name: string;
  files?: string[];
  read: DockerReadFn;
  locked: boolean;
  draft?: DockerComposeDraft;
  onClose: () => void;
  onSave: (draft: DockerComposeDraft) => void;
  onApply: (draft?: DockerComposeDraft) => void;
}) {
  const manifestOnly = files !== undefined && files.length !== 1;
  const canValidateGroup = manifestOnly && !!files.length;
  const [value, setValue] = useState<DockerComposeDraft>(draft ?? { yaml: '', initialYaml: '', revision: '' });
  const { yaml, initialYaml, revision } = value;
  const [pending, setPending] = useState(!manifestOnly && !draft);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    // 保留最初读取的版本，返回编辑时不会用新读取的配置覆盖草稿或跳过保存时的版本校验。
    if (manifestOnly || draft) return () => { alive.current = false; };
    void read({ kind: 'compose-config', id: name }).then((result) => {
      if (alive.current && result.kind === 'config') {
        setValue({ yaml: result.yaml, initialYaml: result.yaml, revision: result.revision });
      }
    }).catch((error) => {
      if (alive.current) setFeedback({ text: dockerError(error), error: true });
    }).finally(() => { if (alive.current) setPending(false); });
    return () => { alive.current = false; };
  }, [name, read, manifestOnly, draft]);
  const validate = async () => {
    setPending(true);
    try {
      const result = await read({ kind: 'compose-check', id: name, yaml: revision ? yaml : undefined });
      if (alive.current && result.kind === 'text') setFeedback({ text: result.text, error: false });
    } catch (error) {
      if (alive.current) setFeedback({ text: dockerError(error), error: true });
    } finally { if (alive.current) setPending(false); }
  };
  const edited = yaml !== initialYaml;
  return (
    <Modal title={'Compose 配置 · ' + name} wide onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>关闭</Button>
      <Button variant="neutral" onClick={() => void validate()} disabled={(!revision && !canValidateGroup) || pending}>校验配置</Button>
      {!locked && !manifestOnly && <Button variant={edited ? 'default' : 'neutral'} onClick={() => onSave(value)} disabled={!edited || !yaml.trim() || !revision || pending}>保存配置</Button>}
      <Button variant={edited ? 'neutral' : 'default'} onClick={() => onApply(revision ? value : undefined)} disabled={locked || edited || pending || files?.length === 0}>应用配置</Button>
    </>}>
      <div className="docker-modal-stack">
        {revision && <Field label="配置文件"><textarea className="docker-yaml" rows={15} spellCheck={false} readOnly={locked} value={yaml}
          onChange={(event) => { const text = event.target.value; setValue((previous) => ({ ...previous, yaml: text })); setFeedback(undefined); }} /></Field>}
        {manifestOnly && (files.length ? <>
          <p className="note">此项目使用多个配置文件，请在服务器上编辑。应用配置会按顺序使用以下文件。</p>
          <ul className="docker-detail-tags">{files.map((file, index) => <li className="docker-detail-tag path" key={index}>{file}</li>)}</ul>
        </> : <p className="note">未找到服务器上的配置文件。请先关联 Compose 项目目录。</p>)}
        {pending && <p className="note" role="status">正在读取或校验服务器配置…</p>}
        {feedback && <p className={feedback.error ? 'warning' : 'note'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
        {edited && <p className="note">请先保存修改，再应用配置。</p>}
      </div>
    </Modal>
  );
}

const storageLabels: Record<string, string> = { Images: '镜像', Containers: '容器', 'Local Volumes': '本地数据卷', 'Build Cache': '构建缓存' };

export function DockerCleanup({ snapshot, read, onClose, onReview, onVolumes }: {
  snapshot: DockerSnapshot;
  read: DockerReadFn;
  onClose: () => void;
  onVolumes: () => void;
  onReview: (entries: Extract<DockerWrite, { kind: 'cleanup' }>['entries'], names: string[]) => void;
}) {
  const [checked, setChecked] = useState(new Set<string>());
  const [storage, setStorage] = useState<string | DockerStorageRow[]>();
  const [error, setError] = useState('');
  const categories = [['containers', '已停止的独立容器'], ['images', '未引用镜像'], ['networks', '未使用的自定义网络']] as const;
  const groups = categories.map(([tab, label]) => ({ label, rows: snapshot.resources[tab].filter((row) => row.removable)
    .map((row) => ({ tab, id: row.id, name: tab === 'images' && row.id.startsWith('sha256:') ? imageIdValue(row.id) : row.name, key: tab + ':' + row.id })) })).filter((group) => group.rows.length);
  const unusedVolumes = snapshot.resources.volumes.filter((row) => !row.members?.length).length;
  const selected = groups.flatMap((group) => group.rows.filter((row) => checked.has(row.key)));
  useEffect(() => {
    let alive = true;
    void read({ kind: 'storage' }).then((result) => {
      if (alive && result.kind === 'text') setStorage(result.text);
      else if (alive && result.kind === 'storage') setStorage(result.rows);
    }).catch((reason) => { if (alive) setError(dockerError(reason)); });
    return () => { alive = false; };
  }, [read]);
  return (
    <Modal title="存储与清理" wide onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>取消</Button>
      <Button disabled={!selected.length || !!snapshot.registrationWarning}
        onClick={() => onReview(selected.map(({ tab, id }) => ({ tab, id })), selected.map(({ name }) => name))}>核对所选</Button>
    </>}>
      <div className="docker-modal-stack">
        {Array.isArray(storage) ? <table className="docker-storage-summary">
          <thead><tr>{['类型', '总数', '使用中', '占用', '可回收估算'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{storage.map((row) => <tr key={row.name}><th scope="row">{storageLabels[row.name] || row.name}</th>
            <td>{row.total}</td><td>{row.active}</td><td>{row.size}</td><td><strong>{row.reclaimable}</strong></td></tr>)}</tbody>
        </table> : storage && <pre className="docker-command-output">{storage}</pre>}
        {error && <p role="alert" className="warning">{error}</p>}
        {!storage && !error && <p className="note" role="status">正在读取 Docker 存储…</p>}
        <p className="note">可回收量由 Docker 估算。删除容器会丢失可写层中的文件。</p>
        {unusedVolumes > 0 && <div className="row spread wrap"><p className="note">有 {unusedVolumes} 个无引用数据卷。此处的批量清理不包含数据卷。</p>
          <Button variant="quiet" size="compact" onClick={onVolumes}>查看数据卷</Button></div>}
        {!groups.length && <p className="note">暂无可清理的容器、镜像或网络。</p>}
        {groups.map((group) => (
          <section key={group.label} className="docker-cleanup-group">
            <h3>{group.label}</h3>
            {group.rows.map((row) => (
              <label className="row" key={row.key}><input type="checkbox" checked={checked.has(row.key)}
                onChange={(e) => setChecked((previous) => {
                  const next = new Set(previous);
                  if (e.target.checked) next.add(row.key);
                  else next.delete(row.key);
                  return next;
                })} />{row.name}</label>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}
