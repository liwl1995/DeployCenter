import { Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from './design/ui/button';
import { imageIdValue, type DockerRun, type DockerSnapshot } from './docker-management';
import { Field, Modal } from './ui';

type Rows = 'ports' | 'env' | 'mounts';
export const dockerDefaultPortBinding = '监听地址留空时使用 Docker 默认绑定，通常会将端口开放到服务器的所有网络接口。';
const defaults = {
  ports: { address: '127.0.0.1', host: 0, container: 0, protocol: 'tcp' as const },
  env: { key: '', value: '' },
  mounts: { type: 'bind' as const, source: '', target: '', readonly: false },
};

export function DockerRunForm({ snapshot, seed, onClose, onPreview }: {
  snapshot: DockerSnapshot;
  seed: Partial<DockerRun>;
  onClose: () => void;
  onPreview: (config: DockerRun) => void;
}) {
  const formId = useId();
  const { images, networks, volumes } = snapshot.resources;
  const availableNetworks = networks.filter((row) => row.protected !== '由 Compose 项目管理');
  const [draft, setDraft] = useState<DockerRun>({
    name: '', image: images[0]?.id || '', network: availableNetworks.find((row) => row.name === 'bridge')?.name || availableNetworks[0]?.name || '',
    restart: 'no', ports: [], env: [], mounts: [], args: [], ...seed,
  });
  const set = <Key extends keyof DockerRun>(key: Key, value: DockerRun[Key]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const editRow = <Key extends Rows>(key: Key, index: number, value: DockerRun[Key][number]) =>
    setDraft((previous) => ({ ...previous, [key]: previous[key].map((entry, i) => i === index ? value : entry) }));
  const add = (key: Rows) => setDraft((previous) => ({ ...previous, [key]: [...previous[key], defaults[key]] }));
  const remove = (key: Rows, index: number) => setDraft((previous) => ({ ...previous, [key]: previous[key].filter((_, i) => i !== index) }));
  const group = (label: string, action: string, key: Rows) => (
    <div className="row spread wrap">
      <h3>{label}</h3>
      <Button type="button" variant="neutral" size="compact" onClick={() => add(key)}><Plus size={14} />{action}</Button>
    </div>
  );
  const removeButton = (label: string, key: Rows, index: number) => (
    <Button type="button" variant="ghost" size="icon-compact" aria-label={'移除' + label + ' ' + (index + 1)} onClick={() => remove(key, index)}><X size={15} /></Button>
  );
  return (
    <Modal title="运行容器" wide onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>取消</Button>
      <Button type="submit" form={formId} disabled={!images.length || !availableNetworks.length}>预览配置</Button>
    </>}>
      <form id={formId} className="docker-run-form" onSubmit={(event) => { event.preventDefault(); onPreview(draft); }}>
        <div className="form-grid">
          <Field label="镜像"><select value={draft.image} onChange={(e) => set('image', e.target.value)} required>
            {images.map((row) => <option key={row.id} value={row.id}>{row.id.startsWith('sha256:') ? imageIdValue(row.id) : row.name}</option>)}
          </select></Field>
          <Field label="容器名称"><input data-autofocus value={draft.name} placeholder="nginx-sandbox" required maxLength={128}
            pattern={'[a-zA-Z0-9][a-zA-Z0-9_.\\-]*'} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="重启策略"><select value={draft.restart} onChange={(e) => set('restart', e.target.value as DockerRun['restart'])}>
            <option value="no">不自动重启</option><option value="unless-stopped">除非手动停止</option><option value="always">始终重启</option><option value="on-failure">失败时重启</option>
          </select></Field>
          <Field label="网络"><select value={draft.network} onChange={(e) => set('network', e.target.value)} required>
            {availableNetworks.map((row) => <option key={row.id}>{row.name}</option>)}
          </select></Field>
        </div>
        <section className="docker-form-group">
          {group('端口映射', '添加端口', 'ports')}
          {draft.ports.length > 0 && <p className="note">{dockerDefaultPortBinding}</p>}
          {draft.ports.map((row, index) => (
            <div key={index} className="docker-form-row">
              <Field label="监听地址"><input value={row.address} placeholder="Docker 默认绑定" onChange={(e) => editRow('ports', index, { ...row, address: e.target.value })} /></Field>
              <Field label="服务器端口"><input type="number" min={1} max={65535} required value={row.host || ''} onChange={(e) => editRow('ports', index, { ...row, host: Number(e.target.value) })} /></Field>
              <Field label="容器端口"><input type="number" min={1} max={65535} required value={row.container || ''} onChange={(e) => editRow('ports', index, { ...row, container: Number(e.target.value) })} /></Field>
              <Field label="协议"><select value={row.protocol} onChange={(e) => editRow('ports', index, { ...row, protocol: e.target.value as 'tcp' | 'udp' })}><option value="tcp">TCP</option><option value="udp">UDP</option></select></Field>
              {removeButton('端口', 'ports', index)}
            </div>
          ))}
        </section>
        <section className="docker-form-group">
          {group('环境变量', '添加变量', 'env')}
          {draft.env.map((row, index) => (
            <div key={index} className="docker-form-row docker-form-row-short">
              <Field label="变量名"><input required pattern="[a-zA-Z_][a-zA-Z0-9_]*" placeholder="APP_ENV" value={row.key} onChange={(e) => editRow('env', index, { ...row, key: e.target.value })} /></Field>
              <Field label="变量值"><input type="password" autoComplete="off" value={row.value} onChange={(e) => editRow('env', index, { ...row, value: e.target.value })} /></Field>
              {removeButton('变量', 'env', index)}
            </div>
          ))}
        </section>
        <section className="docker-form-group">
          {group('挂载', '添加挂载', 'mounts')}
          {draft.mounts.map((row, index) => (
            <div key={index} className="docker-form-row">
              <Field label="来源类型"><select value={row.type} onChange={(e) => editRow('mounts', index, { ...row, type: e.target.value as 'bind' | 'volume', source: '' })}><option value="bind">服务器目录</option><option value="volume">Docker 数据卷</option></select></Field>
              <Field label={row.type === 'bind' ? '服务器目录' : '数据卷'}>{row.type === 'bind' ?
                <input value={row.source} placeholder="/srv/app/data" required onChange={(e) => editRow('mounts', index, { ...row, source: e.target.value })} />
                : <select value={row.source} required onChange={(e) => editRow('mounts', index, { ...row, source: e.target.value })}><option value="">请选择</option>{volumes.filter((item) => !item.protected).map((item) => <option key={item.id}>{item.name}</option>)}</select>}</Field>
              <Field label="容器路径"><input value={row.target} placeholder="/data" required onChange={(e) => editRow('mounts', index, { ...row, target: e.target.value })} /></Field>
              <Field label="访问方式"><select value={row.readonly ? 'ro' : 'rw'} onChange={(e) => editRow('mounts', index, { ...row, readonly: e.target.value === 'ro' })}><option value="rw">读写</option><option value="ro">只读</option></select></Field>
              {removeButton('挂载', 'mounts', index)}
            </div>
          ))}
        </section>
        <details className="docker-form-group"><summary>高级参数</summary>
          <div className="form-grid">
            <Field label="命令及参数" wide hint="每行一个参数，空白行忽略。">
              <textarea rows={3} defaultValue={draft.args.join('\n')} onChange={(e) => set('args', e.target.value.split('\n').filter((line) => line.trim()))} />
            </Field>
            <Field label="CPU 核数"><input type="number" min={0.01} max={1024} step={0.01} placeholder="默认不限" value={draft.cpu || ''} onChange={(e) => set('cpu', Number(e.target.value) || undefined)} /></Field>
            <Field label="内存上限（MiB）"><input type="number" min={16} max={4194304} placeholder="默认不限" value={draft.memory || ''} onChange={(e) => set('memory', Number(e.target.value) || undefined)} /></Field>
          </div>
        </details>
      </form>
    </Modal>
  );
}
