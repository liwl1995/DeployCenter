import { Button } from './design/ui/button';
import { LogActivity } from './LogActivity';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { DesktopAPI, DesktopEvent } from './platform';
import { desktop } from './platform';
import { LogAccumulator, type LogLine } from './log-model';
import { entryLevel, type DeploymentLog } from './deployment-log';
import { VirtualLogs } from './LogViewer';
/** 原始日志按范围分批读取，实时追加与较早页面分开，避免重复或覆盖用户正在复制的行。 */
export function NativeLogPanel({
  active = true,
  compact = false,
  running = false,
  initialFollow,
  trailing,
  taskId,
  targetId,
  historyHit,
  initial,
  focusStep,
  focusError,
  deployment,
  api = desktop!,
}: {
  active?: boolean;
  compact?: boolean;
  running?: boolean;
  initialFollow?: boolean;
  trailing?: ReactNode;
  taskId: string;
  targetId: string;
  historyHit?: import('./features').SearchHit;
  initial: string[];
  focusStep?: ({ name: string } | { names: string[] }) & { nonce: number; fallbackToError?: boolean };
  focusError?: number;
  deployment?: DeploymentLog;
  api?: DesktopAPI;
}) {
  const [lines, setLines] = useState<LogLine[]>([]),
    [more, setMore] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [ready, setReady] = useState(false),
    [focusLine, setFocusLine] = useState<{ id: string; nonce: number }>();
  const [atHit, setAtHit] = useState(true);
  const [canExport, setCanExport] = useState(false);
  const epoch = useRef(0);
  const received = useRef(Date.now());
  const loader = useRef<(() => Promise<boolean>) | undefined>(undefined),
    currentLines = useRef<LogLine[]>([]),
    hasMore = useRef(false),
    cancelled = useRef(false),
    loading = useRef(false);
  useEffect(() => {
    epoch.current++;
    setReady(false);
    setCanExport(false);
    setError('');
    setMessage('');
    setBusy(false);
    loading.current = false;
    let alive = true,
      loaded = false;
    let publishTimer: number | undefined;
    cancelled.current = false;
    const collector = new LogAccumulator();
    collector.load('initial', initial);
    setLines([...collector.entries]);
    let olderBuild: LogLine[] = [],
      olderTarget: LogLine[] = [],
      before = { build: 0, target: 0 };
    const publish = () => {
      if (!alive) return;
      const build = [...olderBuild];
      const target = [...olderTarget];
      for (const line of collector.entries)
        (line.id.startsWith('build:') ? build : target).push(line);
      const data = build.concat(target);
      currentLines.current = data;
      setLines(data);
      hasMore.current = before.build > 0 || before.target > 0;
      setMore(hasMore.current);
    };
    const pending: Extract<DesktopEvent, { kind: 'log' }>[] = [];
    const append = (event: (typeof pending)[number]) => {
      collector.append(
        event.targetId || 'build',
        event.text,
        event.offset === undefined
          ? undefined
          : event.offset - new TextEncoder().encode(event.text).length,
        event.context,
      );
    };
    const off = api.onEvent((event) => {
      if (
        event.kind !== 'log' ||
        event.taskId !== taskId ||
        (event.targetId && event.targetId !== targetId)
      )
        return;
      received.current = Date.now();
      setCanExport(true);
      if (!loaded) {
        pending.push(event);
        return;
      }
      append(event);
      // 构建可能连续产生多条 IPC 消息，合并更新，避免为每个分片重排整份日志。
      publishTimer ??= window.setTimeout(() => {
        publishTimer = undefined;
        publish();
      }, 32);
    });
    loader.current = async () => {
      if (!loaded || !alive || !hasMore.current) return false;
      const value = await api.readLogs(taskId, targetId, before);
      if (!alive) return false;
      const b = new LogAccumulator(),
        t = new LogAccumulator();
      b.load('build', value.build, value.buildStart, value.buildContexts);
      t.load(targetId, value.target, value.targetStart, value.targetContexts);
      olderBuild = [...b.entries, ...olderBuild];
      olderTarget = [...t.entries, ...olderTarget];
      const old = before;
      before = { build: value.buildStart || 0, target: value.targetStart || 0 };
      if (before.build >= old.build && before.target >= old.target)
        before = { build: 0, target: 0 };
      publish();
      return true;
    };
    const read = async () => {
      const tail = await api.readLogs(taskId, targetId);
      const start = historyHit?.targetId ? tail.targetStart : tail.buildStart;
      if (!atHit || historyHit?.offset === undefined || historyHit.end === undefined || historyHit.offset >= (start ?? 0))
        return tail;
      const before = { build: tail.buildOffset ?? 0, target: tail.targetOffset ?? 0 };
      before[historyHit.targetId ? 'target' : 'build'] = historyHit.end;
      return api.readLogs(taskId, targetId, before);
    };
    void read().then((value) => {
        if (!alive) return;
        setCanExport(!!(value.buildOffset || value.targetOffset || value.build.some(Boolean) || value.target.some(Boolean)));
        if (!value.build.some(Boolean) && !value.target.some(Boolean) && !running)
          setMessage('完整日志文件不可用，已显示可读取的记录。');
        else collector.entries = [];
        collector.load('build', value.build, value.buildStart, value.buildContexts);
        collector.load(targetId, value.target, value.targetStart, value.targetContexts);
        before = { build: value.buildStart || 0, target: value.targetStart || 0 };
        loaded = true;
        for (const event of pending) append(event);
        pending.length = 0;
        publish();
        setReady(true);
        if (atHit && historyHit?.offset !== undefined) {
          const match = collector.entries.find((entry) => entry.id === (historyHit.targetId || 'build') + ':' + historyHit.offset);
          if (match) setFocusLine({ id: match.id, nonce: Date.now() });
          else setMessage('日志已变化，原匹配行无法定位。');
        }
      })
      .catch((e) => {
        if (alive) {
          loaded = true;
          setError(String(e));
          for (const event of pending) append(event);
          pending.length = 0;
          publish();
        }
      });
    return () => {
      alive = false;
      cancelled.current = true;
      loader.current = undefined;
      window.clearTimeout(publishTimer);
      off();
    };
  }, [api, taskId, targetId, historyHit, atHit]);
  const readEarlier = async (locate?: { steps?: string[]; error?: boolean; fallbackToError?: boolean }) => {
    if (loading.current) {
      setMessage('正在加载较早日志，请等待或取消后重试定位。');
      return;
    }
    const requestEpoch = epoch.current;
    loading.current = true;
    cancelled.current = false;
    setBusy(true);
    setError('');
    setMessage(locate ? '正在分批查找较早日志，可取消。' : '正在加载较早日志…');
    try {
      const find = () => {
        const lines = currentLines.current;
        const steps = locate?.steps;
        if (!steps) return lines.find((line) => entryLevel(line) === 'error');
        const matches = (line: LogLine) => steps.includes(line.step || '');
        return lines.find((line) => matches(line) && entryLevel(line) === 'error') || lines.find(matches);
      };
      if (locate)
        while (
          epoch.current === requestEpoch &&
          hasMore.current &&
          !cancelled.current &&
          (locate.error || !find())
        ) {
          if (!(await loader.current?.())) break;
        }
      else await loader.current?.();
      if (epoch.current === requestEpoch && !cancelled.current) {
        const line = locate
          ? find() ?? (locate.fallbackToError
            ? currentLines.current.find((entry) => entryLevel(entry) === 'error')
            : undefined)
          : currentLines.current[0];
        if (line) {
          setFocusLine({ id: line.id, nonce: Date.now() });
          setMessage(compact ? '' : '已定位到已加载的日志。');
        } else
          setMessage(
            locate?.steps && !locate.fallbackToError
              ? '此步骤没有可定位日志，旧记录可能缺少步骤信息。'
              : '未找到错误行，请检查完整原始日志。',
          );
      }
    } catch (e) {
      if (epoch.current === requestEpoch && !cancelled.current) setError(String(e));
    } finally {
      if (epoch.current === requestEpoch) {
        loading.current = false;
        if (!cancelled.current) setBusy(false);
      }
    }
  };
  const lastStep = useRef<number | undefined>(undefined),
    lastError = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (ready && focusStep && lastStep.current !== focusStep.nonce) {
      lastStep.current = focusStep.nonce;
      void readEarlier({
        steps: 'names' in focusStep ? focusStep.names : [focusStep.name],
        fallbackToError: focusStep.fallbackToError,
      });
    }
  }, [focusStep, ready]);
  useEffect(() => {
    if (ready && focusError && lastError.current !== focusError) {
      lastError.current = focusError;
      void readEarlier({ error: true });
    }
  }, [focusError, ready]);
  useEffect(() => {
    if (compact && !focusStep && !focusError && !busy) setMessage('');
  }, [compact, focusStep, focusError, busy]);
  return (
    <>
      {more && !compact && (
        <p className="note">还有更早日志未加载，点击步骤会分批定位；也可导出完整原始日志。</p>
      )}
      {(more || busy || (atHit && historyHit?.offset !== undefined)) && (
        <div className="row wrap log-load-actions">
          {atHit && historyHit?.offset !== undefined && <Button variant="neutral" size="compact"
            onClick={() => { setAtHit(false); setFocusLine(undefined); }}>查看日志末尾</Button>}
          {more && (
            <Button variant="neutral" size="compact" disabled={busy} onClick={() => void readEarlier()}>
              加载更早日志
            </Button>
          )}
          {busy && (
            <Button
              variant="neutral" size="compact"
              onClick={() => {
                cancelled.current = true;
                setBusy(false);
                setMessage('已取消定位，当前读取完成后停止；已加载日志保留。');
              }}
            >
              取消加载
            </Button>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="note">
          {message}
        </p>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <VirtualLogs
        initialFollow={initialFollow}
        active={active}
        compact={compact}
        deployment={deployment}
        trailing={trailing}
        entries={lines}
        focusLine={focusLine}
        onExport={canExport ? () => void api.exportLogs(taskId, targetId).catch((e) => setError(String(e))) : undefined}
      />
      {compact && running && <LogActivity received={received.current} />}
    </>
  );
}
