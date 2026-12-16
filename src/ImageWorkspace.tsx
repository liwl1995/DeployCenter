import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Hammer, Loader2 } from 'lucide-react';
import { AppPageHeader } from './design/shell/AppPageHeader';
import { Button } from './design/ui/button';
import { PageTabs } from './design/ui/page-tabs';
import { SegmentedControl } from './design/ui/segmented-control';
import { BuildArtifactChoice } from './BuildArtifactChoice';
import { EntitySelect } from './EntitySelect';
import { CompactStatus, historyDay, type CompactTone } from './compact-list';
import { imageIdValue } from './docker-management';
import {
  type ImageBuild,
  type ImageCheck,
  type ImageEngine,
  type ImageJob,
  type ImagePackage,
  type ImageSource,
  canCancelImageUpload as uploading,
  imageSize,
} from './images';
import { ImageBuildStatus, ImageBuildTask } from './ImageBuildTask';
import { OpenImageDirectoryButton } from './OpenImageDirectoryButton';
import { VirtualLogs } from './LogViewer';
import { fmtTime, seconds, type Artifact, type Database, type Service } from './model';
import { type DesktopAPI } from './platform';
import { Badge, Field, Modal, PathInput } from './ui';
import { UploadProgress } from './UploadProgress';
import { imageErrorMessage as message, useImageLogs, useImageTime, type ImageJobHistory } from './use-image-jobs';

