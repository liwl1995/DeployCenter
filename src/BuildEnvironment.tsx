import { Button } from './design/ui/button';
import { useEffect, useId, useRef, useState } from 'react';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { MavenInstallations } from './MavenInstallations';
import { Card } from './ui';
import { MoreMenu } from './EntityActions';
import { BuildToolTable, type BuildToolCheck } from './BuildToolTable';
import { PageTabs } from './design/ui/page-tabs';
import type { Notify } from './Toast';

const buildEnvironmentTabs = [
  { value: 'jdk', label: 'JDK 管理' },
  { value: 'maven', label: 'Maven 管理' },
] as const;
type BuildEnvironmentTab = (typeof buildEnvironmentTabs)[number]['value'];

async function readJdk(api: DesktopAPI, path: string): Promise<BuildToolCheck> {
  try {
    return { ok: true, text: await api.checkTool('jdk', path) };
  } catch (error) {
    return { ok: false, text: String(error) };
  }
}

export function useBuildEnvironmentChecks(api: DesktopAPI | undefined, db: Database, enabled: boolean) {
  const [jdks, setJdks] = useState<Record<string, BuildToolCheck>>({}),
    [refresh, setRefresh] = useState(0),
    [running, setRunning] = useState(false),
    [error, setError] = useState('');
  const [checking, setChecking] = useState('');
  const revision = useRef(0);
  const key = JSON.stringify(db.jdks);
  useEffect(() => {
    if (!api || !enabled) return;
    revision.current++;
    let alive = true;
    setJdks({});
    setError('');
    setRunning(true);
    void (async () => {
      try {
        await api.save(db);
        // 顺序检测，避免同一时间启动大量 Java 子进程。
        for (const jdk of db.jdks) {
          if (!alive) return;
          setChecking(jdk.name);
          const result = await readJdk(api, jdk.path);
          if (alive) setJdks((old) => ({ ...old, [jdk.name]: result }));
        }
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) {
          setRunning(false);
          setChecking('');
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, enabled, key, refresh]);
  async function checkJdk(jdk: Database['jdks'][number]) {
    if (!api || running) return;
    const current = revision.current;
    setRunning(true);
    setChecking(jdk.name);
    const result = await readJdk(api, jdk.path);
    if (current === revision.current) {
      setJdks((old) => ({ ...old, [jdk.name]: result }));
      setChecking('');
      setRunning(false);
    }
  }
  return { jdks, checking, error, running, checkJdk, refresh: () => setRefresh((r) => r + 1) };
}

export function BuildEnvironment({
  api,
  db,
  checks,
  onChangeMaven,
  onCopy,
  onNotify,
  onAdd,
  onScan,
  onDelete,
  deletionReason,
}: {
  api?: DesktopAPI;
  db: Database;
  checks: ReturnType<typeof useBuildEnvironmentChecks>;
  onChangeMaven: (update: (db: Database) => Database) => void;
  onCopy?: (text: string) => void;
  onNotify: Notify;
  onAdd: () => void;
  onScan?: () => void;
  onDelete: (name: string) => void;
  deletionReason: (name: string) => string;
}) {
  const [tab, setTab] = useState<BuildEnvironmentTab>('jdk');
  const tabsId = useId();
  const { jdks, checking, error, running, refresh, checkJdk } = checks;
  const refreshAction = {
    label: '重新检测',
    disabled: running,
    reason: running ? '正在检测，请稍候' : undefined,
    onClick: refresh,
  };
  return (
    <>
      <PageTabs className="service-workspace-tabs" aria-label="构建环境分类" value={tab} onValueChange={setTab}
        items={[...buildEnvironmentTabs]} idPrefix={tabsId} controls={(value) => tabsId + '-panel-' + value} />
      <div className="service-workspace-scroll">
        <section role="tabpanel" aria-labelledby={tabsId + '-jdk'} id={tabsId + '-panel-jdk'} hidden={tab !== 'jdk'}>
          <Card
            className="compact-records tools-records"
            title="本机 JDK"
            action={
              <div className="row">
                {onScan && <MoreMenu
                  label="更多 JDK 管理操作"
                  actions={[{ label: '扫描本机 JDK', onClick: onScan }, refreshAction]}
                />}
                <Button variant="default" size="compact" onClick={onAdd}>
                  添加 JDK
                </Button>
              </div>
            }
          >
            {db.jdks.length > 0 && <BuildToolTable kind="jdk" onCopy={onCopy}
              onOpen={api && ((path) => { void api.openBuildToolDirectory('jdk', path).catch((failure) => onNotify('error', '无法打开 JDK 安装目录', String(failure))); })}
              rows={db.jdks.map((jdk) => {
                const reason = deletionReason(jdk.name);
                return {
                  ...jdk, id: jdk.name, check: jdks[jdk.name],
                  checking: checking === jdk.name, waiting: running,
                  references: db.services.filter((service) => service.jdk === jdk.name).map((service) => service.name),
                  actions: [
                    ...(api ? [{ label: '检测版本', disabled: running, onClick: () => void checkJdk(jdk) }] : []),
                    { label: '删除 JDK 配置', disabled: !!reason, reason, destructive: true, onClick: () => onDelete(jdk.name) },
                  ],
                };
              })} />}
            {!db.jdks.length && (
              <p className="empty">尚未配置 JDK。添加完整 JDK 后，服务才能重新构建。</p>
            )}
          </Card>
          {error && <p className="warning" role="alert">{error}</p>}
        </section>
        <section role="tabpanel" aria-labelledby={tabsId + '-maven'} id={tabsId + '-panel-maven'} hidden={tab !== 'maven'}>
          <MavenInstallations api={api} db={db} onChange={onChangeMaven} onCopy={onCopy} onNotify={onNotify} />
        </section>
      </div>
      <footer className="deployment-footer">
        <p className="note">JAVA_HOME 和 PATH 仅作用于本次构建，不修改系统环境；版本检测不会执行项目构建。</p>
      </footer>
    </>
  );
}
