import { Copy } from 'lucide-react';
import { copyText } from './clipboard';
import { ToastContext } from './Toast';
import { useContext, useEffect, useEffectEvent, useId, useRef, useState, type RefObject } from 'react';
import { ChevronDown, Coffee, Gauge, RefreshCw } from 'lucide-react';
import { Button } from './design/ui/button';
import { CredentialPrompt } from './DesktopViews';
import { Modal } from './ui';
import { seconds, type Server } from './model';
import { operationError, type JavaResources, type OperationResource, type OperationResources, type ResourceUsage, type ServerResources } from './operations';
import type { DesktopAPI } from './platform';
import { resourceBytes, resourceTime } from './resource-values';

const resources = {
  server: { heading: '服务器资源', refresh: '刷新服务器资源', icon: Gauge },
  java: { heading: 'Java 进程', refresh: '刷新 Java 进程', icon: Coffee },
};
const kinds = Object.keys(resources) as OperationResource[];
const hostMetrics = ['cpu', 'memory', 'disk', 'load', 'uptime'] as const;
type MetricTimes = Partial<Record<typeof hostMetrics[number], number>>;
const duration = (value: number | undefined) => value === undefined ? '无法读取'
  : value >= 86400 ? Math.floor(value / 86400) + ' 天 ' + Math.floor(value % 86400 / 3600) + ' 小时' : seconds(value);
const usage = (value?: ResourceUsage) => value ? resourceBytes(value.used) + ' / ' + resourceBytes(value.total) : '无法读取';

type ResourceProps = {
  api: DesktopAPI; targetId: string; server: Server; saved: string[]; credential: RefObject<string>;
};

