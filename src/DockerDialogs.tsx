import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FileText, RefreshCw } from 'lucide-react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { Button } from './design/ui/button';
import { Field, Modal } from './ui';
import { VirtualLogs } from './LogViewer';
import type { DockerRead, DockerReadResult, DockerSnapshot, DockerWrite } from './docker-management';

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

export function DockerActionForm({ title, fields, note, onClose, onSubmit }: {
  title: string;
  fields: TextField[];
  note?: string;
  onClose: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.value ?? field.options?.[0]?.value ?? ''])));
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
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const result = await read(request);
        if (alive && result.kind === 'text') { setContent(result.text); setError(''); }
      } catch (reason) {
        if (alive) setError(dockerError(reason));
        return;
      } finally {
        if (alive) setPending(false);
      }
      if (alive && poll) timer = setTimeout(load, 3000);
    };
    void load();
    return () => { alive = false; clearTimeout(timer); };
  }, [request, read, poll, refresh]);
  return { content, error, pending, reload: () => { setPending(true); setRefresh((now) => now + 1); } };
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

export function DockerLogWorkspace({ name, server, request, read, followLogs, onBack }: {
  name: string; server: string; request: DockerRead; read: DockerReadFn; followLogs: boolean; onBack: () => void;
}) {
  const [poll, setPoll] = useState(false);
  const { content, error, pending, reload } = useDockerText(request, read, poll);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus(); }, []);
  const entries = useMemo(() => content.split('\n').filter(Boolean).map((line, index) => {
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
          <span className="online-log-source" title={server + ' · ' + name}>{server} · {name} · 只读 · 最近 300 行 · {pending ? '读取中' : error ? '读取失败' : '已读取'}</span>
          <div className="online-log-actions">
            <label className="check-row"><input type="checkbox" className="ui-checkbox" checked={poll} onChange={(e) => setPoll(e.target.checked)} />自动刷新</label>
            <Button variant="neutral" size="compact" onClick={reload} disabled={pending}><RefreshCw size={15} />刷新</Button>
          </div>
        </div>
        {error && <p className="online-log-notice warning" role="alert">{error}</p>}
        <div className="online-log-console docker-container-logs">
          {entries.length ? <VirtualLogs grouped={false} label="容器日志内容" initialFollow={followLogs} entries={entries} />
            : <div className="online-log-empty" role="status">{pending ? '正在读取容器日志…' : error ? '可刷新重试。' : '最近没有容器日志。'}</div>}
        </div>
      </div>
    </div>
  </section>;
}

export function DockerComposeEditor({ name, read, locked, onClose, onSave }: {
  name: string;
  read: DockerReadFn;
  locked: boolean;
  onClose: () => void;
  onSave: (yaml: string, revision: string) => void;
}) {
  const [yaml, setYaml] = useState('');
  const [revision, setRevision] = useState('');
  const [pending, setPending] = useState(true);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void read({ kind: 'compose-config', id: name }).then((result) => {
      if (alive.current && result.kind === 'config') { setYaml(result.yaml); setRevision(result.revision); }
    }).catch((error) => {
      if (alive.current) setFeedback({ text: dockerError(error), error: true });
    }).finally(() => { if (alive.current) setPending(false); });
    return () => { alive.current = false; };
  }, [name, read]);
  const validate = async () => {
    setPending(true);
    try {
      const result = await read({ kind: 'compose-check', id: name, yaml });
      if (alive.current && result.kind === 'text') setFeedback({ text: result.text, error: false });
    } catch (error) {
      if (alive.current) setFeedback({ text: dockerError(error), error: true });
    } finally { if (alive.current) setPending(false); }
  };
  return (
    <Modal title={'Compose 配置 · ' + name} wide onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>关闭</Button>
      <Button variant="neutral" onClick={() => void validate()} disabled={!revision || pending}>校验配置</Button>
      {!locked && <Button onClick={() => onSave(yaml, revision)} disabled={!yaml.trim() || !revision || pending}>保存配置</Button>}
    </>}>
      <div className="docker-modal-stack">
        {revision && <Field label="配置文件"><textarea className="docker-yaml" rows={15} spellCheck={false} readOnly={locked} value={yaml} onChange={(e) => { setYaml(e.target.value); setFeedback(undefined); }} /></Field>}
        {pending && <p className="note" role="status">正在读取或校验服务器配置…</p>}
        {feedback && <p className={feedback.error ? 'warning' : 'note'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
        {revision && <p className="note">保存配置后，可单独应用到服务器上的容器。</p>}
      </div>
    </Modal>
  );
}

export function DockerCleanup({ snapshot, read, onClose, onReview }: {
  snapshot: DockerSnapshot;
  read: DockerReadFn;
  onClose: () => void;
  onReview: (entries: Extract<DockerWrite, { kind: 'cleanup' }>['entries'], names: string[]) => void;
}) {
  const [checked, setChecked] = useState(new Set<string>());
  const [storage, setStorage] = useState('');
  const [error, setError] = useState('');
  const categories = [['containers', '已停止的独立容器'], ['images', '未引用镜像'], ['networks', '未使用的自定义网络']] as const;
  const groups = categories.map(([tab, label]) => ({ label, rows: snapshot.resources[tab].filter((row) => row.removable)
    .map((row) => ({ tab, id: row.id, name: row.name, key: tab + ':' + row.id })) }));
  const selected = groups.flatMap((group) => group.rows.filter((row) => checked.has(row.key)));
  useEffect(() => {
    let alive = true;
    void read({ kind: 'storage' }).then((result) => {
      if (alive && result.kind === 'text') setStorage(result.text);
    }).catch((reason) => { if (alive) setError(dockerError(reason)); });
    return () => { alive = false; };
  }, [read]);
  return (
    <Modal title="存储与清理" wide onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>取消</Button>
      <Button disabled={!selected.length} onClick={() => onReview(selected.map(({ tab, id }) => ({ tab, id })), selected.map(({ name }) => name))}>核对所选</Button>
    </>}>
      <div className="docker-modal-stack">
        {storage && <pre className="docker-command-output">{storage}</pre>}
        {error && <p role="alert" className="warning">{error}</p>}
        {!storage && !error && <p className="note" role="status">正在读取 Docker 存储…</p>}
        <p className="note">删除容器会丢失可写层中的文件。共享镜像层实际释放的空间以执行结果为准。</p>
        {groups.map((group) => (
          <section key={group.label} className="docker-cleanup-group">
            <h3>{group.label}</h3>
            {group.rows.length ? group.rows.map((row) => (
              <label className="row" key={row.key}><input type="checkbox" checked={checked.has(row.key)}
                onChange={(e) => setChecked((previous) => {
                  const next = new Set(previous);
                  if (e.target.checked) next.add(row.key);
                  else next.delete(row.key);
                  return next;
                })} />{row.name}</label>
            )) : <p className="note">无可清理项</p>}
          </section>
        ))}
      </div>
    </Modal>
  );
}
