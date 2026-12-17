import { Button } from './design/ui/button';
import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { BookOpen, Code2, Download, GraduationCap, History, Info, Upload } from 'lucide-react';
import { AppUpdateSettings } from './AppUpdateSettings';
import { ChangelogDialog } from './ChangelogDialog';
import { DataSettings } from './DataSettings';
import { DirectorySettings } from './DirectorySettings';
import { PreferenceChoice } from './PreferenceChoice';
import { HistoryRetention } from './HistoryRetention';
import { SettingsGroup } from './SettingsGroup';
import { staleLockMinutesRange } from './defaults';
import type { Database } from './model';
import type { DesktopAPI } from './platform';
import type { DataUsage } from './features';
import { pruneHistory } from './records';
import { Demo, Field, InputWithEnd, Switch } from './ui';
import { WorkspaceTabs } from './WorkspaceLayout';
import { startupPages, zoomOptions, type DesktopPreferences } from './desktop-preferences';

type Density = 'compact' | 'comfortable';
export const settingsLabels = {
  general: '通用',
  deploy: '部署与构建',
  data: '数据与备份',
  about: '关于',
} as const;
export type SettingsSection = keyof typeof settingsLabels;

// 保留入口实现，当前版本只提供应用内更新日志。
const showVersionAndSource = false;

