import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, ChevronRight, CircleCheck, CircleHelp, CirclePause, Play, RefreshCw, RotateCw, ScrollText, Server as ServerIcon, Square } from 'lucide-react';
import { Button } from './design/ui/button';
import { Badge, Field, Modal } from './ui';
import { CredentialPrompt } from './DesktopViews';
import { EntitySelect } from './EntitySelect';
import { VirtualLogs } from './LogViewer';
import { OperationResourcesPanel } from './OperationResourcesPanel';
import { dockerLogServerKey } from './docker-management';
import type { Server, Target } from './model';
import { operationError as errorText, operationHealthSkipReason, operationLabels, operationResultLabels, operationStateLabels, type OperationPlan, type OperationRecord, type OperationStatus, type ServiceOperation } from './operations';
import type { DesktopAPI } from './platform';

const icons = { start: Play, stop: Square, restart: RotateCw };
const actions = Object.keys(operationLabels) as ServiceOperation[];
const details = {
  start: '启动当前版本，不构建或上传文件。',
  stop: '服务会停止接收请求，直到再次启动。',
  restart: '重启期间，正在处理的请求可能中断。',
};
const statusTone = (state: string) => ['running', 'matched', 'success'].includes(state) ? 'good' :
  ['unknown', 'not-found', 'unverified', 'blocked'].includes(state) ? 'warn' :
    ['failed'].includes(state) ? 'bad' : 'neutral';
const canRun = (target: Target, status: OperationStatus | undefined, action: ServiceOperation) => {
  if (!status || status.locked || status.state === 'unknown') return false;
  if (action === 'start' && !['stopped', 'not-found'].includes(status.state)) return false;
  if (action !== 'start' && !['running', 'matched'].includes(status.state)) return false;
  return target.mode === 'docker' ? !!target.container.trim() :
    action === 'restart' ? !!(target.restart.trim() || (target.stop.trim() && target.start.trim())) : !!target[action].trim();
};

