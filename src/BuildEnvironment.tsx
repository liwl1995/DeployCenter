import { Button } from './design/ui/button';
import { Fragment, useEffect, useState } from 'react';
import type { Database } from './model';
import { fmtTime } from './model';
import type { DesktopAPI } from './platform';
import { MavenInstallations } from './MavenInstallations';
import { Card } from './ui';
import { MoreMenu } from './EntityActions';
import { ChevronDown } from 'lucide-react';
import { CompactStatus, compactVersion, shortReason } from './compact-list';
import { WorkspaceTabs } from './WorkspaceLayout';
export function useBuildEnvironmentChecks(api: DesktopAPI | undefined, db: Database, enabled: boolean) {
  const [jdks, setJdks] = useState<Record<string, { ok: boolean; text: string; time: string }>>({}),
    [refresh, setRefresh] = useState(0),
    [running, setRunning] = useState(false),
    [error, setError] = useState('');
  const [checking, setChecking] = useState('');
  const key = JSON.stringify(db.jdks);
  useEffect(() => {
    if (!api || !enabled) return;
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
          setChecking('jdk:' + jdk.name);
          let result;
          try {
            result = {
              ok: true,
              text: await api.checkTool('jdk', jdk.path),
              time: new Date().toISOString(),
            };
          } catch (e) {
            result = { ok: false, text: String(e), time: new Date().toISOString() };
          }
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
  return { jdks, checking, error, running, refresh: () => setRefresh((r) => r + 1) };
}

export function BuildEnvironment({
  api,
  db,
  checks,
  onChangeMaven,
  onCopy,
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
  onAdd: () => void;
  onScan?: () => void;
  onDelete: (name: string) => void;
  deletionReason: (name: string) => string;
}) {
  const { jdks, checking, error, running, refresh } = checks;
  const [expanded, setExpanded] = useState(new Set<string>());
  const toggle = (key: string) =>
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const refreshAction = {
    label: '重新检测',
    disabled: running,
    reason: running ? '正在检测，请稍候' : undefined,
    onClick: refresh,
  };
  return (
    <>
      <WorkspaceTabs
        label="构建环境分类"
        sections={[
          {
            id: 'jdk',
            label: 'JDK 管理',
            content: (
              <Card
                className="compact-records tools-records"
                title="本机 JDK"
                action={
                  <div className="row">
                    {onScan && <MoreMenu
                      label="更多构建环境操作"
                      actions={[{ label: '扫描本机 JDK', onClick: onScan }, refreshAction]}
                    />}
                    <Button variant="default" size="compact" onClick={onAdd}>
                      添加 JDK
                    </Button>
                  </div>
                }
              >
                <table className="compact-table jdk-table" aria-label="本机 JDK 列表">
                  <colgroup>
                    <col className="tool-state-col" />
                    <col className="tool-name-col" />
                    <col className="tool-version-col" />
                    <col />
                    <col className="tool-refs-col" />
                    <col className="tool-menu-col" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">状态</th>
                      <th scope="col">名称</th>
                      <th scope="col">实际版本</th>
                      <th scope="col">安装路径</th>
                      <th scope="col">关联服务</th>
                      <th scope="col">
                        <span className="compact-visually-hidden">操作</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {db.jdks.map((jdk) => {
                      const check = jdks[jdk.name],
                        refs = db.services.filter((s) => s.jdk === jdk.name).map((s) => s.name),
                        reason = deletionReason(jdk.name),
                        key = 'jdk:' + jdk.name,
                        isExpanded = expanded.has(key);
                      const label = check
                        ? check.ok
                          ? '可用'
                          : '不可用'
                        : checking === key
                          ? '检测中'
                          : '等待检测';
                      return (
                        <Fragment key={jdk.name}>
                          <tr
                            className="compact-data-row"
                            tabIndex={0}
                            aria-label={'JDK ' + jdk.name}
                            aria-expanded={isExpanded}
                            onClick={(e) => {
                              if (!(e.target as HTMLElement).closest('button,[role="menu"]'))
                                toggle(key);
                            }}
                            onKeyDown={(e) => {
                              if (e.target === e.currentTarget && ['Enter', ' '].includes(e.key)) {
                                e.preventDefault();
                                toggle(key);
                              }
                            }}
                          >
                            <td>
                              <CompactStatus
                                label={label}
                                tone={
                                  check
                                    ? check.ok
                                      ? 'good'
                                      : 'warn'
                                    : checking === key
                                      ? 'progress'
                                      : 'neutral'
                                }
                              />
                            </td>
                            <td>
                              <span className="compact-item-name">
                                <ChevronDown className={isExpanded ? 'expanded' : ''} size={14} />
                                <strong className="compact-ellipsis" title={jdk.name}>
                                  {jdk.name}
                                </strong>
                              </span>
                            </td>
                            <td>
                              <span
                                className={
                                  'compact-ellipsis compact-mono' +
                                  (check && !check.ok ? ' warning' : '')
                                }
                                title={check?.ok ? check.text : shortReason(check?.text)}
                              >
                                {check
                                  ? check.ok
                                    ? compactVersion(check.text, 'jdk')
                                    : shortReason(check.text)
                                  : '—'}
                              </span>
                            </td>
                            <td>
                              <span className="compact-ellipsis compact-path" title={jdk.path}>
                                {jdk.path}
                              </span>
                            </td>
                            <td title={refs.join('、') || '暂无服务使用'}>{refs.length} 个服务</td>
                            <td>
                              <MoreMenu
                                label={'更多 JDK ' + jdk.name + '操作'}
                                actions={[
                                  {
                                    label: isExpanded ? '收起检测详情' : '查看检测详情',
                                    onClick: () => toggle(key),
                                  },
                                  {
                                    label: '删除 JDK 配置',
                                    disabled: !!reason,
                                    reason,
                                    destructive: true,
                                    onClick: () => onDelete(jdk.name),
                                  },
                                ]}
                              />
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="compact-detail-row">
                              <td colSpan={6}>
                                <dl className="compact-facts">
                                  <div>
                                    <dt>安装路径</dt>
                                    <dd className="compact-path">{jdk.path}</dd>
                                  </div>
                                  <div>
                                    <dt>使用服务</dt>
                                    <dd>{refs.join('、') || '暂无服务使用'}</dd>
                                  </div>
                                  <div>
                                    <dt>检测时间</dt>
                                    <dd>{check ? fmtTime(check.time) : '尚未完成检测'}</dd>
                                  </div>
                                </dl>
                                <pre
                                  className={
                                    check && !check.ok ? 'tool-version warning' : 'tool-version'
                                  }
                                >
                                  {check?.text || '尚未收到版本输出。'}
                                </pre>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
                {!db.jdks.length && (
                  <p className="empty">尚未配置 JDK。添加完整 JDK 后，服务才能重新构建。</p>
                )}
              </Card>
            ),
          },
          {
            id: 'maven',
            label: 'Maven 管理',
            content: <MavenInstallations api={api} db={db} onChange={onChangeMaven} onCopy={onCopy} />,
          },
        ]}
      />
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <p className="note">
        JAVA_HOME 和 PATH 仅作用于本次构建，不修改系统环境；版本检测不会执行项目构建。
      </p>
    </>
  );
}
