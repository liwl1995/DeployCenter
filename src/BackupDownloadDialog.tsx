import { useEffect, useState } from 'react';
import type { History } from './model';
import type { DesktopAPI } from './platform';
import { Button } from './design/ui/button';
import { Field, Modal } from './ui';
import { shortReason } from './compact-list';
import { storageSize } from './DataSettings';

export function BackupDownloadDialog({ api, record, needsPassword, onClose, onSaved }: {
  api: DesktopAPI; record: History; needsPassword: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ bytes: number; total: number }>();
  useEffect(() => api.onEvent((event) => {
    if (event.kind === 'backup-download') setProgress(event);
  }), [api]);
  async function download() {
    setBusy(true);
    setError('');
    setProgress(undefined);
    try {
      const saved = await api.downloadBackup(record.id, credential);
      if (saved) { onSaved(); onClose(); }
    } catch (failure) {
      setError(shortReason(String(failure)));
    } finally {
      setBusy(false);
      setCredential('');
    }
  }
  return <Modal title="下载远程备份" onClose={onClose} closeDisabled={busy} footer={<>
    <Button variant="neutral" size="compact" onClick={() => {
      if (busy) void api.cancelBackupDownload().catch((failure) => setError(shortReason(String(failure))));
      else onClose();
    }}>取消</Button>
    <Button size="compact" busy={busy} disabled={needsPassword && !credential} onClick={() => void download()}>检查备份</Button>
  </>}>
    <p className="path">{record.backupPath}</p>
    <p className="note">连接服务器核对备份身份、大小和 SHA-256。选择保存位置后确认下载。</p>
    {needsPassword && <Field label="服务器密码"><input type="password" value={credential} disabled={busy}
      autoComplete="off" onChange={(event) => setCredential(event.target.value)} /></Field>}
    {busy && (progress ? <div className="stack">
      <progress aria-label="备份下载进度" max={progress.total} value={progress.bytes} />
      <span role="status">{storageSize(progress.bytes)} / {storageSize(progress.total)}</span>
    </div> : <p role="status">正在核对远程备份…</p>)}
    {error && <p role="alert" className="warning">{error}</p>}
  </Modal>;
}