export function OperationsWorkspace({ api, targets, servers, target, saved, onTarget, onLogs, onEdit, onStatus, blocked, followLogs, visible }: {
  api: DesktopAPI;
  targets: Target[];
  servers: Server[];
  target?: Target;
  saved: string[];
  onTarget: (id: string) => void;
  onLogs: () => void;
  onEdit: () => void;
  onStatus: (id: string, status: OperationStatus) => void;
  blocked?: string;
  followLogs: boolean;
  visible: boolean;
}) {
  const [status, setStatus] = useState<OperationStatus>();
  const [records, setRecords] = useState<OperationRecord[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [checkingCredential, setCheckingCredential] = useState(false);
  const [dialog, setDialog] = useState<{ plan?: OperationPlan; record?: OperationRecord }>();
  const [detail, setDetail] = useState<string>();
  const [word, setWord] = useState('');
  const [confirmedStopped, setConfirmedStopped] = useState(false);
  const [credential, setCredential] = useState('');
  const [now, setNow] = useState(Date.now);
  const readCredential = useRef('');
  const localRun = useRef<string>(undefined);
  const readVersion = useRef(0);
  const checkedTarget = useRef<string>(undefined);
  const historyVersion = useRef(0);
  const selected = target?.id;
  const server = servers.find((entry) => entry.id === target?.serverId);
  const serverKey = server && dockerLogServerKey(server);
  const hasSaved = !!server && server.credentialMode === 'windows' && saved.includes(server.id);
  const field = server?.auth !== 'alias' && !!server;
  const refresh = useCallback(async (id: string, supplied = '', report = true) => {
    const version = ++readVersion.current;
    setReading(true);
    if (report) setError('');
    try {
      const value = await api.operationsStatus(id, supplied);
      onStatus(id, value);
      if (readVersion.current === version) {
        readCredential.current = supplied;
        setStatus(value);
      }
    } catch (error) {
      if (readVersion.current === version) {
        if (/认证失败|口令|passphrase/i.test(String(error))) readCredential.current = '';
        setStatus(undefined);
        setError(errorText(error));
      }
      if (!report) throw error;
    } finally {
      if (readVersion.current === version) setReading(false);
    }
  }, [api, onStatus]);

  useEffect(() => {
    setStatus(undefined); setRecords([]); setError(''); setDetail(undefined); setReading(false);
    readCredential.current = '';
    if (!selected || !server) return;
    const version = ++historyVersion.current;
    void api.operationsList(selected).then((items) => {
      if (version === historyVersion.current) setRecords(items);
    }).catch((error) => { if (version === historyVersion.current) setError(errorText(error)); });
    return () => { readVersion.current++; historyVersion.current++; readCredential.current = ''; };
  }, [api, selected, serverKey, hasSaved, refresh]);
  useEffect(() => {
    const scope = JSON.stringify([selected, serverKey, hasSaved]);
    if (!visible || !selected || !server || checkedTarget.current === scope) return;
    checkedTarget.current = scope;
    if (server.auth !== 'password' || hasSaved) void refresh(selected);
  }, [selected, serverKey, server?.auth, hasSaved, refresh, visible]);
  useEffect(() => api.onEvent((event) => {
    if (event.kind !== 'operation' || event.record.targetId !== selected) return;
    const record = event.record;
    historyVersion.current++;
    setRecords((items) => [record, ...items.filter((item) => item.id !== record.id)].slice(0, 30));
    if (record.result === 'running' && localRun.current === selected) {
      setDetail(record.id);
      localRun.current = undefined;
    }
  }), [api, selected]);

  const entry = records.find((item) => item.id === detail);
  const running = records.some((item) => item.result === 'running');
  const latestOperation = records[0];
  const javaRevision = latestOperation ? JSON.stringify([latestOperation.id, latestOperation.result, latestOperation.settled]) : '';
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const elapsed = (item: OperationRecord) =>
    ((item.elapsed ?? Math.max(now - item.started, 0)) / 1000).toFixed(1) + ' 秒';
  const showDialog = (value: NonNullable<typeof dialog>) => {
    setWord(''); setConfirmedStopped(false); setCredential(''); setError(''); setDialog(value);
  };
  const useCredential = () => {
    if (!selected) return;
    if (field && !hasSaved && !readCredential.current) setCheckingCredential(true);
    else void refresh(selected, readCredential.current);
  };
  if (!target || !server) return <div className="empty"><p>添加部署目标后即可查看运行状态和日志。</p></div>;
  const healthSkip = operationHealthSkipReason(target.health);
  const health = !healthSkip && !reading ? status?.health : undefined;
  const healthLabel = health?.state === 'passed' ? '通过' : health?.state === 'failed' ? '未通过' : undefined;
  const tone = statusTone(status?.state || '');
  const StatusIcon = reading ? RefreshCw : tone === 'good' ? Activity : status?.state === 'stopped' ? CirclePause : CircleHelp;
  const serverAddress = server.auth === 'alias' ? server.alias : server.host;
  const serverLabel = server.name === serverAddress ? serverAddress : server.name + ' · ' + serverAddress;
  const needsWord = !!dialog && (!!dialog.record || !!dialog.plan?.production);
  const needsStopped = dialog?.plan?.action === 'start' && status?.state === 'not-found';
  const credentialRequired = server.auth === 'password' && !hasSaved;
  const unresolved = records.some((item) => item.result === 'unknown' && !item.settled);
  const actionBlock = blocked || (running ? '已有运维操作正在执行' : '') ||
    (unresolved ? '上次操作结果待核实，请先处理下方记录。' : '') ||
    (status?.locked ? '目标有远程任务锁，请到部署目标的「更多」中检查或接管任务锁。' : '');
  return (
    <section className="operations-workspace" aria-label="目标运维">
      {entry && <section className="operation-output" aria-label="运维执行日志">
        <div className="row operation-heading">
          <h2>{entry.target} · {operationLabels[entry.action]}日志</h2>
          <Badge kind={statusTone(entry.result)}>{operationResultLabels[entry.result]}</Badge>
          <span className="note">{elapsed(entry)}</span>
          <Button variant="neutral" size="compact" className="operation-push" onClick={() => setDetail(undefined)}><ArrowLeft size={15} />返回运维</Button>
        </div>
        <div className="operation-result row" role="status">
          <span>{entry.message}</span>
          {['failed', 'unknown', 'unverified'].includes(entry.result) && <Button variant="neutral" size="compact" onClick={() => { setDetail(undefined); onLogs(); }}>查看线上日志</Button>}
        </div>
        <VirtualLogs active={visible} label="运维执行日志" initialFollow={followLogs}
          entries={entry.logs.trimEnd().split('\n').filter(Boolean).map((text, index) => ({ id: entry.id + ':' + index, text }))}
          grouped={false} />
      </section>}
      <div className="operation-overview" hidden={!!entry}>
        <div className="row wrap operation-target">
          <div className="row operation-target-selection">
            <label className="row">目标<EntitySelect aria-label="运维目标" kind="target" value={target.id}
              disabled={reading || pending} onValueChange={onTarget}
              options={targets.map((item) => ({ value: item.id, label: item.name, icon: item.icon }))} /></label>
            <Badge kind={target.production ? 'warn' : ''}>{target.production ? '正式环境' : '非正式'}</Badge>
          </div>
          <div className="row operation-server">
            <ServerIcon size={15} aria-hidden="true" />
            <small className="compact-ellipsis" title={serverLabel}>{serverLabel}</small>
            <Badge>{target.mode === 'docker' ? 'Docker JAR' : '普通 JAR'}</Badge>
          </div>
        </div>
        <section className="operation-state" aria-label="运行状态">
          <div className="row operation-status-header">
            <span className="operation-status-icon" data-tone={reading ? undefined : tone} aria-hidden="true"><StatusIcon size={20} /></span>
            <div className="operation-status-title">
              <h2>运行状态</h2>
              <strong role="status">{reading ? '正在检查…' : status ? operationStateLabels[status.state] : '未检查'}</strong>
            </div>
            <div className="row wrap operation-refresh">
              {status && <span className="operation-last-check" title={target.mode === 'docker' ? 'Docker 容器状态' : undefined}>
                最近检查 <time dateTime={status.checkedAt}>{new Date(status.checkedAt).toLocaleTimeString('zh-CN')}</time>
              </span>}
              <Button variant="neutral" size="compact" busy={reading} disabled={running || pending} onClick={useCredential}><RefreshCw size={15} />刷新状态</Button>
            </div>
          </div>
          <dl className="operation-status-facts">
            <div><dt>连续运行</dt><dd>{status?.uptime || '—'}</dd></div>
            <div><dt>{target.mode === 'docker' ? '容器重启次数' : '匹配进程 PID'}</dt><dd>{target.mode === 'docker' ? status?.restarts ?? '—' : status?.pid || '—'}</dd></div>
            <div><dt>健康状态</dt><dd className="operation-health">
              {healthLabel && health ? <><span data-tone={health.state}>{healthLabel}</span><small> · {health.message}</small></>
                : healthSkip || (reading ? '检查中…' : health?.message || '未检查')}
            </dd></div>
          </dl>
          {target.mode === 'jar' && <p className="note operation-state-note">按 JAR 文件名匹配，不代表应用可用</p>}
          {status?.message && <p className="note operation-state-note">{status.message}</p>}
          {!status && credentialRequired && !reading && !error && <p className="note operation-state-note">点击「刷新状态」输入连接密码。</p>}
          <div className="operation-controls">
            <div className="row wrap operation-actions">
              <div className="row wrap" role="group" aria-label="服务操作">
                <small>服务操作</small>
                {actions.map((action) => {
                  const Icon = icons[action];
                  return <Button key={action} size="compact" variant={action === 'stop' ? 'stop' : 'neutral'}
                    disabled={!!actionBlock || pending || reading || !canRun(target, status, action)}
                    onClick={() => {
                      setPending(true);
                      void api.operationsPrepare(target.id, action).then((plan) => showDialog({ plan }))
                        .catch((error) => setError(errorText(error))).finally(() => setPending(false));
                    }}><Icon size={15} />{operationLabels[action]}</Button>;
                })}
              </div>
              <Button className="operation-push" size="compact" onClick={onLogs}><ScrollText size={15} />查看线上日志</Button>
            </div>
            {target.production && <p className="note">正式环境操作需要输入目标名称</p>}
            {actionBlock && <p className="warning" role="status">{actionBlock}</p>}
            {target.mode === 'jar' && (!target.start.trim() || !target.stop.trim()) && <div className="row wrap">
              <span className="note">未配置的命令无法执行。</span><Button variant="quiet" size="compact" onClick={onEdit}>编辑目标</Button>
            </div>}
          </div>
        </section>
        <OperationResourcesPanel key={JSON.stringify([target.id, target.directory, target.fileName, target.mode,
          target.container, target.containerJar, serverKey, hasSaved])}
          api={api} targetId={target.id} server={server} saved={saved} credential={readCredential}
          javaRevision={javaRevision} visible={visible && !entry && !running && !pending && !reading} />
        <section className="operation-history-section">
          <h2>最近运维操作</h2>
          <div className="operation-history-panel">
            {!records.length ? <p className="note operation-history-empty">这个目标暂时没有运维记录。</p> : <table className="operation-history compact-table">
              <colgroup><col className="operation-history-time" /><col className="operation-history-action" />
                <col className="operation-history-result" /><col className="operation-history-elapsed" /><col /></colgroup>
              <thead><tr><th scope="col">时间</th><th scope="col">操作</th><th scope="col">结果</th><th scope="col">耗时</th><th scope="col">详情</th></tr></thead>
              <tbody>{records.map((item) => <tr key={item.id}>
                <td><div className="row wrap operation-history-actor">
                  <time>{new Date(item.started).toLocaleString('zh-CN')}</time><small>{item.actor}</small>
                </div></td>
                <td>{operationLabels[item.action]}</td>
                <td>{item.result === 'success' ? <span className="row operation-history-success">
                  <CircleCheck size={13} aria-hidden="true" />{operationResultLabels[item.result]}
                </span> : <Badge kind={statusTone(item.result)}>{operationResultLabels[item.result]}</Badge>}
                  {item.settled && <small>已人工核实</small>}</td>
                <td>{elapsed(item)}</td>
                <td><div className="row wrap operation-history-buttons">
                  <Button variant="quiet" size="compact" onClick={() => setDetail(item.id)}>运维日志<ChevronRight size={13} aria-hidden="true" /></Button>
                  {item.result === 'unknown' && !item.settled && <Button variant="neutral" size="compact" onClick={() => showDialog({ record: item })}>核实结果</Button>}
                </div></td>
              </tr>)}</tbody>
            </table>}
          </div>
        </section>
      </div>
      {error && !dialog && <p role="alert" className="warning">{error}</p>}
      {checkingCredential && <Modal title="连接服务器检查运行状态" onClose={() => setCheckingCredential(false)}>
        <CredentialPrompt servers={[server]} saved={saved} onSubmit={async (values) => {
          await refresh(target.id, values[server.id], false);
          setCheckingCredential(false);
        }} />
      </Modal>}
      {dialog && <Modal title={dialog.plan ? '确认' + operationLabels[dialog.plan.action] + '服务' : '核实运维结果'} onClose={() => setDialog(undefined)}
        footer={<><Button variant="neutral" onClick={() => setDialog(undefined)}>取消</Button><Button
          variant={dialog.plan?.action === 'stop' ? 'stop' : dialog.plan?.action === 'restart' ? 'danger' : 'default'}
          disabled={pending || (needsWord && word.trim() !== target.name) || (needsStopped && !confirmedStopped) || (credentialRequired && !credential)}
          onClick={() => {
            const supplied = credential;
            const request = dialog.plan ? () => api.operationsRun(dialog.plan!.token, word.trim(), confirmedStopped, supplied)
              : () => api.operationsSettle(target.id, dialog.record!.id, word.trim(), supplied);
            if (dialog.plan) localRun.current = target.id;
            setDialog(undefined); setCredential(''); setPending(true);
            void request().then(() => refresh(target.id, supplied)).catch((error) => setError(errorText(error)))
              .finally(() => { setPending(false); localRun.current = undefined; });
          }}>{dialog.plan ? '确认' + operationLabels[dialog.plan.action] : '确认已核实'}</Button></>}>
        <div className="stack">
          <p>{dialog.plan?.service ? dialog.plan.service + ' · ' : ''}{target.name} · {server.name}{dialog.plan && ' · ' + dialog.plan.address}</p>
          {dialog.plan ? <><p>{details[dialog.plan.action]}</p><pre className="terminal operation-command">{dialog.plan.commands.join('\n')}</pre>
            {dialog.plan.nextRelease && <p className="warning">该目标有待发布计划，时间为 {new Date(dialog.plan.nextRelease).toLocaleString('zh-CN')}。</p>}</> :
            <p>请先查看线上状态和任务锁。确认会解除本地阻止，原操作仍标为待核实。</p>}
          {needsWord && <Field label={'输入目标名称确认 · ' + target.name}><input value={word} onChange={(event) => setWord(event.target.value)} /></Field>}
          {needsStopped && <label className="check-row"><input type="checkbox" checked={confirmedStopped} onChange={(event) => setConfirmedStopped(event.target.checked)} />我已确认目标服务未运行</label>}
          {field && <Field label={server.auth === 'password' ? '登录密码' : '私钥口令'} hint={hasSaved ? '留空复用已保存凭据' : server.auth === 'key' ? '未加密的私钥可留空' : undefined}>
            <input type="password" autoComplete="off" value={credential} onChange={(event) => setCredential(event.target.value)} />
          </Field>}
        </div>
      </Modal>}
    </section>
  );
}
