import { useEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from './design/ui/button';
import { CredentialPrompt } from './DesktopViews';
import { Modal } from './ui';
import { seconds, type Server } from './model';
import { operationError, type JavaResources, type OperationResource, type OperationResources, type ResourceUsage, type ServerResources } from './operations';
import type { DesktopAPI } from './platform';
import { resourceBytes, resourceTime } from './resource-values';

const headings = { server: '服务器资源', java: 'Java 进程' };
const hostMetrics = ['cpu', 'memory', 'disk', 'load', 'uptime'] as const;
type MetricTimes = Partial<Record<typeof hostMetrics[number], number>>;
const duration = (value: number | undefined) => value === undefined ? '无法读取'
  : value >= 86400 ? Math.floor(value / 86400) + ' 天 ' + Math.floor(value % 86400 / 3600) + ' 小时' : seconds(value);
const usage = (value?: ResourceUsage) => value ? resourceBytes(value.used) + ' / ' + resourceBytes(value.total) : '无法读取';

export function OperationResourcesPanel({
  api, kind, targetId, server, saved, credential,
}: {
  api: DesktopAPI; kind: OperationResource; targetId: string; server: Server; saved: string[]; credential: RefObject<string>;
}) {
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState<OperationResources>();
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
      setSample(response);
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
  const Icon = open ? ChevronDown : ChevronRight;
  const refreshLabel = kind === 'server' ? '刷新服务器资源' : '刷新 Java 进程';
  return <section className="operation-state operation-resource" aria-label={headings[kind]}>
    <div className="row operation-heading">
      <h2><Button variant="quiet" size="compact" aria-expanded={open} onClick={() => {
        setOpen(!open);
        if (!open && !sample && !busy && (!needsCredential || credential.current)) request();
      }}><Icon size={14} />{headings[kind]}</Button></h2>
      {open && <>
        <small className="note operation-push" aria-live="polite">
          {busy ? '正在采样…' : sample ? (error ? '上次成功采样 ' : '采样于 ') + resourceTime(sample.sampledAt) : ''}
        </small>
        <Button variant="neutral" size="compact" busy={busy} disabled={busy} onClick={request}>
          <RefreshCw size={14} />{refreshLabel}
        </Button>
      </>}
    </div>
    {open && <>
      {error && <p className="warning" role="alert">{error}{sample && ' 正在显示上次成功采样。'}</p>}
      {!sample && !busy && !error && <p className="note">点击「{refreshLabel}」输入连接密码。</p>}
      {sample?.kind === 'server' && <HostFacts sample={sample} lastAvailable={lastAvailable} />}
      {sample?.kind === 'java' && <JavaFacts sample={sample} />}
    </>}
    {prompt && <Modal title={'连接服务器查看' + headings[kind]} onClose={() => setPrompt(false)}>
      <CredentialPrompt servers={[server]} saved={saved} temporary onSubmit={(values) => refresh(values[server.id], true)} />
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
  const fact = (label: string, value: string | number | undefined) => <div><dt>{label}</dt><dd>{value ?? '无法读取'}</dd></div>;
  return <>
    {sample.state !== 'matched' && <p className="note" role="status">
      {sample.state === 'stopped' ? '容器已停止。' : sample.state === 'ambiguous'
        ? '无法唯一确认 Java 进程，候选 PID ' + sample.candidates.join('、') : '未找到与目标 JAR 路径匹配的 Java 进程。'}
    </p>}
    {(sample.state === 'matched' || !!sample.mappings?.length) && <dl className="operation-facts">
      {sample.state === 'matched' && <>
        {fact(container ? '容器内 PID' : '宿主机 PID', sample.pid)}
        {fact('进程运行时长', duration(sample.uptime))}
        {fact('Java 版本', sample.version)}
        {fact('进程 CPU（运行期间平均）', sample.cpu === undefined ? undefined : sample.cpu.toFixed(1) + '%')}
        {fact('进程常驻内存（RSS）', sample.rss === undefined ? undefined : resourceBytes(sample.rss))}
        {sample.maxHeap !== undefined && fact('启动参数中的 JVM 最大堆', resourceBytes(sample.maxHeap))}
        {fact(container ? '容器内监听端口' : '宿主机监听端口', sample.ports?.join('、') || '未读取到，可能受权限或工具限制')}
      </>}
      {container && fact('宿主机端口 → 容器端口', sample.mappings?.join('、') || '未配置端口映射')}
    </dl>}
  </>;
}
