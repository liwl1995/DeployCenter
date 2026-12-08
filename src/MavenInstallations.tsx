import { useId, useState } from 'react';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { isMavenExecutable, mavenInstallationName, mavenInstallations, mavenPathKey, type MavenInstallation } from './maven';
import { Card, Field, Modal, PathInput } from './ui';
import { Button } from './design/ui/button';
import { MoreMenu } from './EntityActions';
import { BuildToolTable, type BuildToolCheck } from './BuildToolTable';
import type { Notify } from './Toast';

export function MavenInstallations({ api, db, onChange, onCopy, onNotify }: {
  api?: DesktopAPI;
  db: Database;
  onChange: (update: (db: Database) => Database) => void;
  onCopy?: (text: string) => void;
  onNotify: Notify;
}) {
  const [entry, setEntry] = useState<MavenInstallation>();
  const [checking, setChecking] = useState('');
  const [checks, setChecks] = useState<Record<string, BuildToolCheck>>({});
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const formId = useId();
  const installations = mavenInstallations(db);

  async function check(path: string) {
    if (!api || checking) return;
    setChecking(path);
    let result;
    try {
      result = { ok: true, text: await api.checkTool('maven', path) };
    } catch (failure) {
      result = { ok: false, text: String(failure) };
    } finally {
      setChecking('');
    }
    setChecks((old) => ({ ...old, [path]: result }));
  }

  async function scan() {
    if (!api || scanning) return;
    setScanning(true);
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
      const hasNew = found.some((item) => !installations.some((maven) => mavenPathKey(maven.path) === mavenPathKey(item.path)));
      if (!found.length) onNotify('warning', '系统 PATH 中未找到 Maven', '可以手动添加。');
      else onNotify('info', 'PATH 检测完成', hasNew ? '已收录尚未登记的 Maven。' : '系统 PATH 中的 Maven 已在列表中。');
    } catch (failure) {
      onNotify('error', 'Maven 检测失败', String(failure));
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
      {installations.length ? <BuildToolTable kind="maven" onCopy={onCopy}
        onOpen={api && ((path) => { void api.openBuildToolDirectory('maven', path).catch((failure) => onNotify('error', '无法打开 Maven 安装目录', String(failure))); })}
        rows={installations.map((maven) => {
          const key = mavenPathKey(maven.path);
          const refs = db.services.filter((service) => mavenPathKey(service.mavenPath) === key);
          return {
            ...maven, id: key, check: checks[maven.path], checking: checking === maven.path,
            references: refs.map((service) => service.name),
            actions: [
              ...(api ? [{ label: '检测版本', disabled: !!checking, onClick: () => void check(maven.path) }] : []),
              { label: '删除 Maven 配置', destructive: true, disabled: refs.length > 0,
                reason: refs.length ? '仍有服务引用此 Maven' : undefined,
                onClick: () => onChange((old) => ({
                  ...old, mavens: (old.mavens ?? []).filter((item) => mavenPathKey(item.path) !== key),
                })) },
            ],
          };
        })} /> : <p className="empty">尚未配置本机 Maven。项目仍可使用 Wrapper 或系统 PATH 中的 Maven。</p>}
    </Card>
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
  </>;
}
