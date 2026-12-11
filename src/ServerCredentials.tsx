import { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from './design/ui/button';
import type { Server } from './model';
import type { DesktopAPI } from './platform';
import { pendingSchedule, type ReleaseSchedule } from './schedules';
import type { Notify } from './Toast';
import { Modal } from './ui';

export function ServerCredentials({ api, servers, saved, schedules, onSavedChange, notify }: {
  api: DesktopAPI;
  servers: Server[];
  saved: string[];
  schedules: ReleaseSchedule[];
  onSavedChange: (ids: string[]) => void;
  notify: Notify;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<Server[]>([]);
  const [error, setError] = useState('');
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && !busy) content.current?.focus({ preventScroll: true });
  }, [open, busy, selection]);
  const stored = servers.filter((server) => server.auth !== 'alias' && saved.includes(server.id));
  const affected = schedules.filter((plan) => pendingSchedule(plan) &&
    plan.task.targets.some(({ server }) => selection.some((item) => item.id === server.id))).length;
  const failure = (reason: unknown) => String(reason instanceof Error ? reason.message : reason)
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

  const openManager = async () => {
    setSelection([]);
    setError('');
    setBusy(true);
    setOpen(true);
    try { onSavedChange(await api.savedCredentialIds()); }
    catch (reason) { setError(failure(reason)); }
    finally { setBusy(false); }
  };
  const clear = async () => {
    setBusy(true);
    setError('');
    try {
      const { removed, remaining } = await api.clearSavedCredentials(selection.map(({ id }) => id));
      onSavedChange(remaining);
      setSelection([]);
      notify('success', removed ? `已清除 ${removed} 项本机凭据` : '所选凭据已清除');
    } catch (reason) { setError(failure(reason)); }
    finally { setBusy(false); }
  };
  return <>
    <Button variant="neutral" size="compact" onClick={() => void openManager()}>
      <KeyRound size={15} />管理凭据
    </Button>
    {open && <Modal title="管理已保存的凭据" size="flow" onClose={() => setOpen(false)} closeDisabled={busy} footer={<>
      {selection.length ? <>
        <Button variant="neutral" size="compact" disabled={busy} onClick={() => { setSelection([]); setError(''); }}>返回</Button>
        <Button variant="danger" size="compact" busy={busy} onClick={() => void clear()}>确认清除</Button>
      </> : <>
        <Button variant="neutral" size="compact" disabled={busy} onClick={() => setOpen(false)}>关闭</Button>
        <Button variant="danger" size="compact" disabled={busy || !!error || !stored.length} onClick={() => setSelection(stored)}>全部清除</Button>
      </>}
    </>}>
      <div ref={content} tabIndex={-1}>
      {selection.length ? <>
        <p>{selection.length === 1 ? `清除「${selection[0].name}」的本机凭据？` : `清除这 ${selection.length} 台服务器的本机凭据？`}</p>
        <p className="note">下次需要 SSH 密码或私钥口令时重新输入。</p>
        {affected > 0 && <p className="warning">有 {affected} 项待执行的发布计划引用这些服务器。请在计划执行前重新保存所需凭据。</p>}
      </> : <>
        <p className="note">仅列出当前 Windows 用户已加密保存凭据的服务器。</p>
        {busy ? <p role="status" className="note">正在读取已保存凭据…</p> : !error && (stored.length ? (
          <div className="settings-panel">
            {stored.map((server) => <div className="settings-row settings-action-row" key={server.id}>
              <span><strong>{server.name}</strong> <small>{server.auth === 'password' ? '密码认证' : '私钥认证'}</small></span>
              <Button variant="neutral" size="compact" aria-label={`清除 ${server.name} 的凭据`}
                onClick={() => setSelection([server])}>清除</Button>
            </div>)}
          </div>
        ) : <p>暂无已保存的凭据。</p>)}
      </>}
      {error && <p className="warning" role="alert">{error}</p>}
      </div>
    </Modal>}
  </>;
}