export function SettingsWorkspace({
  desktop,
  db,
  setDb,
  section,
  onSection,
  density,
  onDensity,
  migrationBlock,
  busy,
  version,
  updateAvailable,
  preferences,
  onPreferences,
  showDemo,
  onImport,
  onExport,
  onTutorial,
}: {
  desktop?: DesktopAPI;
  db: Database;
  setDb: Dispatch<SetStateAction<Database>>;
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  density: Density;
  onDensity: (density: Density) => void;
  migrationBlock?: string;
  busy: boolean;
  version: string;
  updateAvailable?: boolean;
  preferences: DesktopPreferences;
  onPreferences: (preferences: DesktopPreferences) => void;
  showDemo?: boolean;
  onImport: () => void;
  onExport: () => void;
  onTutorial: () => void;
}) {
  const rememberWindowRef = useRef<HTMLInputElement>(null);
  const [canResetWindowSize, setCanResetWindowSize] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preferenceError, setPreferenceError] = useState('');
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [lockMinutesDraft, setLockMinutesDraft] = useState<string>();
  const [visited, setVisited] = useState(() => new Set<SettingsSection>([section]));
  const [dataUsage, setDataUsage] = useState<DataUsage | null>(null);
  const [retentionRevision, setRetentionRevision] = useState(0);
  useEffect(() => {
    if (!desktop) return;
    let current = true;
    let received = false;
    const unsubscribe = desktop.onEvent((event) => {
      if (event.kind !== 'window-size') return;
      received = true;
      setCanResetWindowSize(event.canReset);
    });
    void desktop.canResetWindowSize().then((canReset) => {
      if (current && !received) setCanResetWindowSize(canReset);
    }).catch(() => {});
    return () => {
      current = false;
      unsubscribe();
    };
  }, [desktop]);
  const lockMinutesValue = lockMinutesDraft ?? String(db.settings.staleLockMinutes ?? 120);
  const lockMinutes = Number(lockMinutesValue);
  const { min, max } = staleLockMinutesRange;
  const validLockMinutes = /^[0-9]+$/.test(lockMinutesValue) && lockMinutes >= min && lockMinutes <= max;
  const lockMinutesHint = validLockMinutes
    ? '范围 ' + min + '–' + max + ' 分钟。按回车或离开输入框保存。'
    : '请输入 ' + min + '–' + max + ' 之间的整数。按 Esc 恢复原值。';
  const commitLockMinutes = () => {
    // 清空或继续输入时的中间值不能进入自动保存的配置。
    if (lockMinutesDraft === undefined || !validLockMinutes) return;
    setLockMinutesDraft(undefined);
    setDb((old) =>
      lockMinutes === (old.settings.staleLockMinutes ?? 120)
        ? old
        : { ...old, settings: { ...old.settings, staleLockMinutes: lockMinutes } },
    );
  };
  async function changePreferences(changes: Partial<DesktopPreferences>) {
    if (!desktop || saving) return;
    setSaving(true);
    setPreferenceError('');
    try {
      onPreferences(await desktop.saveDesktopPreferences(changes));
    } catch (error) {
      setPreferenceError(String(error instanceof Error ? error.message : error)
        .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    } finally {
      setSaving(false);
    }
  }
  async function resetWindowSize() {
    if (!desktop) return;
    setPreferenceError('');
    rememberWindowRef.current?.focus();
    try {
      await desktop.resetWindowSize();
    } catch (error) {
      setPreferenceError(String(error instanceof Error ? error.message : error)
        .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    }
  }
  const historyFields = (
    <HistoryRetention api={desktop} db={db} disabled={busy}
      onApplied={() => setRetentionRevision((revision) => revision + 1)} onApplyLocal={(policy) => {
      const cutoff = policy.historyDays ? Date.now() - policy.historyDays * 86400000 : -Infinity;
      setDb((old) => pruneHistory({
        ...old,
        settings: { ...old.settings, ...policy },
        history: old.history.filter((item) => Date.parse(item.time) >= cutoff),
      }));
    }} />
  );
  const configurationBackup = (
    <SettingsGroup title="配置备份">
      <div className="settings-row settings-action-row configuration-backup-row">
        <p className="muted">导出服务、服务器和目标配置，认证口令和本机偏好单独保存。</p>
        <div className="row wrap">
          <Button variant="neutral" size="compact" onClick={onExport}><Download size={16} />导出配置</Button>
          <Button variant="neutral" size="compact" onClick={onImport} disabled={busy}><Upload size={16} />导入配置</Button>
        </div>
      </div>
    </SettingsGroup>
  );
  const sections = [
    {
      id: 'general',
      label: settingsLabels.general,
      content: (
        <div className="settings-sections">
          <SettingsGroup title="外观" panelClassName="appearance-preferences">
            <PreferenceChoice
              label="界面主题"
              value={db.settings.theme}
              onValueChange={(theme) => setDb((old) => ({ ...old, settings: { ...old.settings, theme } }))}
              items={[
                { value: 'system', label: '跟随系统' },
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
              ]}
            />
            <PreferenceChoice
              label="界面密度"
              value={density}
              onValueChange={onDensity}
              items={[
                { value: 'compact', label: '紧凑' },
                { value: 'comfortable', label: '舒适' },
              ]}
            />
            {desktop && (
              <PreferenceChoice
                label="界面缩放"
                value={preferences.zoom}
                disabled={saving}
                onValueChange={(zoom) => void changePreferences({ zoom })}
                items={zoomOptions.map((zoom) => ({ value: zoom, label: zoom + '%' }))}
              />
            )}
          </SettingsGroup>
          {desktop && (
            <SettingsGroup title="窗口与启动">
              <Field label="启动页">
                <select className="startup-page-select" value={preferences.startupPage ?? 'deploy'} disabled={saving}
                  onChange={(event) => {
                    const selection = startupPages.find((page) => page === event.target.value);
                    if (selection) void changePreferences({ startupPage: selection });
                  }}>
                  <option value="deploy">部署</option>
                  <option value="last">上次停留</option>
                  <option value="services">服务列表</option>
                  <option value="schedules">发布计划</option>
                  <option value="release-manifest">发布清单</option>
                </select>
              </Field>
              <Switch label="记住窗口大小和位置" checked={preferences.rememberWindow} disabled={saving}
                controlRef={rememberWindowRef}
                labelAction={canResetWindowSize && (
                  <Button variant="link" size="compact" className="window-size-reset"
                    disabled={saving} onClick={() => void resetWindowSize()}>恢复默认大小</Button>
                )}
                onChange={(rememberWindow) => void changePreferences({ rememberWindow })} />
              <Switch label="开机启动" checked={preferences.launchAtLogin} disabled={saving}
                onChange={(launchAtLogin) => void changePreferences({ launchAtLogin })} />
              <Switch label="关闭时最小化到托盘" help="关闭窗口后，应用留在托盘，部署和发布计划继续运行。"
                checked={preferences.closeToTray} disabled={saving}
                onChange={(closeToTray) => void changePreferences({ closeToTray })} />
            </SettingsGroup>
          )}
          {desktop && (
            <SettingsGroup title="侧栏">
              <Switch label="按最近部署排序"
                help="最近部署的服务排在侧栏顶部。手动调整顺序后自动关闭。"
                checked={preferences.sortSidebarByDeployment} disabled={saving}
                onChange={(sortSidebarByDeployment) => void changePreferences({ sortSidebarByDeployment })} />
              <Switch label="显示服务部署状态"
                help="在侧栏服务名右侧显示圆点，绿色表示已部署，灰色表示未部署。"
                checked={preferences.showSidebarDeploymentStatus} disabled={saving}
                onChange={(showSidebarDeploymentStatus) => void changePreferences({ showSidebarDeploymentStatus })} />
              <div className="settings-subgroup" role="group" aria-label="显示菜单">
                <h3>显示菜单</h3>
                <Switch label="发布计划" checked={preferences.showReleaseSchedules} disabled={saving}
                  onChange={(showReleaseSchedules) => void changePreferences({ showReleaseSchedules })} />
                <Switch label="发布清单" checked={preferences.showReleaseManifest} disabled={saving}
                  onChange={(showReleaseManifest) => void changePreferences({ showReleaseManifest })} />
                <Switch label="容器管理" checked={preferences.showImageTools} disabled={saving}
                  onChange={(showImageTools) => void changePreferences({ showImageTools })} />
              </div>
            </SettingsGroup>
          )}
          {desktop && (
            <SettingsGroup title="日志与通知">
              <Switch label="任务日志默认跟随最新" checked={preferences.followLogs} disabled={saving}
                onChange={(followLogs) => void changePreferences({ followLogs })} />
              <Switch label="日志自动折行" help="按窗口宽度折行，适用于部署、镜像和线上日志。"
                checked={preferences.wrapLogs} disabled={saving}
                onChange={(wrapLogs) => void changePreferences({ wrapLogs })} />
              <Switch
                label="Windows 系统通知"
                checked={db.settings.notifications !== false}
                onChange={(notifications) =>
                  setDb((old) => ({
                    ...old,
                    settings: { ...old.settings, notifications },
                  }))
                }
                help="窗口在后台时，任务完成或失败会提醒，点击通知可回到任务。"
              />
              <Switch
                label="通知提示音"
                checked={db.settings.notificationSound !== false}
                onChange={(notificationSound) =>
                  setDb((old) => ({
                    ...old,
                    settings: { ...old.settings, notificationSound },
                  }))
                }
              />
            </SettingsGroup>
          )}
          {preferenceError && <p className="notice warning" role="alert">{preferenceError}</p>}
          {showDemo && (
            <Demo>
              <Switch
                label="演示模式"
                description="显示虚线边框中的演示产物和故障注入控件"
                checked={db.settings.demoMode}
                onChange={(demoMode) =>
                  setDb((old) => ({ ...old, settings: { ...old.settings, demoMode } }))
                }
              />
            </Demo>
          )}
        </div>
      ),
    },
    {
      id: 'deploy',
      label: settingsLabels.deploy,
      description: '这里设置全局默认值，部署页仍可单次覆盖。',
      content: (
        <div className="settings-sections">
          <SettingsGroup title="部署默认行为">
              <PreferenceChoice
                label="某个目标失败后"
                value={db.settings.failurePolicy}
                onValueChange={(failurePolicy) =>
                  setDb((old) => ({ ...old, settings: { ...old.settings, failurePolicy } }))
                }
                items={[
                  { value: 'stop', label: '停止后续目标' },
                  { value: 'continue', label: '继续其他目标' },
                ]}
              />
              <Field label="陈旧锁阈值" error={validLockMinutes ? undefined : lockMinutesHint}>
                <InputWithEnd aria-label="陈旧锁阈值（分钟）" end={<span className="target-time-unit" aria-hidden="true">分钟</span>}
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  value={lockMinutesValue}
                  aria-invalid={!validLockMinutes || undefined}
                  aria-description={lockMinutesHint}
                  onChange={(event) => setLockMinutesDraft(event.target.value)}
                  onBlur={commitLockMinutes}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitLockMinutes();
                    } else if (event.key === 'Escape' && lockMinutesDraft !== undefined) {
                      event.preventDefault();
                      setLockMinutesDraft(undefined);
                    }
                  }}
                />
              </Field>
          </SettingsGroup>
          <SettingsGroup title="构建兼容性">
            <Switch
              label="兼容 Maven 异常非零退出码"
              help="仅当日志包含 BUILD SUCCESS，且产物有效、修改时间晚于本次构建开始时间时，允许非零退出码。"
              checked={db.settings.allowMavenNonzero}
              onChange={(v) =>
                setDb((old) => ({
                  ...old,
                  settings: { ...old.settings, allowMavenNonzero: v },
                }))
              }
            />
          </SettingsGroup>
        </div>
      ),
    },
    {
      id: 'data',
      label: settingsLabels.data,
      description: '查看占用、管理数据位置及保留规则。清理与迁移均需明确确认。',
      content: desktop ? (section === 'data' || visited.has('data')) && (
        <div className="settings-sections">
          <DataSettings
            section="usage"
            retentionRevision={retentionRevision}
            api={desktop}
            policy={db.settings.artifactPolicy}
            onUsage={setDataUsage}
            onPolicy={(policy) =>
              setDb((old) => ({
                ...old,
                settings: { ...old.settings, artifactPolicy: policy },
              }))
            }
          />
          <DirectorySettings
            api={desktop}
            beforeMigrate={() => desktop.save(db)}
            blocked={migrationBlock}
            usage={dataUsage}
            currentCounts={{ services: db.services.length, targets: db.targets.length,
              servers: db.servers.length, history: db.history.length }}
          />
          <DataSettings
            section="retention"
            retentionRevision={retentionRevision}
            disabled={busy}
            historyFields={historyFields}
            api={desktop}
            policy={db.settings.artifactPolicy}
            onPolicy={(policy) => {
              setDb((old) => ({
                ...old,
                settings: { ...old.settings, artifactPolicy: policy },
              }));
              setRetentionRevision((revision) => revision + 1);
            }}
          />
          {configurationBackup}
        </div>
      ) : (
        <div className="settings-sections">
          <SettingsGroup title="保留规则" panelClassName="settings-retention-panel">{historyFields}</SettingsGroup>
          {configurationBackup}
        </div>
      ),
    },
    {
      id: 'about',
      label: settingsLabels.about,
      notification: updateAvailable ? '有可用的软件更新' : undefined,
      content: (section === 'about' || visited.has('about')) && (
        <div className="settings-sections">
          <AppUpdateSettings api={desktop} version={version} active={busy} actions={<>
            {desktop && <>
              <Button variant="neutral" size="compact" aria-haspopup="dialog" onClick={onTutorial}>
                <GraduationCap size={16} aria-hidden="true" />教学向导
              </Button>
              <Button variant="neutral" size="compact" onClick={() => void desktop.help()}>
                <BookOpen size={16} aria-hidden="true" />使用说明
              </Button>
              <Button variant="neutral" size="compact" onClick={() => void desktop.about()}>
                <Info size={16} aria-hidden="true" />关于应用
              </Button>
              {showVersionAndSource && (
                <a className="button" aria-label="查看版本与源码" href="https://github.com/liwl1995/DeployCenter/releases"
                  target="_blank" rel="noopener noreferrer"><Code2 size={16} aria-hidden="true" />版本与源码</a>
              )}
            </>}
            <Button size="compact" aria-haspopup="dialog" onClick={() => setChangelogOpen(true)}>
              <History size={16} aria-hidden="true" />更新日志
            </Button>
          </>} />
          {changelogOpen && section === 'about' && (
            <ChangelogDialog onClose={() => setChangelogOpen(false)} />
          )}
        </div>
      ),
    },
  ] satisfies { id: SettingsSection; label: string; description?: string; notification?: string; content: ReactNode }[];
  return (
    <WorkspaceTabs
      label="设置分类"
      value={section}
      onChange={(id) => {
        const next = sections.find((entry) => entry.id === id);
        if (next) {
          setVisited((old) => old.has(next.id) ? old : new Set([...old, next.id]));
          onSection(next.id);
        }
      }}
      navigationTarget="settings-directory"
      sections={sections}
    />
  );
}
