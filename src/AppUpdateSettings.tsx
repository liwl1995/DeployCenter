import { Button } from './design/ui/button';
import { useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Download, RefreshCw, Loader2, CheckCircle2 } from 'lucide-react';
import { SettingsGroup } from './SettingsGroup';
import type { DesktopAPI } from './platform';
import type { AppUpdate } from './app-update';
import { ToastContext } from './Toast';

const size = (bytes: number) => (bytes / 1024 ** 2).toFixed(1) + ' MB';
export function AppUpdateSettings({
  api,
  version,
  active,
  actions,
}: {
  api?: DesktopAPI;
  version: string;
  active: boolean;
  actions?: ReactNode;
}) {
  const notify = useContext(ToastContext);
  const [state, setState] = useState<AppUpdate>({
    currentVersion: version,
    stage: 'idle',
    received: 0,
    speed: 0,
  });
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    let disposed = false,
      revision = 0;
    const off = api.onEvent((event) => {
      if (event.kind === 'update') {
        revision++;
        setState(event.update);
      }
    });
    void api
      .updateState()
      .then((value) => {
        if (!disposed && revision === 0) setState(value);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      off();
    };
  }, [api]);
  const action = useCallback(async (run: () => Promise<AppUpdate | void>) => {
    setError('');
    try {
      const result = await run();
      if (result) setState(result);
    } catch (e) {
      setError(
        (e instanceof Error ? e.message : String(e)).replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          '',
        ),
      );
    }
  }, []);
  const working = ['checking', 'downloading', 'verifying', 'installing'].includes(state.stage);
  const downloading = state.stage === 'downloading';
  const totalBytes = state.release?.size ?? 0;
  const progress = totalBytes > 0 ? Math.min(100, Math.max(0, (state.received / totalBytes) * 100)) : 0;
  const hasUpdate = state.release && !['current', 'idle', 'checking'].includes(state.stage);
  const label = {
    idle: '可检查已发布的正式版本。',
    checking: '正在检查新版本…',
    cached: '已找到上次下载的安装包，检查版本后可复用匹配的文件。',
    current: '当前已是最新版本。',
    available: '发现新版本，可以下载安装包。',
    downloading: '正在下载安装包…',
    verifying: '正在校验安装包…',
    ready: '安装包已通过 SHA-256 校验，更新完成后会自动重新打开应用。',
    installing: '正在准备静默安装并重启…',
    error: '检查或下载未完成，可以重试。',
  }[state.stage];
  return (
    <SettingsGroup title="版本与安装" panelClassName="settings-panel-content app-update-settings">
        <div className="update-heading">
          <div className="update-app-identity">
            <span className="sidebar-brand-mark update-app-mark" aria-hidden="true" />
            <div>
              <strong>YOTOO 部署中心</strong>
              <p className="muted update-app-version">版本 v{state.currentVersion}</p>
            </div>
          </div>
          <div className="row wrap">
            {state.stage === 'ready' ? (
              <Button
                variant="default" size="compact"
                disabled={!api || active}
                onClick={() => void action(() => api!.installUpdate())}
              >
                更新并重启
              </Button>
            ) : hasUpdate && state.stage !== 'installing' ? (
              <Button
                variant="default" size="compact"
                disabled={working || !api}
                onClick={() => void action(() => api!.downloadUpdate())}
              >
                <Download size={16} />
                {state.stage === 'error' ? '重新下载' : '下载更新'}
              </Button>
            ) : (
              <Button
                variant="default" size="compact"
                disabled={working || !api}
                onClick={() => void action(() => api!.checkUpdate())}
              >
                {working ? <Loader2 className="spin" size={16} /> : <RefreshCw size={16} />}
                检查更新
              </Button>
            )}
            {downloading && (
              <Button variant="neutral" size="compact" onClick={() => void action(() => api!.cancelUpdate())}>
                取消下载
              </Button>
            )}
            {!working && hasUpdate && (
              <Button variant="neutral" size="compact" onClick={() => void action(() => api!.checkUpdate())}>
                重新检查
              </Button>
            )}
          </div>
        </div>
        <p className="update-status" role="status">
          {state.stage === 'ready' || state.stage === 'current' ? (
            <CheckCircle2 size={16} aria-hidden="true" />
          ) : working ? (
            <Loader2 className="spin" size={16} aria-hidden="true" />
          ) : null}
          <span>{label}</span>
        </p>
        {state.checkedAt && (
          <p className="note">
            最近检查：{new Date(state.checkedAt).toLocaleString('zh-CN', { hour12: false })}
          </p>
        )}
        {state.release && hasUpdate && (
          <div className="update-release row wrap">
            <strong>新版本 v{state.release.version}</strong>
            <span className="muted">
              {state.release.publishedAt && `${new Date(state.release.publishedAt).toLocaleDateString('zh-CN')} · `}
              {size(state.release.size)}
            </span>
          </div>
        )}
        {(downloading || state.stage === 'verifying') && (
          <div className="update-download">
            <div className="update-progress" data-downloading={downloading} role="progressbar"
              aria-label="安装包下载进度" aria-valuenow={progress}>
              <span className="update-progress-fill" aria-hidden="true" style={{ width: `${progress}%` }} />
            </div>
            <span>
              {size(state.received)} / {size(totalBytes)} · {progress.toFixed(0)}%
              {downloading ? ' · ' + size(state.speed) + '/秒' : ' · 校验中'}
            </span>
          </div>
        )}
        {state.cacheDirectory && (
          <div className="update-cache-location">
            <div>
              <span className="muted">{state.installerPath ? '已下载安装包' : '下载目录'}</span>
              <code>{state.installerPath || state.cacheDirectory}</code>
            </div>
            <Button
              variant="neutral" size="compact"
              disabled={!api}
              onClick={() => void api!.openUpdateCache().catch((reason) =>
                notify('error', '无法打开下载位置', String(reason)))}
            >
              打开下载位置
            </Button>
          </div>
        )}
        {(error || state.message) && (
          <p className="notice update-error" role="alert">
            {error || state.message}
          </p>
        )}
        {active && (
          <p className="note">当前任务尚未结束，可以检查和下载更新；任务结束后才能安装。</p>
        )}
        {!api && <p className="note">请在 Windows 安装版中检查和安装更新。</p>}
        {actions && <div className="row wrap about-actions">{actions}</div>}
    </SettingsGroup>
  );
}
