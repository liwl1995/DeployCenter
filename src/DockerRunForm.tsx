import { Eye, EyeOff, FolderOpen, Plus, X } from 'lucide-react';
import { useId, useRef, useState, type ComponentProps } from 'react';
import { Button } from './design/ui/button';
import { dockerDefaultPortBinding, imageIdValue, type DockerRun, type DockerSnapshot } from './docker-management';
import { dockerRunFormSchema, importDockerEnvFile } from './docker-run-validation';
import { Field, Modal } from './ui';

type Rows = 'ports' | 'env' | 'mounts';
const defaults = {
  ports: { address: '127.0.0.1', host: 0, container: 0, protocol: 'tcp' as const },
  env: { key: '', value: '' },
  mounts: { type: 'bind' as const, source: '', target: '', readonly: false },
};

function EnvironmentValue({ visible, onToggle, ...input }: ComponentProps<'input'> & {
  visible: boolean;
  onToggle: () => void;
}) {
  const label = visible ? '隐藏变量值' : '显示变量值';
  return <div className="docker-env-value">
    <input {...input} type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false} />
    <Button type="button" variant="ghost" size="icon-compact" aria-label={label} title={label}
      aria-controls={input.id} onClick={onToggle}>{visible ? <EyeOff size={15} /> : <Eye size={15} />}</Button>
  </div>;
}