type ImageTab = 'build' | 'packages' | 'import';
type PackageFilter = 'running' | 'finished' | 'all';
const packageFilters = [
  { value: 'running', label: '执行中' },
  { value: 'finished', label: '已结束' },
  { value: 'all', label: '全部' },
] as const;
const tabs = [
  { value: 'build', label: '构建镜像包' },
  { value: 'packages', label: '镜像包' },
  { value: 'import', label: '导入到服务器' },
] as const;
const jobStatus = {
  running: '执行中',
  success: '已完成',
  failed: '失败',
  interrupted: '中断',
  cancelled: '已取消',
};
const jobTone: Record<ImageJob['status'], CompactTone> = {
  running: 'progress',
  success: 'good',
  failed: 'bad',
  interrupted: 'warn',
  cancelled: 'neutral',
};
const stageStatus = {
  running: '进行中',
  success: '已完成',
  failed: '失败',
  pending: '等待',
  skipped: '已跳过',
};
export function ImageWorkspace({
  api,
  db,
  serviceId,
  saved,
  followLogs,
  dataDir,
  history,
  importServer,
  importSignal,
  historyTaskId,
  historyAction,
  onBackToResources,
  onLeaveHistoryTask,
  onBackToImages,
  buildDraftVersion,
  onBuildDraftChange,
}: {
  api: DesktopAPI;
  db: Database;
  serviceId: string;
  saved: string[];
  followLogs: boolean;
  dataDir: string;
  history: ImageJobHistory;
  importServer?: string;
  importSignal?: number;
  historyTaskId?: string;
  historyAction: ReactNode;
  onBackToResources: () => void;
  onLeaveHistoryTask: (returnToHistory: boolean) => void;
  onBackToImages?: () => void;
  buildDraftVersion: number;
  onBuildDraftChange: (dirty: boolean) => void;
}) {
  const [page, setPage] = useState<ImageTab>(importServer ? 'import' : 'build');
  const [packageFilter, setPackageFilter] = useState<PackageFilter>('running');
  const [packageQuery, setPackageQuery] = useState('');
  const { jobs, error, reload, record } = history;
  const directory = history.directory || dataDir + '\\images';
  const [cancelError, setCancelError] = useState('');
  const [taskId, setTaskId] = useState('');
  const tabsId = useId();
  const packageScroll = useRef<HTMLDivElement>(null);
  const packageReturn = useRef<{ id: string; top: number }>(undefined);
  const toolsBreadcrumb = useRef<HTMLButtonElement>(null);
  const [importBuild, setImportBuild] = useState('');
  const [selected, setSelected] = useState(serviceId);
  const service = db.services.find((entry) => entry.id === selected) || db.services[0];
  const busy = jobs?.some((job) => job.status === 'running') ?? false;
  const activeImport = jobs?.find((job) => job.kind === 'import' && job.status === 'running');
  const task = jobs?.find((job) => job.id === (historyTaskId || taskId));
  const localTaskId = historyTaskId ? undefined : task?.id;
  useLayoutEffect(() => {
    if (localTaskId) toolsBreadcrumb.current?.focus({ preventScroll: true });
  }, [localTaskId]);
  useEffect(() => {
    if (importSignal === undefined) return;
    setImportBuild('');
    setTaskId('');
    setPage('import');
  }, [importSignal]);
  useLayoutEffect(() => {
    const saved = packageReturn.current;
    const list = packageScroll.current;
    if (taskId || page !== 'packages' || !saved || !list) return;
    list.scrollTop = saved.top;
    const row = list.querySelector<HTMLElement>(`[data-image-job="${CSS.escape(saved.id)}"]`);
    (row || list.querySelector<HTMLElement>('[aria-pressed="true"]'))?.focus({
      preventScroll: true,
    });
    packageReturn.current = undefined;
  }, [page, taskId]);
  const openTask = (id: string) => {
    packageReturn.current = { id, top: packageScroll.current?.scrollTop || 0 };
    setCancelError('');
    setTaskId(id);
  };
  const cancelUpload = (id: string) => {
    setCancelError('');
    void api.cancelImageUpload(id).catch((error) => setCancelError(message(error)));
  };
  const backFromTask = () => {
    setCancelError('');
    if (historyTaskId) onLeaveHistoryTask(true);
    else setTaskId('');
  };
  const toPackages = () => {
    setCancelError('');
    setTaskId('');
    setPage('packages');
    if (historyTaskId) onLeaveHistoryTask(false);
  };
  const actions = task ? (
    <ImageTaskActions key={task.id} job={task} onCancelUpload={cancelUpload} fromHistory={!!historyTaskId}
      onCancelBuild={() => void api.cancelImageBuild(task.id).catch((error) => setCancelError(message(error)))}
      onBack={backFromTask} />
  ) : activeImport ? (
    <Button variant="neutral" size="compact" onClick={() => {
      setPage('packages');
      setPackageFilter('all');
      setPackageQuery('');
      openTask(activeImport.id);
    }}>
      查看导入任务
    </Button>
  ) : undefined;
  const detail = !!task || !!historyTaskId;
  const title = task ? task.name + ' · ' + (task.kind === 'build' ? '镜像构建' : '镜像导入') : '镜像任务';
  return (
    <section className="image-workspace">
      <AppPageHeader
        className="desktop-page-header docker-header image-tool-header"
        title={<span className="image-tool-breadcrumb">
          <Button variant="quiet" size="compact" onClick={() => {
            setCancelError('');
            setTaskId('');
            onBackToResources();
          }}><ArrowLeft size={14} aria-hidden="true" />容器管理</Button>
          <span aria-hidden="true">/</span>
          {detail ? <>
            <Button ref={toolsBreadcrumb} variant="quiet" size="compact" onClick={toPackages}>镜像工具</Button>
            <span aria-hidden="true">/</span>
            <span className="image-tool-current" title={title}>{title}</span>
          </> : <span className="button button-quiet image-tool-label" aria-current="page">镜像工具</span>}
        </span>}
        truncateTitle
        actions={detail ? <>
          {actions || <Button variant="neutral" size="compact" onClick={backFromTask}>返回任务记录</Button>}
          {!historyTaskId && historyAction}
        </> : historyAction}
      />
      {cancelError && (
        <p className="image-list-error warning" role="alert">
          {cancelError}
        </p>
      )}
      {detail ? (
        task ? <ImageTask key={task.id} api={api} job={task} followLogs={followLogs} />
          : <p className="empty" role="status">{jobs ? '任务已不在记录中。' : '正在读取镜像任务…'}</p>
      ) : (
        <>
          <PageTabs<ImageTab>
            className="service-workspace-tabs image-tool-tabs"
            aria-label="镜像工具"
            value={page}
            onValueChange={setPage}
            items={[...tabs]}
            idPrefix={tabsId}
            controls={(value) => tabsId + '-panel-' + value}
            trailing={<>
              {page === 'import' && onBackToImages && <Button variant="quiet" size="compact" onClick={onBackToImages}>返回镜像</Button>}
              {actions}
            </>}
          />
          {error && (
            <div className="image-list-error warning row spread" role="alert">
              {error}
              <Button variant="neutral" size="compact" onClick={reload}>
                重新读取
              </Button>
            </div>
          )}
        </>
      )}
      <div
        className="image-panel"
        role="tabpanel"
        id={tabsId + '-panel-build'}
        aria-labelledby={tabsId + '-build'}
        hidden={detail || page !== 'build'}
      >
        {service ? (
          <BuildImageForm
            key={buildDraftVersion}
            api={api}
            directory={directory}
            service={service}
            services={db.services}
            selectService={setSelected}
            busy={busy}
            onDraftChange={onBuildDraftChange}
            onStart={(job) => {
              record(job, true);
              setPackageFilter('all');
              setPackageQuery('');
              setPage('packages');
              openTask(job.id);
            }}
          />
        ) : (
          <p className="empty">请先在服务管理中添加服务，再构建镜像包。</p>
        )}
      </div>
      {!detail && (
        <>
          <div
            className="image-content"
            ref={packageScroll}
            role="tabpanel"
            id={tabsId + '-panel-packages'}
            aria-labelledby={tabsId + '-packages'}
            hidden={page !== 'packages'}
          >
            <ImagePackages
              jobs={jobs}
              error={error}
              filter={packageFilter}
              onFilter={setPackageFilter}
              query={packageQuery}
              onQuery={setPackageQuery}
              onBuild={() => setPage('build')}
              onTask={openTask}
              onCancelBuild={(id) => {
                setCancelError('');
                void api.cancelImageBuild(id).catch((error) => setCancelError(message(error)));
              }}
              onCancelUpload={cancelUpload}
              onImport={(id) => {
                setImportBuild(id);
                setPage('import');
              }}
            />
          </div>
          <div
            className="image-panel"
            role="tabpanel"
            id={tabsId + '-panel-import'}
            aria-labelledby={tabsId + '-import'}
            hidden={page !== 'import'}
          >
            {page === 'import' && (
              <ImportImageForm
                key={importSignal}
                api={api}
                db={db}
                saved={saved}
                jobs={jobs || []}
                initialBuild={importBuild}
                initialServer={importServer}
                busy={busy}
                record={(job) => record(job, true)}
                followLogs={followLogs}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}

function BuildImageForm({
  api,
  directory,
  service,
  services,
  selectService,
  busy,
  onStart,
  onDraftChange,
}: {
  api: DesktopAPI;
  directory: string;
  service: Service;
  services: Service[];
  selectService: (value: string) => void;
  busy: boolean;
  onStart: (job: ImageJob) => void;
  onDraftChange: (dirty: boolean) => void;
}) {
  const [engine, setEngine] = useState<ImageEngine['kind']>('wsl');
  const [distributions, setDistributions] = useState<string[]>();
  const [distributionsAttempt, setDistributionsAttempt] = useState(0);
  const [distro, setDistro] = useState('');
  const [wslError, setWslError] = useState('');
  const [engineResult, setEngineResult] = useState('');
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<ImageBuild['mode']>('existing');
  const [jarFile, setJarFile] = useState<string>();
  const [artifact, setArtifact] = useState<Artifact>();
  const [dockerfile, setDockerfile] = useState('');
  const [context, setContext] = useState('');
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [platform, setPlatform] = useState<ImageBuild['platform']>('linux/amd64');
  const draftChanged = Boolean(jarFile || dockerfile || context || name || tag);
  useLayoutEffect(() => onDraftChange(draftChanged), [draftChanged, onDraftChange]);
  useEffect(() => {
    if (mode !== 'existing' || !jarFile) return;
    let active = true;
    setArtifact(undefined);
    void api
      .serviceInfo(service.id, jarFile)
      .then(({ artifact }) => {
        if (active) setArtifact(artifact);
      })
      .catch(() => {
        if (active)
          setArtifact({
            name: jarFile.split(/[\\/]/).at(-1) || '',
            path: '',
            modified: '',
            size: 0,
            exists: false,
            source: 'unknown',
          });
      });
    return () => {
      active = false;
    };
  }, [api, service.id, jarFile, mode]);
  const pickJar = async () => {
    try {
      const file = await api.choose('jar');
      if (file) {
        setError('');
        if (file !== jarFile) setArtifact(undefined);
        setJarFile(file);
      }
    } catch (error) {
      setError(message(error));
    }
  };
  useEffect(() => {
    let alive = true;
    if (engine === 'wsl')
      void api
        .imageDistributions()
        .then((values) => {
          if (alive) {
            setDistributions(values);
            setDistro((old) =>
              values.includes(old)
                ? old
                : values.find((value) => !/^docker-desktop/i.test(value)) || values[0] || '',
            );
            setWslError(values.length ? '' : '未找到 WSL 发行版，可切换到 Windows Docker。');
          }
        })
        .catch((error) => {
          if (alive) {
            setDistributions([]);
            setWslError(message(error));
          }
        });
    return () => {
      alive = false;
    };
  }, [api, engine, distributionsAttempt]);
  const selection = { kind: engine, distro: engine === 'wsl' ? distro || undefined : undefined };
  const ready = engine === 'windows' || !!distro;
  const formReady = Boolean(dockerfile && context && name.trim() && tag.trim() &&
    (mode === 'build' || (jarFile && artifact?.exists)));
  const checkEngine = async () => {
    setChecking(true);
    setEngineResult('');
    setError('');
    try {
      setEngineResult(await api.probeImageEngine(selection));
    } catch (error) {
      setError(message(error));
    } finally {
      setChecking(false);
    }
  };
  const start = async () => {
    if (!ready || !formReady || checking || starting || busy) return;
    setStarting(true);
    setError('');
    try {
      onStart(
        await api.startImageBuild({
          serviceId: service.id,
          engine: selection,
          mode,
          jarPath: mode === 'existing' ? jarFile : undefined,
          dockerfile,
          context,
          reference: name.trim() + ':' + tag.trim(),
          platform,
        }),
      );
    } catch (error) {
      setError(message(error));
    } finally {
      setStarting(false);
    }
  };
  return (
    <form
      className="image-panel"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <div className="image-content image-config">
        <div className="form-grid">
          <div className="image-build-context wide">
            <Field label="服务">
              <EntitySelect kind="service" value={service.id} onValueChange={selectService}
                options={services.map((item) => ({ value: item.id, label: item.name, icon: item.icon }))} />
            </Field>
            <div className="field">
              <span className="field-label">构建环境</span>
              <SegmentedControl
                aria-label="构建环境"
                size="sm"
                value={engine}
                onValueChange={(value) => {
                  setEngine(value);
                  setEngineResult('');
                  setError('');
                }}
                items={[
                  { value: 'wsl', label: 'WSL', disabled: checking },
                  { value: 'windows', label: 'Windows Docker', disabled: checking },
                ]}
              />
            </div>
            <div className="image-build-distro" data-inactive={engine !== 'wsl'} inert={engine !== 'wsl'}>
              <Field label="WSL 发行版">
                <select
                  value={distro}
                  disabled={engine !== 'wsl' || checking || !distributions?.length}
                  onChange={(event) => {
                    setDistro(event.target.value);
                    setEngineResult('');
                  }}
                >
                  {!distributions?.length && (
                    <option value="">{distributions ? '暂无发行版' : '正在读取发行版…'}</option>
                  )}
                  {distributions?.map((value) => <option key={value}>{value}</option>)}
                </select>
              </Field>
            </div>
            <Button busy={checking} type="button" variant="neutral" size="compact" disabled={!ready || checking} onClick={() => void checkEngine()}>
              检测环境
            </Button>
          </div>
          {wslError && <div className="row wrap wide image-build-wsl-error" data-inactive={engine !== 'wsl'} inert={engine !== 'wsl'}>
            <span className="note">{wslError}</span>
            <Button type="button" variant="neutral" size="compact" onClick={() => {
              setDistributions(undefined);
              setDistro('');
              setWslError('');
              setDistributionsAttempt((attempt) => attempt + 1);
            }}>重新查找发行版</Button>
          </div>}
          {engineResult && (
            <p className="note wide" role="status">
              {engineResult}
            </p>
          )}
          <div className="field wide image-artifact">
            <BuildArtifactChoice
              name={
                mode === 'existing'
                  ? jarFile?.split(/[\\/]/).at(-1) || '尚未选择 JAR'
                  : '构建产物'
              }
              summary={
                mode === 'build'
                  ? '先按服务配置重新构建 JAR'
                  : !jarFile
                    ? '请选择要打包到镜像中的本地 JAR'
                    : !artifact
                      ? '正在检查本地 JAR…'
                      : artifact.exists
                        ? imageSize(artifact.size) + ' · ' + fmtTime(artifact.modified)
                        : '所选 JAR 不可用，请重新选择'
              }
              mode={mode === 'build' ? 'rebuild' : 'existing'}
              onMode={(value) => setMode(value === 'rebuild' ? 'build' : 'existing')}
              onPick={() => void pickJar()}
            />
            {mode === 'existing' && jarFile && (
              <>
                <small className="path">{jarFile}</small>
                <small>
                  如选择了服务配置之外的 JAR，文件须在构建目录内，Dockerfile 通过 <code>YOTOO_JAR_FILE</code> 参数引用。
                </small>
              </>
            )}
          </div>
          <Field label="Dockerfile">
            <PathInput
              browseOnly
              label="Dockerfile"
              kind="dockerfile"
              value={dockerfile}
              onChange={setDockerfile}
              onError={(error) => setError(message(error))}
            />
          </Field>
          <Field label="构建目录">
            <PathInput
              browseOnly
              label="构建目录"
              kind="directory"
              value={context}
              onChange={setContext}
              onError={(error) => setError(message(error))}
            />
          </Field>
          <Field label="镜像名">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              placeholder="例如 example-app"
            />
          </Field>
          <Field label="版本标签">
            <input value={tag} onChange={(event) => setTag(event.target.value)} placeholder="例如 1.0.0" required />
          </Field>
          <Field label="目标平台">
            <select
              value={platform}
              onChange={(event) => setPlatform(event.target.value as ImageBuild['platform'])}
            >
              <option>linux/amd64</option>
              <option>linux/arm64</option>
            </select>
          </Field>
        </div>
        <p className="note">
          保存到 <code className="path">{directory}</code>
        </p>
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="deployment-footer image-footer" role="group" aria-label="镜像构建操作">
        <Button busy={starting} type="submit" disabled={!ready || !formReady || checking || busy || starting}>
          <Hammer size={16} />
          构建并导出
        </Button>
      </footer>
    </form>
  );
}

function ImagePackages({
  jobs,
  error,
  filter,
  onFilter,
  query,
  onQuery,
  onTask,
  onImport,
  onBuild,
  onCancelBuild,
  onCancelUpload,
}: {
  jobs?: ImageJob[];
  error: string;
  filter: PackageFilter;
  onFilter: (filter: PackageFilter) => void;
  query: string;
  onQuery: (query: string) => void;
  onTask: (id: string) => void;
  onImport: (id: string) => void;
  onBuild: () => void;
  onCancelBuild: (id: string) => void;
  onCancelUpload: (id: string) => void;
}) {
  const term = query.trim().toLocaleLowerCase();
  const visible = (jobs || []).filter((job) =>
    (filter === 'all' || (filter === 'running' ? job.status === 'running' : job.status !== 'running')) &&
    (!term || [job.name, job.archive?.name, job.archive?.reference, job.server]
      .some((value) => value?.toLocaleLowerCase().includes(term))),
  );
  const now = useImageTime(visible.some((job) => job.status === 'running'));
  return (
    <section className="image-package-section">
      <div className="row spread wrap">
        <div className="row wrap">
          <SegmentedControl<PackageFilter>
            aria-label="镜像任务状态筛选"
            size="sm"
            items={[...packageFilters]}
            value={filter}
            onValueChange={onFilter}
          />
          <input className="image-task-search" type="search" aria-label="搜索镜像任务" placeholder="搜索任务、镜像或服务器"
            value={query} onChange={(event) => onQuery(event.target.value)} />
        </div>
        <Button size="compact" onClick={onBuild}>
          构建镜像包
        </Button>
      </div>
      {!jobs && !error ? (
        <p className="note" role="status">
          正在读取镜像任务…
        </p>
      ) : !jobs ? null : !visible.length ? (
        <div className="empty service-empty">
          <strong>{jobs.length ? term ? '没有匹配的镜像任务' : '当前状态下暂无镜像任务' : '暂无镜像任务'}</strong>
          {jobs.length > 0 && (
            <Button variant="link" size="compact" onClick={() => { onQuery(''); onFilter('all'); }}>
              查看全部任务
            </Button>
          )}
        </div>
      ) : (
        <table className="compact-table history-table image-package-table" aria-label="镜像包列表">
          <colgroup>
            <col className="image-state-col" />
            <col />
            <col className="image-reference-col" />
            <col className="image-time-col" />
            <col className="image-elapsed-col" />
            <col className="image-action-col" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">状态</th>
              <th scope="col">任务 · 镜像包</th>
              <th scope="col">镜像标签／服务器</th>
              <th scope="col">开始</th>
              <th scope="col">耗时</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((job, index) => {
              const name = job.kind === 'build' ? job.archive?.name || job.name : job.name;
              const detail = job.kind === 'import' ? job.server : job.archive?.reference;
              const started = new Date(job.started).toISOString();
              const day = historyDay(started);
              const previous = visible[index - 1];
              const newDay =
                !previous || historyDay(new Date(previous.started).toISOString()).key !== day.key;
              const elapsed =
                job.finished || job.status === 'running'
                  ? seconds(((job.finished || now) - job.started) / 1000)
                  : '—';
              const status =
                job.status !== 'running'
                  ? jobStatus[job.status]
                  : job.cancelling
                    ? '正在取消'
                    : job.kind === 'build'
                      ? '正在构建'
                      : '正在导入';
              return (
                <Fragment key={job.id}>
                  {newDay && (
                    <tr className="history-day">
                      <td colSpan={6}>{day.label}</td>
                    </tr>
                  )}
                  <tr
                    className="compact-data-row"
                    data-image-job={job.id}
                    tabIndex={0}
                    aria-label={'查看镜像任务：' + name}
                    onClick={(event) => {
                      if (!(event.target as HTMLElement).closest('button')) onTask(job.id);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.target !== event.currentTarget ||
                        !['Enter', ' '].includes(event.key)
                      )
                        return;
                      event.preventDefault();
                      onTask(job.id);
                    }}
                  >
                    <td>
                      <CompactStatus tone={jobTone[job.status]} label={status} />
                    </td>
                    <td>
                      <div className="history-content">
                        <span className="history-operation">
                          {job.kind === 'build' ? '构建' : '导入'}
                        </span>
                        <strong className="compact-ellipsis" title={name}>
                          {name}
                        </strong>
                      </div>
                    </td>
                    <td>
                      <span className="compact-ellipsis" title={detail}>
                        {detail || '—'}
                      </span>
                    </td>
                    <td>
                      <time dateTime={started} title={fmtTime(started)}>
                        {fmtTime(started).slice(11, 16)}
                      </time>
                    </td>
                    <td className="image-elapsed">{elapsed}</td>
                    <td>
                      <ImageUploadCancel job={job} onCancel={onCancelUpload} />
                      {job.kind === 'build' && job.status === 'running' && (
                        <Button busy={!!job.cancelling}
                          variant="neutral"
                          size="compact"
                          disabled={job.cancelling}
                          onClick={() => onCancelBuild(job.id)}
                        >
                          取消构建
                        </Button>
                      )}
                      {job.kind === 'build' && job.status === 'success' && job.archive && !job.archiveRemoved && (
                        <Button variant="neutral" size="compact" onClick={() => onImport(job.id)}>
                          导入到服务器
                        </Button>
                      )}
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function ImageUploadCancel({
  job,
  onCancel,
  size = 'compact',
}: {
  job: ImageJob;
  onCancel: (id: string) => void;
  size?: 'compact' | 'regular';
}) {
  if (!uploading(job)) return null;
  return (
    <Button busy={!!job.cancelling} variant="neutral" size={size} onClick={() => onCancel(job.id)}>
      取消上传
    </Button>
  );
}

function ImageTaskActions({
  job,
  onBack,
  onCancelUpload,
  onCancelBuild,
  fromHistory,
}: {
  job: ImageJob;
  onBack: () => void;
  onCancelUpload: (id: string) => void;
  onCancelBuild: () => void;
  fromHistory: boolean;
}) {
  const now = useImageTime(job.status === 'running');
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => back.current?.focus({ preventScroll: true }), []);
  const backButton = fromHistory && <Button ref={back} variant="neutral" size="compact" onClick={onBack}>
    <ArrowLeft size={16} />返回任务记录
  </Button>;
  if (job.kind === 'build') return (
    <div className="image-build-actions row">
      <ImageBuildStatus job={job} now={now} />
      {fromHistory && job.status === 'running' && <Button variant="neutral" size="compact"
        disabled={job.cancelling} onClick={onCancelBuild}>取消构建</Button>}
      {backButton}
    </div>
  );
  return (
    <>
      <span role="status"><Badge
        kind={
          job.status === 'failed'
            ? 'danger'
            : job.status === 'success'
              ? 'good'
              : job.status === 'interrupted'
                ? 'warn'
                : ''
        }
      >
        {jobStatus[job.status]}
      </Badge></span>
      <span className="task-duration">{seconds(((job.finished || now) - job.started) / 1000)}</span>
      <ImageUploadCancel job={job} onCancel={onCancelUpload} />
      {backButton}
    </>
  );
}

function ImageTask({
  api,
  job,
  followLogs,
}: {
  api: DesktopAPI;
  job: ImageJob;
  followLogs: boolean;
}) {
  const [focus, setFocus] = useState<{ name: string; nonce: number }>();
  if (job.kind === 'build')
    return <ImageBuildTask api={api} job={job} followLogs={followLogs} />;
  return (
    <div className="task-page image-task">
      <ImageStages job={job} onStage={(name) => setFocus({ name, nonce: Date.now() })} />
      {job.message && (
        <p
          className={job.status === 'failed' ? 'warning image-failure' : 'warning'}
          role={job.status === 'failed' ? 'alert' : 'status'}
        >
          {job.message}
        </p>
      )}
      <ImageTaskLogs api={api} job={job} followLogs={followLogs} focus={focus} />
      {job.remoteFile && <p className="note path">远程临时包 {job.remoteFile}</p>}
      {job.remoteImageId && <p className="note path">镜像 ID {imageIdValue(job.remoteImageId)}</p>}
    </div>
  );
}

function ImageStages({ job, onStage }: { job: ImageJob; onStage?: (name: string) => void }) {
  const now = useImageTime(job.status === 'running');
  return (
    <div
      className="task-stages"
      role="group"
      aria-label="导入阶段"
    >
      {job.stages.map((stage) => {
        const contents = (
          <span>
            <strong>{stage.name}</strong>
            <small>
              {stageStatus[stage.status]}
              {stage.started
                ? ' · ' +
                  seconds(((stage.finished || job.finished || now) - stage.started) / 1000)
                : ''}
            </small>
          </span>
        );
        const className = 'task-stage task-tone-' + stage.status;
        return onStage ? (
          <button
            type="button"
            key={stage.name}
            className={className}
            onClick={() => onStage(stage.name)}
          >
            {contents}
          </button>
        ) : (
          <div key={stage.name} className={className}>
            {contents}
          </div>
        );
      })}
    </div>
  );
}

function ImageTaskLogs({
  api,
  job,
  followLogs,
  focus,
}: {
  api: DesktopAPI;
  job: ImageJob;
  followLogs: boolean;
  focus?: { name: string; nonce: number };
}) {
  const { entries, error } = useImageLogs(api, job.id);
  const upload = uploading(job) ? job.upload : undefined;
  return (
    <div className="task-log-card image-logs">
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <VirtualLogs
        entries={entries}
        compact
        initialFollow={followLogs}
        focusStep={focus}
        trailing={
          upload ? (
            <UploadProgress
              upload={{
                ...upload,
                total: upload.size,
                percent: Math.floor((upload.bytes * 100) / upload.size),
              }}
            />
          ) : undefined
        }
      />
    </div>
  );
}

function PackageSummary({ archive }: { archive: ImagePackage }) {
  return (
    <dl className="image-facts">
      <dt>镜像包</dt>
      <dd className="path">
        {archive.name} · {imageSize(archive.size)}
      </dd>
      <dt>镜像标签</dt>
      <dd className="path">{archive.reference}</dd>
      <dt>平台</dt>
      <dd>{archive.platform}</dd>
      <dt>SHA-256</dt>
      <dd className="path">{archive.hash}</dd>
    </dl>
  );
}

function ImportImageForm({
  api,
  db,
  saved,
  jobs,
  initialBuild,
  initialServer,
  busy,
  record,
  followLogs,
}: {
  api: DesktopAPI;
  db: Database;
  saved: string[];
  jobs: ImageJob[];
  initialBuild: string;
  initialServer?: string;
  busy: boolean;
  record: (job: ImageJob) => void;
  followLogs: boolean;
}) {
  const packages = jobs.filter(
    (job) => job.kind === 'build' && job.status === 'success' && job.archive && !job.archiveRemoved,
  );
  const [sourceChoice, setSourceChoice] = useState<'build' | 'file'>();
  const [buildChoice, setBuildChoice] = useState<string>();
  const sourceKind = sourceChoice ?? (initialBuild || packages.length ? 'build' : 'file');
  const buildId = buildChoice ?? (initialBuild || packages[0]?.id || '');
  const selectedPackage = packages.find((job) => job.id === buildId);
  const [file, setFile] = useState('');
  const [serverId, setServerId] = useState(initialServer || db.servers[0]?.id || '');
  const [credential, setCredential] = useState('');
  const [active, setActive] = useState('');
  const [opened, setOpened] = useState<'inspect' | 'check' | 'confirm' | 'task'>();
  const [archive, setArchive] = useState<ImagePackage>();
  const [check, setCheck] = useState<ImageCheck & { token: string }>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const credentialId = useId();
  const focusFrom = useRef<HTMLElement>(undefined);
  const server = db.servers.find((entry) => entry.id === serverId);
  const task = jobs.find((entry) => entry.id === active);
  const source: ImageSource | undefined =
    sourceKind === 'file' ? (file ? { file } : undefined) : selectedPackage ? { buildId } : undefined;
  const clearCheck = () => {
    setCheck(undefined);
    setArchive(undefined);
    setError('');
  };
  const close = () => {
    setOpened(undefined);
    clearCheck();
  };
  const open = async (next: 'inspect' | 'check' | 'confirm', button?: HTMLElement) => {
    if (!source || working) return;
    if (button) focusFrom.current = button;
    if ('buildId' in source) {
      setSourceChoice('build');
      setBuildChoice(source.buildId);
    }
    clearCheck();
    setOpened(next);
    setWorking(true);
    try {
      if (next === 'inspect') setArchive(await api.inspectImagePackage(source));
      else if (server) setCheck(await api.checkImageImport(source, server.id, credential));
    } catch (error) {
      setError(message(error));
    } finally {
      setWorking(false);
    }
  };
  const start = async () => {
    if (!check || busy || working) return;
    setWorking(true);
    setError('');
    try {
      const job = await api.startImageImport(check.token, credential);
      record(job);
      setActive(job.id);
      setCredential('');
      setCheck(undefined);
      setOpened('task');
    } catch (error) {
      setCheck(undefined);
      setError(message(error));
    } finally {
      setWorking(false);
    }
  };
  const cancelUpload = async (id: string) => {
    setError('');
    try {
      await api.cancelImageUpload(id);
    } catch (error) {
      setError(message(error));
    }
  };
  return (
    <section className="image-panel" aria-label="导入到服务器">
      <div className="image-content image-config">
        <div className="form-grid">
          <div className="field wide">
            <span className="field-label">镜像来源</span>
            <div>
              <SegmentedControl
                aria-label="镜像来源"
                size="sm"
                value={sourceKind}
                onValueChange={(value) => {
                  setSourceChoice(value);
                  clearCheck();
                }}
                items={[
                  { value: 'build', label: '已构建的镜像包' },
                  { value: 'file', label: '本机文件' },
                ]}
              />
            </div>
          </div>
          {sourceKind === 'build' ? (
            <Field label="镜像包">
              <select
                value={selectedPackage?.id || ''}
                onChange={(event) => {
                  setBuildChoice(event.target.value);
                  clearCheck();
                }}
              >
                <option value="">请选择</option>
                {packages.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.archive?.name}
                  </option>
                ))}
              </select>
              {!packages.length && <small>暂无已构建的镜像包，可切换到本机文件。</small>}
            </Field>
          ) : (
            <Field label="镜像包" hint="支持由 Docker 导出的单平台 .tar 和 .tar.gz。">
              {file ? <PathInput
                browseOnly
                label="镜像包"
                kind="image-archive"
                value={file}
                onChange={(value) => {
                  setSourceChoice('file');
                  setFile(value);
                  clearCheck();
                }}
                onError={(error) => setError(message(error))}
              /> : <Button type="button" size="compact" aria-label="选择镜像包" onClick={() => void api.choose('image-archive').then((path) => {
                if (path) { setSourceChoice('file'); setFile(path); clearCheck(); }
              }).catch((reason) => setError(message(reason)))}>选择镜像包</Button>}
            </Field>
          )}
          <Field label="服务器">
            <EntitySelect kind="server"
              value={serverId}
              onValueChange={(value) => {
                setServerId(value);
                setCredential('');
                clearCheck();
              }}
              empty={{ value: '', label: '请选择' }}
              options={db.servers.map((entry) => ({ value: entry.id, label: entry.name, icon: entry.icon }))} />
          </Field>
          {server && server.auth !== 'alias' && !saved.includes(server.id) && (
            <div className="field wide">
              <label htmlFor={credentialId}>
                {server.auth === 'password' ? 'SSH 登录密码' : '私钥口令（如需要）'}
              </label>
              <input
                id={credentialId}
                type="password"
                value={credential}
                autoComplete="off"
                onChange={(event) => {
                  setCredential(event.target.value);
                  clearCheck();
                }}
              />
              <small>仅用于本次检查和导入。</small>
            </div>
          )}
        </div>
        <p className="note">
          镜像包临时上传到 <code>~/.deploy-center/image-imports/任务编号/</code>
          。镜像通过核验后清理远端临时包，本机文件保留。
        </p>
        {!opened && error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="deployment-footer image-footer" role="group" aria-label="镜像导入操作">
        <Button
          variant="neutral"
          disabled={!source}
          onClick={(event) => void open('inspect', event.currentTarget)}
        >
          镜像包信息
        </Button>
        <Button
          variant="neutral"
          disabled={!source || !server}
          onClick={(event) => void open('check', event.currentTarget)}
        >
          导入前检查
        </Button>
        <Button
          disabled={!source || !server || busy}
          onClick={(event) => void open('confirm', event.currentTarget)}
        >
          导入镜像
        </Button>
        {task && (
          <Button
            variant="quiet"
            onClick={(event) => {
              focusFrom.current = event.currentTarget;
              setOpened('task');
            }}
          >
            查看本次导入
          </Button>
        )}
      </footer>
      {opened && (
        <Modal
          wide
          size="detail"
          title={
            opened === 'inspect'
              ? '镜像包信息'
              : opened === 'check'
                ? '导入前检查'
                : opened === 'confirm'
                  ? '确认导入镜像'
                  : '导入镜像'
          }
          returnFocus={focusFrom.current}
          onClose={close}
          closeDisabled={working}
          footer={
            <>
              <Button variant="neutral" disabled={working} onClick={close}>
                {opened === 'confirm' ? '返回' : '关闭'}
              </Button>
              {opened === 'inspect' && archive && source && <OpenImageDirectoryButton api={api} source={source} />}
              {opened === 'check' && (
                <Button disabled={working || !check || busy} onClick={() => setOpened('confirm')}>
                  继续导入
                </Button>
              )}
              {opened === 'confirm' && (
                <Button disabled={working || !check || busy} onClick={() => void start()}>
                  {check?.alreadyPresent ? '确认核验' : '确认导入'}
                </Button>
              )}
              {error && !working && opened !== 'task' && <Button variant="neutral" onClick={() => void open(opened)}>
                {opened === 'inspect' ? '重新校验镜像包' : '重新检查服务器'}
              </Button>}
              {opened === 'task' && task && (
                <ImageUploadCancel job={task} onCancel={cancelUpload} size="regular" />
              )}
            </>
          }
        >
          {working && (
            <p role="status" className="row">
              <Loader2 size={16} className="spin" />
              {opened === 'inspect' ? '正在校验镜像包…' : check ? '正在提交导入…' : '正在检查服务器…'}
            </p>
          )}
          {error && (
            <p className="warning" role="alert">
              {error}
            </p>
          )}
          {!working && opened === 'inspect' && archive && <PackageSummary archive={archive} />}
          {!working && (opened === 'check' || opened === 'confirm') && check && (
            <>
              <p role="status" className="task-tone-success">
                {check.alreadyPresent
                  ? '服务器已有相同镜像，本次仅核验。'
                  : '联系到 Docker 引擎，平台匹配，未发现标签冲突。'}
              </p>
              <PackageSummary archive={check.archive} />
              <dl className="image-facts">
                <dt>服务器</dt>
                <dd>{check.server}</dd>
                {!check.alreadyPresent && (
                  <>
                    <dt>{opened === 'confirm' ? '上传路径' : '临时目录'}</dt>
                    <dd className="path">
                      {opened === 'confirm' ? check.uploadFile : check.remoteDirectory}
                    </dd>
                    <dt>可用空间</dt>
                    <dd>{imageSize(check.free)}</dd>
                  </>
                )}
              </dl>
              {opened === 'confirm' && !check.alreadyPresent && (
                <p className="note">
                  上传阶段可取消。SHA-256 和镜像 ID 均通过核验后清理远端临时包。
                </p>
              )}
            </>
          )}
          {opened === 'task' && task && (
            <div className="image-import-task">
              <p
                role="status"
                className={
                  task.status === 'success'
                    ? 'task-tone-success'
                    : task.status === 'failed'
                      ? 'task-tone-failed'
                      : undefined
                }
              >
                {task.status === 'success' ? '服务器镜像已核验' : jobStatus[task.status]} ·{' '}
                {task.name} · {task.server}
              </p>
              <ImageStages job={task} />
              {task.remoteFile && <p className="note path">远程临时包 {task.remoteFile}</p>}
              {task.message && (
                <p
                  className={task.status === 'failed' ? 'warning image-failure' : 'warning'}
                  role={task.status === 'failed' ? 'alert' : 'status'}
                >
                  {task.message}
                </p>
              )}
              <ImageTaskLogs key={task.id} api={api} job={task} followLogs={followLogs} />
              {task.status === 'success' && task.remoteImageId && (
                <p className="note path">镜像 ID {imageIdValue(task.remoteImageId)}</p>
              )}
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}
