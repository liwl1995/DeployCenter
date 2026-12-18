import { useState } from 'react';
import { defaultTransfer, transferData, transferDiff, type ImportPreview, type TransferOptions } from './config-transfer';
import type { Database } from './model';
import { Modal } from './ui';
import { Button } from './design/ui/button';

export function ConfigTransferDialog({ db, preview, onClose, onConfirm }: {
  db: Database;
  preview?: ImportPreview;
  onClose: () => void;
  onConfirm: (options: TransferOptions) => Promise<void>;
}) {
  const source = preview?.source ?? db;
  const [options, setOptions] = useState(() => defaultTransfer(source));
  const [busy, setBusy] = useState(false);
  const selected = transferData(source, options);
  const groups = transferDiff(preview ? db : { ...db, services: [], targets: [], servers: [], jdks: [], mavens: [], history: [] }, selected);
  const action = preview ? '导入' : '导出';
  return <Modal title={action + '配置'} onClose={onClose} closeDisabled={busy} footer={<>
    <Button variant="neutral" disabled={busy} onClick={onClose}>取消</Button>
    <Button disabled={!groups.length || busy} busy={busy} onClick={() => {
      setBusy(true);
      void onConfirm(options).finally(() => setBusy(false));
    }}>确认{action}</Button>
  </>}>
    {preview && <p className="note">文件：{preview.file}。仅导入可信配置，同标识配置会更新，历史冲突保留本机记录。导入前会备份当前数据库。</p>}
    <div className="row spread"><strong>选择服务</strong>
      <Button variant="link" size="compact" disabled={busy} onClick={() => setOptions({ ...options,
        services: options.services.length === source.services.length ? [] : defaultTransfer(source).services })}>
        {options.services.length === source.services.length ? '取消全选' : '全选'}</Button></div>
    <div className="row wrap">{source.services.map((s) =>
      <label key={s.id} className="row"><input type="checkbox" disabled={busy} checked={options.services.includes(s.id)}
        onChange={(e) => setOptions({ ...options, services: e.target.checked ? [...options.services, s.id] :
          options.services.filter((id) => id !== s.id) })} />{s.name}</label>)}</div>
    <p className="note">自动包含关联的部署目标和服务器。不含口令、日志正文和本机偏好。</p>
    <div className="row wrap">{([['standalone', '未关联服务器'], ['environment', '构建环境'], ['history', '历史摘要']] as const)
      .map(([key, label]) => <label className="row" key={key}><input type="checkbox" checked={options[key]} disabled={busy}
        onChange={(e) => setOptions({ ...options, [key]: e.target.checked })} />{label}</label>)}</div>
    <p>将{action} {selected.services.length} 个服务、{selected.servers.length} 台服务器和 {selected.targets.length} 个部署目标</p>
    {groups.map(({ label, rows }) => <details key={label}>
      <summary>{label} · {preview ? ['新增', '更新', '不变', '冲突'].map((state) =>
        state + ' ' + rows.filter((row) => row.status === state).length).join(' / ') : rows.length}</summary>
      {rows.map((row, index) => <p key={index} className={row.reason ? 'warning' : 'note'}>
        {row.name}{preview && ' · ' + row.status}{row.reason && ' · ' + row.reason}</p>)}
    </details>)}
    {!groups.length && <p className="note">没有可{action}的内容，请调整选择。</p>}
  </Modal>;
}
