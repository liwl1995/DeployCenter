import { Boxes, ChevronRight, Coffee, FileText, History, Server, Target, Wrench } from 'lucide-react';
import { Checkbox } from './design/ui/checkbox';
import { EntityIcon } from './entity-icons';
import { useState } from 'react';
import { defaultTransfer, transferData, transferDiff, type ImportPreview, type TransferOptions } from './config-transfer';
import type { Database } from './model';
import { Modal } from './ui';
import { Button } from './design/ui/button';

const icons: Record<string, typeof Boxes> = {
  服务: Boxes, 服务器: Server, 部署目标: Target, JDK: Coffee, Maven: Wrench, 历史摘要: History,
};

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
  const all = options.services.length === source.services.length;
  const conflicts = groups.reduce((sum, group) => sum + group.rows.filter((row) => row.reason).length, 0);
  return <Modal wide size="form" title={action + '配置'} onClose={onClose} closeDisabled={busy} footer={<>
    <Button variant="neutral" disabled={busy} onClick={onClose}>取消</Button>
    <Button disabled={!groups.length || busy} busy={busy} onClick={() => {
      setBusy(true);
      void onConfirm(options).finally(() => setBusy(false));
    }}>确认{action}</Button>
  </>}>
    <div className="config-transfer">
      {preview && <div className="transfer-file">
        <FileText size={15} /><span title={preview.file}>文件：{preview.file}</span>
        {conflicts > 0 && <strong>{conflicts} 项冲突</strong>}
      </div>}
      <div className="transfer-columns">
        <section className="transfer-selection">
          <header><strong>选择服务</strong><small>{options.services.length} / {source.services.length}</small>
            {!!source.services.length && <Button variant="link" size="compact" disabled={busy}
              onClick={() => setOptions({ ...options, services: all ? [] : defaultTransfer(source).services })}>
              {all ? '取消全选' : '全选'}</Button>}
          </header>
          <div className="transfer-services">
            {source.services.map((s) => <label key={s.id}>
              <Checkbox disabled={busy} checked={options.services.includes(s.id)}
                onCheckedChange={(checked) => setOptions({ ...options, services: checked ? [...options.services, s.id] :
                  options.services.filter((id) => id !== s.id) })} />
              <EntityIcon kind="service" icon={s.icon} size={16} />
              <span title={s.name}>{s.name}</span>
            </label>)}
            {!source.services.length && <p className="note">没有可选服务</p>}
          </div>
          <div className="transfer-options">
            <strong>附加内容</strong>
            {([['standalone', '未关联服务器'], ['environment', '构建环境'], ['history', '历史摘要']] as const)
              .map(([key, label]) => <label key={key}><Checkbox checked={options[key]} disabled={busy}
                onCheckedChange={(checked) => setOptions({ ...options, [key]: checked })} />{label}</label>)}
          </div>
        </section>
        <section className="transfer-preview">
          <header><strong>{action}预览</strong></header>
          <div className="transfer-summary">将{action} <b>{selected.services.length}</b> 个服务、<b>{selected.servers.length}</b> 台服务器和 <b>{selected.targets.length}</b> 个部署目标</div>
          <div className="transfer-groups">
            {groups.map(({ label, rows }) => {
              const Icon = icons[label];
              return <details key={label}>
                <summary><ChevronRight size={14} /><Icon size={16} /><strong>{label}</strong>
                  <small>{rows.length}</small>
                  {preview && <span className="transfer-stats">{['新增', '更新', '不变', '冲突'].map((state) => {
                    const count = rows.filter((row) => row.status === state).length;
                    return count ? <span key={state} data-conflict={state === '冲突'}>{state} {count}</span> : null;
                  })}</span>}
                </summary>
                {rows.map((row, index) => <div key={index} className="transfer-detail">
                  <span>{row.name}</span>{preview && <small data-conflict={!!row.reason}>{row.status}</small>}
                  {row.reason && <div>{row.reason}</div>}
                </div>)}
              </details>;
            })}
            {!groups.length && <p className="note">没有可{action}的内容，请调整选择。</p>}
          </div>
        </section>
      </div>
      <div className="transfer-note">{preview
        ? '请确认文件来源可信。导入前会备份当前数据库。同标识配置会更新，历史冲突保留本机记录。'
        : '自动包含关联的部署目标和服务器。导出不含口令、日志正文和本机偏好。'}</div>
    </div>
  </Modal>;
}