export function DockerRunForm({ snapshot, seed, onClose, onPreview }: {
  snapshot: DockerSnapshot;
  seed: Partial<DockerRun>;
  onClose: () => void;
  onPreview: (config: DockerRun) => void;
}) {
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const envFile = useRef<HTMLInputElement>(null);
  const [attempted, setAttempted] = useState(false);
  const [visibleEnv, setVisibleEnv] = useState<number>();
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ text: string; failed?: boolean }>();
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
  const remove = (key: Rows, index: number) => {
    if (key === 'env') setVisibleEnv(undefined);
    setDraft((previous) => ({ ...previous, [key]: previous[key].filter((_, i) => i !== index) }));
  };
  async function importEnv(file: File) {
    if (file.size > 2 * 1024 * 1024) {
      setImportResult({ text: '环境变量文件不能超过 2 MB。', failed: true });
      return;
    }
    setImporting(true);
    setImportResult(undefined);
    try {
      const bytes = await file.arrayBuffer().catch(() => { throw new Error('无法读取环境变量文件，请重新选择。'); });
      const merged = importDockerEnvFile(bytes, draft.env);
      set('env', merged);
      setVisibleEnv(undefined);
      setImportResult({ text: `已导入 ${merged.length - draft.env.length} 个环境变量。` });
    } catch (error) {
      setImportResult({ text: error instanceof Error ? error.message : '无法导入环境变量文件。', failed: true });
    } finally {
      setImporting(false);
    }
  }
  const validation = attempted ? dockerRunFormSchema.safeParse(draft) : undefined;
  const errors = new Map<string, string>();
  if (validation && !validation.success) {
    for (const issue of validation.error.issues) {
      const path = issue.path.join('.');
      if (!errors.has(path)) errors.set(path, issue.message);
    }
  }
  const errorFor = (...path: (string | number)[]) => errors.get(path.join('.'));
  const group = (label: string, action: string, key: Rows) => (
    <div className="row spread wrap">
      <h3>{label}</h3>
      <div className="row wrap">
        {key === 'env' && <Button type="button" variant="neutral" size="compact" onClick={() => envFile.current?.click()}>
          <FolderOpen size={14} />导入变量文件
        </Button>}
        <Button type="button" variant="neutral" size="compact" onClick={() => add(key)}><Plus size={14} />{action}</Button>
      </div>
    </div>
  );
  const removeButton = (label: string, key: Rows, index: number) => (
    <Button type="button" variant="ghost" size="icon-compact" aria-label={'移除' + label + ' ' + (index + 1)} onClick={() => remove(key, index)}><X size={15} /></Button>
  );
  return (
    <Modal title="运行容器" wide size="form" onClose={onClose} footer={<>
      <Button variant="neutral" onClick={onClose}>取消</Button>
      <Button type="submit" form={formId} disabled={importing || !images.length || !availableNetworks.length}>预览配置</Button>
    </>}>
      <form id={formId} ref={formRef} className="docker-run-form" noValidate onSubmit={(event) => {
        event.preventDefault();
        if (importing) return;
        const result = dockerRunFormSchema.safeParse(draft);
        if (result.success) {
          if (event.currentTarget.reportValidity()) onPreview(result.data);
          return;
        }
        setAttempted(true);
        requestAnimationFrame(() => {
          const invalid = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-docker-group-error]');
          const advanced = invalid?.closest('details');
          if (advanced) advanced.open = true;
          invalid?.focus();
        });
      }}>
        {errors.size > 0 && <p className="warning" role="alert">请检查标记的输入项。</p>}
        <div className="form-grid">
          <Field label="镜像" error={errorFor('image')}><select value={draft.image} onChange={(e) => set('image', e.target.value)} required>
            {images.map((row) => <option key={row.id} value={row.id}>{row.id.startsWith('sha256:') ? imageIdValue(row.id) : row.name}</option>)}
          </select></Field>
          <Field label="容器名称" error={errorFor('name')}><input data-autofocus value={draft.name} placeholder="nginx-sandbox" required maxLength={128}
            pattern={'[a-zA-Z0-9][a-zA-Z0-9_.\\-]*'} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="重启策略" error={errorFor('restart')}><select value={draft.restart} onChange={(e) => set('restart', e.target.value as DockerRun['restart'])}>
            <option value="no">不自动重启</option><option value="unless-stopped">除非手动停止</option><option value="always">始终重启</option><option value="on-failure">失败时重启</option>
          </select></Field>
          <Field label="网络" error={errorFor('network')}><select value={draft.network} onChange={(e) => set('network', e.target.value)} required>
            {availableNetworks.map((row) => <option key={row.id}>{row.name}</option>)}
          </select></Field>
        </div>
        <section className="docker-form-group">
          {group('端口映射', '添加端口', 'ports')}
          {errorFor('ports') && <p className="field-error" tabIndex={-1} data-docker-group-error>{errorFor('ports')}</p>}
          {draft.ports.length > 0 && <p className="note">{dockerDefaultPortBinding}</p>}
          {draft.ports.map((row, index) => (
            <div key={index} className="docker-form-row">
              <Field label="监听地址" error={errorFor('ports', index, 'address')}><input value={row.address} placeholder="Docker 默认绑定" onChange={(e) => editRow('ports', index, { ...row, address: e.target.value })} /></Field>
              <Field label="服务器端口" error={errorFor('ports', index, 'host')}><input type="number" min={1} max={65535} required value={row.host || ''} onChange={(e) => editRow('ports', index, { ...row, host: Number(e.target.value) })} /></Field>
              <Field label="容器端口" error={errorFor('ports', index, 'container')}><input type="number" min={1} max={65535} required value={row.container || ''} onChange={(e) => editRow('ports', index, { ...row, container: Number(e.target.value) })} /></Field>
              <Field label="协议" error={errorFor('ports', index, 'protocol')}><select value={row.protocol} onChange={(e) => editRow('ports', index, { ...row, protocol: e.target.value as 'tcp' | 'udp' })}><option value="tcp">TCP</option><option value="udp">UDP</option></select></Field>
              {removeButton('端口', 'ports', index)}
            </div>
          ))}
        </section>
        <fieldset className="docker-form-group docker-env-group" aria-label="环境变量" disabled={importing}>
          {group('环境变量', '添加变量', 'env')}
          <input ref={envFile} hidden type="file" aria-label="选择本机环境变量文件" onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void importEnv(file);
          }} />
          <p className="note">支持 UTF-8 文件，每行填写「变量名=值」。保留值中的引号和空格。</p>
          {importing && <p className="note" role="status">正在读取变量文件…</p>}
          {importResult && <p className={importResult.failed ? 'field-error' : 'note'} role={importResult.failed ? 'alert' : 'status'}>{importResult.text}</p>}
          {errorFor('env') && <p className="field-error" tabIndex={-1} data-docker-group-error>{errorFor('env')}</p>}
          {draft.env.map((row, index) => (
            <div key={index} className="docker-form-row docker-form-row-short">
              <Field label="变量名" error={errorFor('env', index, 'key')}><input required pattern="[a-zA-Z_][a-zA-Z0-9_]*" placeholder="APP_ENV" value={row.key} onChange={(e) => editRow('env', index, { ...row, key: e.target.value })} /></Field>
              <Field label="变量值" error={errorFor('env', index, 'value')}>
                <EnvironmentValue visible={visibleEnv === index} onToggle={() => setVisibleEnv((current) => current === index ? undefined : index)}
                  value={row.value} onChange={(e) => editRow('env', index, { ...row, value: e.target.value })} />
              </Field>
              {removeButton('变量', 'env', index)}
            </div>
          ))}
        </fieldset>
        <section className="docker-form-group">
          {group('挂载', '添加挂载', 'mounts')}
          {errorFor('mounts') && <p className="field-error" tabIndex={-1} data-docker-group-error>{errorFor('mounts')}</p>}
          {draft.mounts.map((row, index) => (
            <div key={index} className="docker-form-row">
              <Field label="来源类型" error={errorFor('mounts', index, 'type')}><select value={row.type} onChange={(e) => editRow('mounts', index, { ...row, type: e.target.value as 'bind' | 'volume', source: '' })}><option value="bind">服务器目录</option><option value="volume">Docker 数据卷</option></select></Field>
              <Field label={row.type === 'bind' ? '服务器目录' : '数据卷'} error={errorFor('mounts', index, 'source')}>{row.type === 'bind' ?
                <input value={row.source} placeholder="/srv/app/data" required onChange={(e) => editRow('mounts', index, { ...row, source: e.target.value })} />
                : <select value={row.source} required onChange={(e) => editRow('mounts', index, { ...row, source: e.target.value })}><option value="">请选择</option>{volumes.filter((item) => !item.protected).map((item) => <option key={item.id}>{item.name}</option>)}</select>}</Field>
              <Field label="容器路径" error={errorFor('mounts', index, 'target')}><input value={row.target} placeholder="/data" required onChange={(e) => editRow('mounts', index, { ...row, target: e.target.value })} /></Field>
              <Field label="访问方式" error={errorFor('mounts', index, 'readonly')}><select value={row.readonly ? 'ro' : 'rw'} onChange={(e) => editRow('mounts', index, { ...row, readonly: e.target.value === 'ro' })}><option value="rw">读写</option><option value="ro">只读</option></select></Field>
              {removeButton('挂载', 'mounts', index)}
            </div>
          ))}
        </section>
        <details className="docker-form-group"><summary>高级参数</summary>
          <div className="form-grid">
            <Field label="命令及参数" wide hint="每行一个参数，空白行忽略。" error={errorFor('args') || draft.args.map((_, index) => errorFor('args', index)).find(Boolean)}>
              <textarea rows={3} defaultValue={draft.args.join('\n')} onChange={(e) => set('args', e.target.value.split('\n').filter((line) => line.trim()))} />
            </Field>
            <Field label="CPU 核数" error={errorFor('cpu')}><input type="number" min={0.01} max={1024} step={0.01} placeholder="默认不限" value={draft.cpu ?? ''} onChange={(e) => set('cpu', e.target.value === '' ? undefined : Number(e.target.value))} /></Field>
            <Field label="内存上限（MiB）" error={errorFor('memory')}><input type="number" min={16} max={4194304} placeholder="默认不限" value={draft.memory ?? ''} onChange={(e) => set('memory', e.target.value === '' ? undefined : Number(e.target.value))} /></Field>
          </div>
        </details>
      </form>
    </Modal>
  );
}
