import { Button } from './design/ui/button';
import { useEffect, useId, useRef, useState } from 'react';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import { ToolDialog, type ToolDialogState } from './ToolDialog';
import { availableName, referencesTool, toolsFor, type Installation, type ToolKind } from './buildTools';
import { mavenPathKey } from './maven';
import { pendingSchedule, type ReleaseSchedule } from './schedules';
import type { Task } from './model';
import { Card } from './ui';
import { MoreMenu } from './EntityActions';
import { shortReason } from './compact-list';
import { BuildToolTable, type BuildToolCheck } from './BuildToolTable';
import { PageTabs } from './design/ui/page-tabs';
import type { Notify } from './Toast';

const buildEnvironmentTabs = [
  { value: 'jdk', label: 'JDK 管理' },
  { value: 'maven', label: 'Maven 管理' },
] as const;
type BuildEnvironmentTab = (typeof buildEnvironmentTabs)[number]['value'];

async function readTool(api: DesktopAPI, kind: ToolKind, path: string): Promise<BuildToolCheck> {
  try {
    return { ok: true, text: await api.checkTool(kind, path) };
  } catch (error) {
    const reason = shortReason(String(error));
    return { ok: false, text: /[\u4e00-\u9fff]/.test(reason) ? reason : '检测失败，请核对安装路径与执行权限' };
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
        // 顺序检测，避免同一时间启动大量 Java 子进程。
        for (const jdk of db.jdks) {
          if (!alive) return;
          setChecking(jdk.path);
          const result = await readTool(api, 'jdk', jdk.path);
          if (alive) setJdks((old) => ({ ...old, [jdk.path]: result }));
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
    setChecking(jdk.path);
    const result = await readTool(api, 'jdk', jdk.path);
    if (current === revision.current) {
      setJdks((old) => ({ ...old, [jdk.path]: result }));
      setChecking('');
      setRunning(false);
    }
  }
  const [mavens, setMavens] = useState<Record<string, BuildToolCheck>>({});
  const [checkingMaven, setCheckingMaven] = useState('');
  const generation = useRef(0);
  const paths = JSON.stringify(toolsFor(db, 'maven').map((item) => item.path));
  useEffect(() => {
    generation.current++;
    setCheckingMaven('');
    const active = new Set<string>(JSON.parse(paths));
    setMavens((old) => Object.fromEntries(Object.entries(old).filter(([path]) => active.has(path))));
  }, [paths]);
  async function checkMaven(entry: Installation) {
    if (!api || checkingMaven) return;
    const current = generation.current;
    setCheckingMaven(entry.path);
    const result = await readTool(api, 'maven', entry.path);
    if (current !== generation.current) return;
    setMavens((old) => ({ ...old, [entry.path]: result }));
    setCheckingMaven('');
  }
  return { jdks, checking, error, running, checkJdk, refresh: () => setRefresh((r) => r + 1),
    mavens, checkingMaven, checkMaven, setMavens };
}

export function BuildEnvironment({ api, db, checks, onChange, onCopy, onNotify, schedules = [], unfinished = [], taskRunning }: {
  api?: DesktopAPI;
  db: Database;
  checks: ReturnType<typeof useBuildEnvironmentChecks>;
  onChange: (db: Database) => void;
  onCopy?: (text: string) => void;
  onNotify: Notify;
  schedules?: ReleaseSchedule[];
  unfinished?: Task[];
  taskRunning?: boolean;
}) {
  const [tab, setTab] = useState<BuildEnvironmentTab>('jdk');
  const [dialog, setDialog] = useState<ToolDialogState>();
  const [scanning, setScanning] = useState(false);
  const tabsId = useId();
  async function scan(kind: ToolKind) {
    if (!api || scanning) return;
    setScanning(true);
    try {
      const found = await (kind === 'jdk' ? api.detectJdks() : api.detectMavens());
      const existing = toolsFor(db, kind);
      const candidates: Installation[] = [];
      for (const item of found) {
        if (candidates.some((row) => mavenPathKey(row.path) === mavenPathKey(item.path))) continue;
        candidates.push({ path: item.path, name: availableName(item.name, [...existing, ...candidates]) });
      }
      if (!candidates.length) onNotify('warning', kind === 'jdk' ? '未找到完整 JDK' : '系统 PATH 中未找到 Maven', '可以手动添加。');
      else setDialog({ kind, mode: 'scan', candidates });
    } catch (error) { onNotify('error', '扫描失败，请重试或手动添加', String(error)); }
    finally { setScanning(false); }
  }
  return <>
    <PageTabs className="service-workspace-tabs" aria-label="构建环境分类" value={tab} onValueChange={setTab}
      items={[...buildEnvironmentTabs]} idPrefix={tabsId} controls={(value) => tabsId + '-panel-' + value} />
    <div className="service-workspace-scroll">
      {buildEnvironmentTabs.map(({ value: kind }) => {
        const jdk = kind === 'jdk';
        const title = jdk ? 'JDK' : 'Maven';
        const entries = toolsFor(db, kind);
        const running = jdk ? checks.running : !!checks.checkingMaven;
        return <section key={kind} role="tabpanel" aria-labelledby={tabsId + '-' + kind} id={tabsId + '-panel-' + kind} hidden={tab !== kind}>
          <Card className="compact-records tools-records" title={'本机 ' + title} action={<div className="row">
            {api && <MoreMenu label={'更多 ' + title + ' 管理操作'} actions={[
              { label: jdk ? '扫描本机 JDK' : '检测 PATH 中的 Maven', disabled: scanning, onClick: () => void scan(kind) },
              ...(jdk ? [{ label: '重新检测', disabled: running, onClick: checks.refresh }] : []),
            ]} />}
            <Button size="compact" disabled={scanning} onClick={() => setDialog({ kind, mode: 'add' })}>添加 {title}</Button>
          </div>}>
            {entries.length ? <BuildToolTable kind={kind} onCopy={onCopy}
              onOpen={api && ((path) => void api.openBuildToolDirectory(kind, path).catch((error) => onNotify('error', '无法打开安装目录', String(error))))}
              rows={entries.map((entry) => {
                const check = (jdk ? checks.jdks : checks.mavens)[entry.path];
                const uses = (task: Task) => referencesTool(task.service, kind, entry);
                const references = db.services.filter((service) => referencesTool(service, kind, entry)).map((service) => service.name);
                const reason = taskRunning ? '请等待任务结束' : references.length ? '仍有服务引用此工具'
                  : unfinished.some(uses) ? '未处理的中断任务引用此工具'
                  : schedules.some((plan) => (pendingSchedule(plan) || plan.state === 'executing') && uses(plan.task)) ? '未结束的发布计划引用此工具' : '';
                return { ...entry, id: entry.path, check, references,
                  checking: (jdk ? checks.checking : checks.checkingMaven) === entry.path, waiting: jdk && running,
                  actions: [
                    { label: '编辑', onClick: () => setDialog({ kind, mode: 'edit', entry }) },
                    ...(check && !check.ok ? [{ label: '重新定位安装目录', onClick: () => setDialog({ kind, mode: 'locate', entry }) }] : []),
                    ...(api ? [{ label: '检测版本', disabled: running, onClick: () => void (jdk ? checks.checkJdk : checks.checkMaven)(entry) }] : []),
                    { label: '删除 ' + title + ' 配置', disabled: !!reason, reason, destructive: true,
                      onClick: () => setDialog({ kind, mode: 'remove', entry }) },
                  ],
                };
              })} /> : <p className="empty">{jdk ? '尚未配置 JDK。请添加完整 JDK 或扫描本机。' : '尚未配置本机 Maven。可手动添加，或使用 Wrapper 和系统 PATH。'}</p>}
          </Card>
          {!jdk && <p className="note">版本检测使用系统 Java 环境，构建时使用服务指定的 JDK。</p>}
          {jdk && entries.some((entry, index) => entries.findIndex((item) => item.name === entry.name) !== index) &&
            <p className="warning">存在同名 JDK，请先为关联服务指定唯一名称的 JDK，再逐项编辑。</p>}
          {jdk && checks.error && <p className="warning" role="alert">{checks.error}</p>}
        </section>;
      })}
    </div>
    <footer className="deployment-footer"><p className="note">JAVA_HOME 和 PATH 仅作用于本次构建，不修改系统环境；版本检测不会执行项目构建。</p></footer>
    {dialog && <ToolDialog state={dialog} db={db} api={api} onClose={() => setDialog(undefined)}
      onNotify={onNotify} onChange={onChange} onMaven={(results) => checks.setMavens((old) => ({ ...old, ...results }))} />}
  </>;
}
