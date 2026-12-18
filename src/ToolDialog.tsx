import { useRef, useState } from 'react';
import { referencesTool, toolErrors, toolName, toolPath, toolsFor, updateTools, type Installation, type ToolKind } from './buildTools';
import { shortReason } from './compact-list';
import { Button } from './design/ui/button';
import { mavenPathKey } from './maven';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import type { Notify } from './Toast';
import { focusInvalid, Field, Modal, PathInput } from './ui';
import { DangerConfirm } from './UnsavedChanges';
import type { BuildToolCheck } from './BuildToolTable';

export type ToolDialogState = { kind: ToolKind; mode: 'add' | 'edit' | 'locate' | 'remove' | 'scan';
  entry?: Installation; candidates?: Installation[] };

export function ToolDialog({ state, db, api, onNotify, onChange, onClose, onMaven }: {
  state: ToolDialogState; db: Database; api?: DesktopAPI; onNotify: Notify; onChange: (db: Database) => void;
  onClose: () => void; onMaven: (results: Record<string, BuildToolCheck>) => void;
}) {
  const { kind, mode, entry, candidates = [] } = state;
  const jdk = kind === 'jdk';
  const title = jdk ? 'JDK' : 'Maven';
  const pathLabel = jdk ? 'JDK 安装目录' : 'Maven 可执行文件';
  const [path, setPath] = useState(entry?.path ?? '');
  const [name, setName] = useState(entry?.name ?? '');
  const [manual, setManual] = useState(!!entry);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const latest = useRef(db);
  latest.current = db;
  const others = toolsFor(db, kind).filter((item) => !entry || entry.path !== item.path || entry.name !== item.name);
  const registered = (item: Installation) => others.some((other) => mavenPathKey(other.path) === mavenPathKey(item.path));
  const draft = { name: name.trim(), path: toolPath(kind, path) };
  const errors = toolErrors(kind, draft, others);
  const scan = mode === 'scan';
  const remove = mode === 'remove';
  async function save() {
    if (busy) return;
    setSubmitted(true);
    if (!scan && !remove && (errors.name || errors.path)) return focusInvalid(form.current);
    const additions = scan ? candidates.filter((item) => selected.includes(item.path)) : remove ? [] : [draft];
    if (scan && !additions.length) return;
    setBusy(true);
    setFailure('');
    let checking = '';
    try {
      let next = updateTools(db, kind, additions, entry);
      const results: Record<string, BuildToolCheck> = {};
      if (api) {
        for (const item of additions) {
          checking = item.name;
          results[item.path] = { ok: true, text: await api.verifyInstallation(kind, item.path) };
        }
        checking = '';
        if (!form.current?.isConnected && !remove) return;
        if (latest.current !== db) next = updateTools(latest.current, kind, additions, entry);
        await api.save(next);
      }
      onChange(next);
      if (!jdk) onMaven(results);
      onClose();
      onNotify('success', remove ? '已删除 ' + title + ' 配置' : entry ? '已更新 ' + title : '已添加 ' + additions.length + ' 个 ' + title);
    } catch (error) {
      const reason = shortReason(String(error));
      const message = /[\u4e00-\u9fff]/.test(reason) ? reason : '无法检测或保存配置，请检查安装路径和执行权限';
      setFailure((scan && checking ? checking + '：' : '') + message);
      setBusy(false);
      focusInvalid(form.current);
    }
  }
  if (remove) return <DangerConfirm title={'删除 ' + title + ' 配置？'} action="删除" busy={busy} onClose={onClose} onConfirm={save}>
    <p>仅移除「{entry?.name}」的登记，保留本机安装文件。</p>
    {failure && <p role="alert" className="warning">{failure}</p>}
  </DangerConfirm>;
  return <Modal title={scan ? title + ' 扫描结果' : mode === 'locate' ? '重新定位安装目录' : (entry ? '编辑 ' : '添加 ') + title}
    closeDisabled={busy} onClose={onClose} footer={<>
      <Button variant="neutral" size="compact" disabled={busy} onClick={onClose}>取消</Button>
      <Button size="compact" busy={busy} disabled={scan && !selected.length} type="submit" form="tool-editor">
        {scan ? '收录所选' : entry ? '保存' : '添加'}
      </Button>
    </>}>
    <form id="tool-editor" ref={form} noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {scan ? <>
        <p>发现 {candidates.length} 个 · 可收录 {candidates.filter((item) => !registered(item)).length} 个 · 已选 {selected.length} 个</p>
        {candidates.map((item) => <label className="tool-candidate" key={item.path}>
          <input type="checkbox" disabled={busy || registered(item)} checked={selected.includes(item.path)}
            onChange={(event) => { setFailure(''); setSelected(event.target.checked ? [...selected, item.path] : selected.filter((value) => value !== item.path)); }} />
          <span>{item.name}{registered(item) && ' · 已登记'}<small>{item.path}</small></span>
        </label>)}
        {failure && <p role="alert" className="warning">{failure}</p>}
      </> : <>
        <Field label={pathLabel} wide error={failure || (submitted ? errors.path : '')} hint="支持安装目录、bin 目录或可执行文件。确认时检测版本。">
          <PathInput label={pathLabel} kind={jdk || mode === 'locate' ? 'directory' : 'maven'} value={path} disabled={busy}
            onError={(error) => setFailure(shortReason(String(error)))} onChange={(value) => {
              setPath(value);
              setFailure('');
              if (!manual) setName(toolName(kind, toolPath(kind, value), others));
            }} />
        </Field>
        <Field label="名称" wide error={submitted ? errors.name : ''}>
          <input value={name} disabled={busy} onChange={(event) => { setManual(true); setName(event.target.value); setFailure(''); }} />
        </Field>
        {entry && <p className="note">同步更新 {db.services.filter((service) => referencesTool(service, kind, entry)).length} 个关联服务。已确认的发布计划保留原快照，请复核。</p>}
      </>}
    </form>
  </Modal>;
}
