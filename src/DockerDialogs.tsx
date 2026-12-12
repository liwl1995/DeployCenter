import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, FileText, RefreshCw } from 'lucide-react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { Button } from './design/ui/button';
import { Field, Modal } from './ui';
import { useDiscardChanges } from './UnsavedChanges';
import { VirtualLogs } from './LogViewer';
import { composeDiff } from './compose-diff';
import { plainLogText } from './terminal-output';
import type { Notify } from './Toast';
import { dockerImageIdPattern, dockerLogLineLimit, dockerLogWindows, imageIdValue, type DockerLogRange, type DockerLogRead, type DockerLogWindow, type DockerRead, type DockerReadResult, type DockerSnapshot, type DockerStorageRow, type DockerWrite } from './docker-management';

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

export function DockerActionForm({ title, fields, note, draft, guardChanges, onClose, onSubmit }: {
  title: string;
  fields: TextField[];
  note?: string;
  draft?: Record<string, string>;
  guardChanges?: boolean;
  onClose: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const id = useId();
  const [baseline] = useState(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.value ?? field.options?.[0]?.value ?? ''])));
  const [values, setValues] = useState(draft ?? baseline);
  const [error, setError] = useState('');
  const update = (key: string, value: string) => setValues((previous) => ({ ...previous, [key]: value }));
  const discard = useDiscardChanges(!!guardChanges && fields.some(({ name }) => values[name] !== baseline[name]), onClose);
  return (<>
    <Modal title={title} wide={fields.some((field) => field.yaml)} onClose={discard.requestClose} inactive={discard.confirming} footer={<>
      <Button variant="neutral" onClick={discard.requestClose}>取消</Button>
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
    {discard.confirmation}
    </>
  );
}

function useDockerText(request: DockerRead, read: DockerReadFn, poll = false) {
  const [outcome, setOutcome] = useState<{ request: DockerRead; read: DockerReadFn; refresh: number;
    content: string; receivedAt?: number; limited?: boolean; error?: string }>();
  const [refresh, setRefresh] = useState(0);
  const current = outcome?.request === request && outcome.read === read ? outcome : undefined;
  const pending = current?.refresh !== refresh;
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const result = await read(request);
        if (result.kind !== 'text') throw new Error('服务器返回了无效的日志或资源数据');
        if (alive) setOutcome({ request, read, refresh, content: result.text, limited: result.limited, receivedAt: Date.now() });
      } catch (reason) {
        if (alive) setOutcome((previous) => {
          const sameQuery = previous?.request === request && previous.read === read;
          return { request, read, refresh, content: sameQuery ? previous.content : '',
            receivedAt: sameQuery ? previous.receivedAt : undefined, limited: sameQuery && previous.limited, error: dockerError(reason) };
        });
      }
    };
    void load();
    return () => { alive = false; };
  }, [request, read, refresh]);
  useEffect(() => {
    if (!poll || pending || current?.error) return;
    const timer = setTimeout(() => setRefresh((now) => now + 1), 3000);
    return () => clearTimeout(timer);
  }, [poll, pending, current]);
  return {
    content: current?.content || '', error: pending ? undefined : current?.error, pending,
    limited: current?.limited, receivedAt: current?.receivedAt,
    reload: () => setRefresh((now) => now + 1),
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
        {content && <pre className="docker-command-output">{plainLogText(content)}</pre>}
      </div>
    </Modal>
  );
}

const dockerLogWindowLabels: Record<DockerLogWindow, string> = { '15m': '最近 15 分钟', '1h': '最近 1 小时', '24h': '最近 24 小时' };
type LogWindowChoice = DockerLogWindow | '' | 'custom';