function useOperationResource(kind: OperationResource, { api, targetId, server, saved, credential }: ResourceProps, revision = '') {
  const [cached, setCached] = useState<{ sample: OperationResources; revision: string }>();
  const sample = cached?.sample;
  const stale = !!cached && cached.revision !== revision;
  const [lastAvailable, setLastAvailable] = useState<MetricTimes>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState(false);
  const version = useRef(0);
  const inFlight = useRef(false);
  const hasSaved = server.credentialMode === 'windows' && saved.includes(server.id);
  const needsCredential = server.auth === 'password' && !hasSaved;
  useEffect(() => () => { version.current++; }, []);

  async function refresh(supplied = credential.current, fromPrompt = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    const request = ++version.current;
    try {
      const response = await api.operationsInspect(targetId, kind, supplied);
      if (request !== version.current) return;
      credential.current = supplied;
      setCached({ sample: response, revision });
      if (response.kind === 'server') setLastAvailable((old) => {
        const times = { ...old };
        for (const metric of hostMetrics)
          if (response[metric] !== undefined) times[metric] = response.sampledAt;
        return times;
      });
      setPrompt(false);
    } catch (reason) {
      if (request !== version.current) return;
      if (/认证失败|口令|passphrase/i.test(String(reason))) credential.current = '';
      if (fromPrompt) throw reason;
      setError(operationError(reason));
    } finally {
      if (request === version.current) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }
  function request() {
    if (server.auth !== 'alias' && !credential.current &&
        (needsCredential || /密码|口令|认证失败|private key|passphrase/i.test(error))) setPrompt(true);
    else void refresh();
  }
  function loadIfNeeded() {
    if ((!sample || stale) && !busy && (!needsCredential || credential.current)) request();
  }
  return { sample, stale, lastAvailable, error, busy, prompt, setPrompt, refresh, request, loadIfNeeded };
}

export function OperationResourcesPanel({ javaRevision, visible, ...props }: ResourceProps & { javaRevision: string; visible: boolean }) {
  const [active, setActive] = useState<OperationResource>();
  const detailsId = useId();
  // 切换详情时保留已采样的结果和各自的请求状态。
  const readings = { server: useOperationResource('server', props), java: useOperationResource('java', props, javaRevision) };
  const { stale: javaStale, busy: javaBusy } = readings.java;
  const autoSampled = useRef<string>(undefined);
  const reloadJava = useEffectEvent(() => readings.java.loadIfNeeded());
  useEffect(() => {
    if (!visible || active !== 'java' || !javaStale || javaBusy || autoSampled.current === javaRevision) return;
    // 返回运维时刷新进程；失败后由用户重试，避免持续采样。
    autoSampled.current = javaRevision;
    reloadJava();
  }, [visible, active, javaStale, javaBusy, javaRevision]);
  const reading = active ? readings[active] : undefined;
  const resource = active ? resources[active] : undefined;

  return <section className="operation-resources" aria-label="资源与进程">
    <div className="operation-resource-switch">
      {kinds.map((kind) => {
        const { heading, icon: Icon } = resources[kind];
        const open = active === kind;
        return <Button key={kind} variant="quiet" size="compact" type="button" aria-expanded={open}
          aria-controls={detailsId} onClick={() => {
            setActive(open ? undefined : kind);
            if (!open && !readings[kind].stale) readings[kind].loadIfNeeded();
          }}>
          <Icon size={16} aria-hidden="true" />{heading}<ChevronDown className="operation-resource-chevron" size={14} aria-hidden="true" />
        </Button>;
      })}
    </div>
    <div id={detailsId} className="operation-resource" hidden={!reading}>
      {reading && resource && <>
        <div className="row operation-heading">
          <h2>{resource.heading}</h2>
          <div className="row wrap operation-push">
            <small className="operation-sampled-at" role="status">
              {reading.busy ? '正在采样…' : reading.sample
                ? (reading.stale || reading.error ? '上次成功采样 ' : '采样于 ') + resourceTime(reading.sample.sampledAt) : ''}
            </small>
            <Button variant="neutral" size="compact" busy={reading.busy} onClick={reading.request}>
              <RefreshCw size={14} />{resource.refresh}
            </Button>
          </div>
        </div>
        {reading.error && <p className="warning" role="alert">{reading.error}{reading.sample && !reading.stale && ' 正在显示上次成功采样。'}</p>}
        {reading.stale && !reading.busy && <p className="note">Java 进程状态可能已变化，请重新采样。</p>}
        {!reading.sample && !reading.busy && !reading.error && <p className="note">点击「{resource.refresh}」输入连接密码。</p>}
        {reading.sample?.kind === 'server' && <HostFacts sample={reading.sample} lastAvailable={reading.lastAvailable} />}
        {reading.sample?.kind === 'java' && !reading.stale && <JavaFacts sample={reading.sample} />}
      </>}
    </div>
    {reading?.prompt && resource && <Modal title={'连接服务器查看' + resource.heading} onClose={() => reading.setPrompt(false)}>
      <CredentialPrompt servers={[props.server]} saved={props.saved} temporary
        onSubmit={(values) => reading.refresh(values[props.server.id], true)} />
    </Modal>}
  </section>;
}

function UsageFact({ label, sample, hint }: { label: string; sample?: ResourceUsage; hint?: string }) {
  return <div><dt>{label}</dt><dd>{usage(sample)}</dd>
    {sample && <progress aria-label={label} value={sample.used} max={sample.total} />}
    {hint && <small>{hint}</small>}
  </div>;
}

function HostFacts({ sample, lastAvailable }: { sample: ServerResources; lastAvailable: MetricTimes }) {
  const missing = (metric: typeof hostMetrics[number], reason = '服务器未返回此指标，请检查读取权限。') =>
    reason + (lastAvailable[metric] === undefined ? '' : ' 上次读到 ' + resourceTime(lastAvailable[metric]!));
  return <>
    <dl className="operation-facts">
      <div><dt>CPU 使用率</dt><dd>{sample.cpu === undefined ? '无法读取' : sample.cpu.toFixed(1) + '%'}</dd>
        {sample.cpu !== undefined && <progress aria-label="CPU 使用率" value={sample.cpu} max={100} />}
        {sample.cpu === undefined && <small>{missing('cpu')}</small>}
      </div>
      <UsageFact label="内存已用／总量" sample={sample.memory} hint={sample.memory ? undefined : missing('memory')} />
      <UsageFact label="部署目录磁盘已用／总量" sample={sample.disk}
        hint={sample.disk ? '挂载点 ' + sample.disk.mount : missing('disk', sample.diskIssue || '无法读取部署目录的文件系统信息。')} />
    </dl>
    <dl className="operation-facts">
      <div><dt>系统负载（1／5／15 分钟）</dt><dd>{sample.load?.map((value) => value.toFixed(2)).join(' / ') || '无法读取'}</dd>
        {!sample.load && <small>{missing('load')}</small>}</div>
      <div><dt>系统运行时长</dt><dd>{duration(sample.uptime)}</dd>
        {sample.uptime === undefined && <small>{missing('uptime')}</small>}</div>
    </dl>
  </>;
}

function JavaFacts({ sample }: { sample: JavaResources }) {
  const container = sample.source === 'container';
  const notify = useContext(ToastContext);
  const fact = (label: string, value: string | number | undefined, copyable = false) => <div><dt>{label}</dt><dd>{value ?? '无法读取'}
    {copyable && value !== undefined && <Button type="button" size="icon-compact" variant="ghost" aria-label={'复制' + label}
      onClick={() => void copyText(String(value)).then(() => notify('info', '已复制'), (error) => notify('error', '复制失败', String(error)))}>
      <Copy size={14} /></Button>}</dd></div>;
  return <>
    {sample.state !== 'matched' && <p className="note" role="status">
      {sample.state === 'stopped' ? '容器已停止。' : sample.state === 'ambiguous'
        ? '无法唯一确认 Java 进程，候选 PID ' + sample.candidates.join('、') : '未找到与目标 JAR 路径匹配的 Java 进程。'}
    </p>}
    {(sample.state === 'matched' || !!sample.mappings?.length) && <dl className="operation-facts">
      {sample.state === 'matched' && <>
        {fact(container ? '容器内 PID' : '宿主机 PID', sample.pid, true)}
        {fact('进程运行时长', duration(sample.uptime))}
        {fact('Java 版本', sample.version)}
        {fact('进程 CPU（运行期间平均）', sample.cpu === undefined ? undefined : sample.cpu.toFixed(1) + '%')}
        {fact('进程常驻内存（RSS）', sample.rss === undefined ? undefined : resourceBytes(sample.rss))}
        {sample.maxHeap !== undefined && fact('启动参数中的 JVM 最大堆', resourceBytes(sample.maxHeap))}
        {fact(container ? '容器内监听端口' : '宿主机监听端口', sample.ports?.join('、') || '未读取到，可能受权限或工具限制', !!sample.ports?.length)}
      </>}
      {container && fact('宿主机端口 → 容器端口', sample.mappings?.join('、') || '未配置端口映射')}
    </dl>}
  </>;
}
