import { useId, useState } from 'react';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { buildService, isMavenExecutable, mavenInstallationName, mavenInstallations, mavenPathKey, type MavenInstallation } from './maven';
import { Badge, Card, Field, Modal, PathInput } from './ui';
import { Button } from './design/ui/button';
import { MoreMenu } from './EntityActions';
import { CompactStatus, compactVersion, shortReason } from './compact-list';

export function MavenInstallations({ api, db, onChange, onCopy }: {
  api?: DesktopAPI;
  db: Database;
  onChange: (update: (db: Database) => Database) => void;
  onCopy?: (text: string) => void;
}) {
  const [entry, setEntry] = useState<MavenInstallation>();
  const [defaultChange, setDefaultChange] = useState<{ entry?: MavenInstallation }>();
  const [references, setReferences] = useState<{ name: string; services: string[] }>();
  const [jdk, setJdk] = useState<string>();
  const [checking, setChecking] = useState('');
  const [checks, setChecks] = useState<Record<string, { ok: boolean; text: string; jdk: string }>>({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [scanning, setScanning] = useState(false);
  const formId = useId();
  const installations = mavenInstallations(db);
  const selectedJdk = jdk === undefined ? db.jdks[0]?.name ?? '' : db.jdks.some((item) => item.name === jdk) ? jdk : '';
  const defaultUsers = db.services.filter((service) => service.tool !== 'wrapper' && service.useDefaultMaven);

  async function check(path: string) {
    if (!api || checking) return;
    setChecking(path);
    let result;
    try {
      result = { ok: true, text: await api.checkTool('maven', path, selectedJdk), jdk: selectedJdk };
    } catch (failure) {
      result = { ok: false, text: String(failure), jdk: selectedJdk };
    } finally {
      setChecking('');
    }
    setChecks((old) => ({ ...old, [path]: result }));
  }

  async function scan() {
    if (!api || scanning) return;
    setScanning(true);
    setMessage('');
    try {
      const found = await api.detectMavens();
      if (found.length) onChange((old) => {
        const paths = new Set(mavenInstallations(old).map((item) => mavenPathKey(item.path)));
        const added = found.filter((item) => {
          const key = mavenPathKey(item.path);
          if (paths.has(key)) return false;
          paths.add(key);
          return true;
        });
        return added.length ? { ...old, mavens: [...(old.mavens ?? []), ...added] } : old;
      });
      setMessage(found.length ? 'PATH 检测完成，已收录尚未登记的 Maven。' : '系统 PATH 中未找到 Maven，请手动添加。');
    } catch (failure) {
      setMessage(String(failure));
    } finally {
      setScanning(false);
    }
  }

  return <>
    <Card className="compact-records tools-records" title="本机 Maven"
      action={<div className="row">{api && <MoreMenu label="更多 Maven 管理操作" actions={[
        { label: '检测 PATH 中的 Maven', disabled: scanning, onClick: () => void scan() },
      ]} />}<Button variant="default" size="compact" onClick={() => {
        setError('');
        setEntry({ name: '', path: '' });
      }}>添加 Maven</Button></div>}>
      {message && <p className="note" role="status">{message}</p>}
      {installations.length ? <>
        {api && <div className="row">
          <label className="row">检测使用的 JDK <select value={selectedJdk} onChange={(event) => setJdk(event.target.value)}>
            <option value="">系统 Java</option>
            {db.jdks.map((item) => <option key={item.name}>{item.name}</option>)}
          </select></label>
        </div>}
        <table className="compact-table jdk-table" aria-label="本机 Maven 列表">
          <colgroup><col className="tool-state-col" /><col className="tool-name-col" />
            <col className="tool-version-col" /><col /><col className="tool-refs-col" /><col className="tool-menu-col" /></colgroup>
          <thead><tr><th scope="col">状态</th><th scope="col">名称</th><th scope="col">实际版本</th>
            <th scope="col">可执行文件</th><th scope="col">关联服务</th><th scope="col"><span className="compact-visually-hidden">操作</span></th></tr></thead>
          <tbody>{installations.map((maven) => {
            const key = mavenPathKey(maven.path);
            const isDefault = db.defaultMaven === maven.path;
            const refs = db.services.filter((service) => service.tool !== 'wrapper' &&
              mavenPathKey(buildService(db, service).mavenPath) === key);
            const probe = checks[maven.path]?.jdk === selectedJdk ? checks[maven.path] : undefined;
            const label = checking === maven.path ? '检测中' : probe?.ok ? '可用' : probe ? '不可用' : '未检测';
            const savedReference = refs.length || db.services.some((service) => mavenPathKey(service.mavenPath) === key);
            const deletionReason = savedReference ? '仍有服务引用此 Maven' : isDefault ? '请先取消默认 Maven' : '';
            return <tr key={key} className="compact-data-row" aria-label={'Maven ' + maven.name}>
              <td><CompactStatus label={label} tone={checking === maven.path ? 'progress' : probe?.ok ? 'good' : probe ? 'warn' : 'neutral'} /></td>
              <td><div className="compact-item-name"><span title={maven.name} className="compact-ellipsis">{maven.name}</span>
                {isDefault && <Badge>默认</Badge>}
              </div></td>
              <td><span className="compact-ellipsis compact-mono" title={probe?.text}>
                {probe ? probe.ok ? compactVersion(probe.text, 'maven') : shortReason(probe.text) : '—'}
              </span></td>
              <td><span className="compact-ellipsis compact-path" title={maven.path}>{maven.path}</span></td>
              <td title={refs.map((service) => service.name).join('、')}>{refs.length} 个服务</td>
              <td><MoreMenu label={'更多 Maven 操作 · ' + maven.name} actions={[
                ...(api ? [{ label: '检测版本', disabled: !!checking, onClick: () => void check(maven.path) }] : []),
                ...(refs.length ? [{ label: '查看关联服务', onClick: () => setReferences({
                  name: maven.name, services: refs.map((service) => service.name),
                }) }] : []),
                { label: isDefault ? '取消默认' : '设为默认', disabled: !isMavenExecutable(maven.path),
                  onClick: () => setDefaultChange({ entry: isDefault ? undefined : maven }) },
                ...(onCopy ? [{ label: '复制路径', onClick: () => onCopy(maven.path) }] : []),
                ...(api ? [{ label: '打开安装目录', onClick: () => {
                  void api.openMavenDirectory(maven.path).catch((failure) => setMessage(String(failure)));
                } }] : []),
                { label: '删除 Maven 配置', destructive: true, disabled: !!deletionReason, reason: deletionReason,
                  onClick: () => onChange((old) => ({ ...old, mavens: (old.mavens ?? []).filter((item) => mavenPathKey(item.path) !== key) })) },
              ]} /></td>
            </tr>;
          })}</tbody>
        </table>
      </> : <p className="empty">尚未配置本机 Maven。项目仍可使用 Wrapper 或系统 PATH 中的 Maven。</p>}
    </Card>
    {references && <Modal title={references.name + ' · 关联服务'} onClose={() => setReferences(undefined)}>
      <ul>{references.services.map((name, index) => <li key={index}>{name}</li>)}</ul>
    </Modal>}
    {entry && <Modal title="添加 Maven" onClose={() => setEntry(undefined)} footer={<>
      <Button type="button" variant="neutral" onClick={() => setEntry(undefined)}>取消</Button>
      <Button type="submit" form={formId}>添加</Button>
    </>}>
      <form id={formId} className="form-grid" onSubmit={(event) => {
        event.preventDefault();
        const next = { name: entry.name.trim(), path: entry.path.trim() };
        if (!next.name || !isMavenExecutable(next.path)) {
          setError('请输入名称，并选择 Maven 安装目录下的 bin/mvn.cmd。');
          return;
        }
        if (installations.some((item) => mavenPathKey(item.path) === mavenPathKey(next.path))) {
          setError('此 Maven 路径已在列表中。');
          return;
        }
        onChange((old) => ({ ...old, mavens: [...(old.mavens ?? []), next] }));
        setEntry(undefined);
      }}>
        <Field label="名称" wide><input required value={entry.name} onChange={(event) => setEntry({ ...entry, name: event.target.value })} /></Field>
        <Field label="Maven 可执行文件" wide><PathInput label="Maven 可执行文件" kind="maven" required value={entry.path}
          onChange={(path) => setEntry({ name: entry.name || (isMavenExecutable(path) ? mavenInstallationName(path) : ''), path })}
          onError={(failure) => setError(String(failure))} /></Field>
        {error && <p role="alert" className="warning">{error}</p>}
      </form>
    </Modal>}
    {defaultChange && <Modal title={defaultChange.entry ? '设置默认 Maven' : '取消默认 Maven'}
      onClose={() => setDefaultChange(undefined)} footer={<>
        <Button variant="neutral" onClick={() => setDefaultChange(undefined)}>取消</Button>
        <Button onClick={() => {
          const selected = defaultChange.entry;
          onChange((old) => ({ ...old, defaultMaven: selected?.path,
            mavens: selected && !old.mavens?.some((item) => item.path === selected.path)
              ? [...(old.mavens ?? []), selected] : old.mavens }));
          setDefaultChange(undefined);
        }}>确认</Button>
      </>}>
      <p>选择默认 Maven 的服务将在下次构建时使用 {defaultChange.entry?.name ?? '系统 PATH 中的 Maven'}。</p>
      {defaultUsers.length > 0 && <p className="note">使用默认 Maven 的服务 · {defaultUsers.map((service) => service.name).join('、')}</p>}
    </Modal>}
  </>;
}