export function DockerLogWorkspace({ name, server, request, read, followLogs, onBack, onExport, onNotify }: {
  name: string; server: string; request: DockerLogRead; read: DockerReadFn; followLogs: boolean; onBack: () => void;
  onExport: (name: string, content: string) => Promise<boolean>;
  onNotify: Notify;
}) {
  const [poll, setPoll] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [choice, setChoice] = useState<LogWindowChoice>(request.since || '');
  const [scope, setScope] = useState<Pick<DockerLogRead, 'since' | 'range'>>({ since: request.since });
  const [draft, setDraft] = useState<DockerLogRange>({ from: '', to: '' });
  const [applied, setApplied] = useState<DockerLogRange>();
  const [rangeError, setRangeError] = useState('');
  const custom = choice === 'custom';
  const customDirty = custom && (!scope.range || applied?.from !== draft.from || applied?.to !== draft.to);
  const query = useMemo(() => ({ ...request, ...scope }), [request, scope]);
  const { content, error, pending, reload, limited, receivedAt } = useDockerText(query, read, poll && !custom);
  function selectWindow(next: LogWindowChoice) {
    setChoice(next);
    setRangeError('');
    if (next !== 'custom') setScope({ since: next || undefined, range: undefined });
  }
  function applyRange() {
    const from = new Date(draft.from);
    const to = new Date(draft.to);
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
      setRangeError('请选择有效的开始和结束时间。');
      return;
    }
    if (from >= to) {
      setRangeError('开始时间须早于结束时间。');
      return;
    }
    setRangeError('');
    setApplied(draft);
    setScope({ since: undefined, range: { from: from.toISOString(), to: to.toISOString() } });
  }
  async function exportLoaded() {
    setExporting(true);
    try {
      if (await onExport(name, content)) onNotify('success', '已导出容器日志');
    } catch (reason) {
      onNotify('error', '容器日志导出失败', dockerError(reason));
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
  const readStatus = pending ? '读取中' : error ? '读取失败' : '已读取';
  const readTime = receivedAt && new Date(receivedAt).toLocaleTimeString();
  const source = '只读 · ' + server + ' · ' + name;
  const resultStatus = [readStatus, readTime && (error ? '保留 ' + readTime + ' 的结果' : '上次读取 ' + readTime),
    receivedAt && (limited ? `仅显示该时段最后 ${dockerLogLineLimit} 行` : `已加载 ${entries.length} 行`)].filter(Boolean).join(' · ');
  return <section className="docker-workspace" aria-label="容器日志">
    <AppPageHeader className="desktop-page-header" icon={<FileText size={20} strokeWidth={1.5} />} title={'容器日志 · ' + name} truncateTitle
      actions={<Button ref={back} variant="neutral" size="compact" onClick={onBack}><ArrowLeft size={15} />返回列表</Button>} />
    <div className="service-workspace-scroll online-log-workspace">
      <div className="online-logs">
        <div className="online-log-header">
          <span className="online-log-source" title={source}>{source}</span>
          <div className="online-log-actions">
            <label className="row docker-log-window">时间范围
              <select value={choice} onChange={(event) => selectWindow(event.target.value as LogWindowChoice)}>
                <option value="">最近 {dockerLogLineLimit} 行</option>
                {dockerLogWindows.map((window) => <option key={window} value={window}>{dockerLogWindowLabels[window]}</option>)}
                <option value="custom">自定义时间</option>
              </select>
            </label>
            {!custom && <label className="check-row"><input type="checkbox" className="ui-checkbox" checked={poll} onChange={(event) => {
              const enabled = event.target.checked;
              setPoll(enabled);
              if (enabled && !pending) reload();
            }} />自动刷新</label>}
            <Button variant="neutral" size="compact" onClick={reload} disabled={pending || customDirty}><RefreshCw size={15} />刷新</Button>
            <Button busy={exporting} variant="neutral" size="compact" onClick={() => void exportLoaded()} disabled={!content || exporting || customDirty}
              title="导出当前时间范围内已读取的日志，包含本机筛选隐藏的行"><Download size={15} />导出已加载日志</Button>
          </div>
        </div>
        {custom && <form className="row wrap docker-log-range" aria-label="自定义日志时间" onSubmit={(event) => { event.preventDefault(); applyRange(); }}>
          {(['from', 'to'] as const).map((field) => <label className="row" key={field}>{field === 'from' ? '开始时间' : '结束时间'}
            <input type="datetime-local" value={draft[field]} onChange={(event) => {
              setDraft({ ...draft, [field]: event.target.value });
              setRangeError('');
            }} />
          </label>)}
          <Button type="submit" variant="neutral" size="compact" disabled={pending && !customDirty}>查询</Button>
          <span className="note">按本机时间查询，最多显示 {dockerLogLineLimit} 行。</span>
        </form>}
        {rangeError && <p className="online-log-notice warning" role="alert">{rangeError}</p>}
        {error && !customDirty && <p className="online-log-notice warning" role="alert">{error}
          {poll && !custom && ' 自动刷新已暂停，点击「刷新」重试。'}</p>}
        {!customDirty && <p className="note docker-log-status">{resultStatus}</p>}
        <div className="online-log-console docker-container-logs">
          {customDirty ? <div className="online-log-empty">等待查询自定义时间范围。</div>
            : entries.length ? <VirtualLogs containerControls grouped={false} label="容器日志内容" initialFollow={followLogs} entries={entries} />
            : <div className="online-log-empty" role="status">{pending ? '正在读取容器日志…' : error ? '可刷新重试。' : '所选范围内没有容器日志。'}</div>}
        </div>
      </div>
    </div>
  </section>;
}

export type DockerComposeDraft = { yaml: string; initialYaml: string; revision: string };

export function DockerComposeDiff({ draft }: { draft: DockerComposeDraft }) {
  const { lines, coarse } = useMemo(() => composeDiff(draft.initialYaml, draft.yaml), [draft.initialYaml, draft.yaml]);
  const [page, setPage] = useState(0);
  const pageSize = 100;
  const pageCount = Math.ceil(lines.length / pageSize);
  const heading = useId();
  return <section aria-labelledby={heading} className="docker-compose-diff">
    <h3 id={heading}>配置变更</h3>
    <p className="note">{coarse ? '变更范围较大，按区间展示修改前后的内容。' : '仅显示变更行。'} − 修改前 · + 修改后</p>
    {draft.initialYaml.includes('\r\n') && !draft.yaml.includes('\r\n') && <p className="note">保存时换行符将从 CRLF 转为 LF。</p>}
    {!!lines.length && <ol key={page} aria-label="配置差异" className="docker-diff-lines" tabIndex={0}>
      {lines.slice(page * pageSize, (page + 1) * pageSize).map(({ kind, line, text }) => <li key={kind + line} data-kind={kind}>
        <span aria-label={kind === 'removed' ? '修改前' : '修改后'}>{kind === 'removed' ? '−' : '+'} {line}</span>
        <code>{text || ' '}</code>
      </li>)}
    </ol>}
    {pageCount > 1 && <div className="row wrap">
      <Button variant="neutral" size="compact" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</Button>
      <span className="note" role="status">第 {page + 1} / {pageCount} 页</span>
      <Button variant="neutral" size="compact" disabled={page + 1 === pageCount} onClick={() => setPage(page + 1)}>下一页</Button>
    </div>}
  </section>;
}

function ComposeFilePreview({ id, file, index, read }: { id: string; file: string; index: number; read: DockerReadFn }) {
  const request = useMemo(() => ({ kind: 'compose-file', id, file, index }) as const, [id, file, index]);
  const { content, error, pending, reload } = useDockerText(request, read);
  if (pending) return <p className="note" role="status">正在读取配置文件…</p>;
  if (error) return <div className="row wrap">
    <p className="warning" role="alert">{error}</p>
    <Button variant="neutral" size="compact" onClick={reload}>重试读取文件</Button>
  </div>;
  return content ? <pre className="docker-command-output docker-compose-preview" tabIndex={0} aria-label="只读配置内容">{content}</pre>
    : <p className="note">文件为空。</p>;
}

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
  const [readAttempt, setReadAttempt] = useState(0);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [preview, setPreview] = useState<number>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    // 保留最初读取的版本，返回编辑时不会用新读取的配置覆盖草稿或跳过保存时的版本校验。
    if (manifestOnly || draft) return () => { alive.current = false; };
    let active = true;
    void read({ kind: 'compose-config', id: name }).then((result) => {
      if (result.kind !== 'config') throw new Error('服务器未返回有效的 Compose 配置。');
      if (active) {
        setValue({ yaml: result.yaml, initialYaml: result.yaml, revision: result.revision });
      }
    }).catch((error) => {
      if (active) setFeedback({ text: dockerError(error), error: true });
    }).finally(() => { if (active) setPending(false); });
    return () => { active = false; alive.current = false; };
  }, [name, read, manifestOnly, draft, readAttempt]);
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
  const discard = useDiscardChanges(edited, onClose);
  return (<>
    <Modal title={'Compose 配置 · ' + name} wide size="detail" onClose={discard.requestClose} inactive={discard.confirming} footer={<>
      <Button variant="neutral" onClick={discard.requestClose}>关闭</Button>
      <Button variant="neutral" onClick={() => void validate()} disabled={(!revision && !canValidateGroup) || pending}>校验配置</Button>
      {!locked && !manifestOnly && <Button variant={edited ? 'default' : 'neutral'} onClick={() => onSave(value)} disabled={!edited || !yaml.trim() || !revision || pending}>保存配置</Button>}
      <Button variant={edited ? 'neutral' : 'default'} onClick={() => onApply(revision ? value : undefined)}
        disabled={locked || edited || pending || (!revision && !canValidateGroup)}>应用配置</Button>
    </>}>
      <div className="docker-modal-stack">
        {revision && <Field label="配置文件"><textarea className="docker-yaml" rows={15} spellCheck={false} readOnly={locked} value={yaml}
          onChange={(event) => { const text = event.target.value; setValue((previous) => ({ ...previous, yaml: text })); setFeedback(undefined); }} /></Field>}
        {manifestOnly && (files.length ? <>
          <p className="note">按应用顺序列出配置文件，点击文件可只读查看。编辑请在服务器上进行。</p>
          <div className="docker-compose-files" role="group" aria-label="配置文件列表">{files.map((file, index) =>
            <Button key={index} variant="neutral" size="compact" aria-pressed={preview === index} onClick={() => setPreview(index)}>{file}</Button>)}</div>
          {preview !== undefined && <ComposeFilePreview key={preview} id={name} file={files[preview]} index={preview} read={read} />}
        </> : <p className="note">未找到服务器上的配置文件。请先关联 Compose 项目目录。</p>)}
        {pending && <p className="note" role="status">正在读取或校验服务器配置…</p>}
        {feedback && <p className={feedback.error ? 'warning' : 'note'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
        {!manifestOnly && !revision && feedback?.error && <div className="row"><Button variant="neutral" size="compact" onClick={() => {
          setFeedback(undefined);
          setPending(true);
          setReadAttempt((previous) => previous + 1);
        }}>重试读取</Button></div>}
        {edited && <p className="note">请先保存修改，再应用配置。</p>}
      </div>
    </Modal>
    {discard.confirmation}
    </>
  );
}

const storageLabels: Record<string, string> = { Images: '镜像', Containers: '容器', 'Local Volumes': '本地数据卷', 'Build Cache': '构建缓存' };

export function DockerCleanup({ snapshot, read, onClose, onReview, onVolumes, selectedKeys }: {
  snapshot: DockerSnapshot;
  read: DockerReadFn;
  onClose: () => void;
  onVolumes: () => void;
  selectedKeys?: string[];
  onReview: (entries: Extract<DockerWrite, { kind: 'cleanup' }>['entries'], details: [string, string][], keys: string[]) => void;
}) {
  const [checked, setChecked] = useState(() => new Set(selectedKeys));
  const [storage, setStorage] = useState<string | DockerStorageRow[]>();
  const [error, setError] = useState('');
  const categories = [['containers', '已停止的独立容器'], ['images', '无标签镜像'], ['networks', '未使用的自定义网络']] as const;
  const groups = categories.map(([tab, label]) => ({ label, rows: snapshot.resources[tab]
    .filter((row) => row.removable && (tab !== 'images' || dockerImageIdPattern.test(row.id)))
    .map((row) => ({ tab, id: row.id, name: tab === 'images' ? imageIdValue(row.id) : row.name, key: tab + ':' + row.id })) }))
    .filter((group) => group.rows.length);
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
        onClick={() => onReview(selected.map(({ tab, id }) => ({ tab, id })), groups.flatMap(({ label, rows }) => {
          const names = rows.filter((row) => checked.has(row.key)).map((row) => row.name);
          return names.length ? [[label, names.join('、')] as [string, string]] : [];
        }), selected.map(({ key }) => key))}>核对所选</Button>
    </>}>
      <div className="docker-modal-stack">
        {Array.isArray(storage) ? <table className="docker-storage-summary">
          <thead><tr>{['类型', '总数', '使用中', '占用', '可回收估算'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{storage.map((row) => <tr key={row.name}><th scope="row">{storageLabels[row.name] || row.name}</th>
            <td>{row.total}</td><td>{row.active}</td><td>{row.size}</td><td><strong>{row.reclaimable}</strong></td></tr>)}</tbody>
        </table> : storage && <pre className="docker-command-output">{storage}</pre>}
        {error && <p role="alert" className="warning">{error}</p>}
        {!storage && !error && <p className="note" role="status">正在读取 Docker 存储…</p>}
        <p className="note">可回收量由 Docker 估算。批量清理中的镜像仅包括未被容器引用的无标签镜像。删除容器会丢失可写层中的文件。</p>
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
