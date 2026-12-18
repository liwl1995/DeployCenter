import { ArrowLeft, Check, ChevronDown, ChevronRight, CircleHelp, Clock, GripVertical, ListOrdered, LoaderCircle, Plus, Rocket, Square, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { BuildModeChoice } from './BuildArtifactChoice';
import { ConfirmTargets } from './ConfirmTargets';
import { ConfirmWarning, confirmationWarnings } from './ConfirmWarning';
import { DeploymentTargetRow } from './DeploymentTargetRow';
import { DeployFailurePolicy } from './DeployFailurePolicy';
import { TargetObservationOverride } from './TargetObservationOverride';
import { ArtifactInfo } from './ArtifactInfo';
import { HashValue } from './DeployDetails';
import { credentialServers } from './credentials';
import { Button } from './design/ui/button';
import { Checkbox } from './design/ui/checkbox';
import { confirmProduction, productionNames } from './presentation';
import { seconds, type Database, type Target, type Task } from './model';
import { EntityIcon } from './entity-icons';
import { deploymentStage, deploymentStages } from './step-names';
import { useTaskClock } from './task-clock';
import type { DesktopAPI } from './platform';
import { nextReleaseDraft, releaseNoteLimit, reusableComposition, selectedOverrides, type ReleaseComposition, type ReleaseDraft, type ReleaseJar, type ReleaseProblem, type ReleaseRequest, type ReleaseReview, type ReleaseRow, type ReleaseRun } from './serial-release';
import { Badge, Card, Field, Modal, WorkflowSteps } from './ui';

import { Input } from './design/ui/input';
import { MoreMenu } from './EntityActions';
import { CompactStatus, shortReason, type CompactTone } from './compact-list';
import { DangerConfirm } from './UnsavedChanges';
import { ReleaseHistoryList, ReleaseTemplates } from './ReleaseAssets';
import { mavenPathKey } from './maven';
const labels: Record<ReleaseRow['state'], string> = {
  queued: '等待', starting: '正在启动', running: '执行中', success: '成功', partial: '部分成功',
  failed: '失败', cancelled: '已取消', unknown: '待核实', skipped: '未执行',
};

const runStatus = {
  queued: ['neutral', Clock], starting: ['progress', LoaderCircle], running: ['progress', LoaderCircle],
  success: ['good', Check], partial: ['warn', TriangleAlert], failed: ['bad', X],
  cancelled: ['neutral', Square], unknown: ['warn', CircleHelp], skipped: ['neutral', Square],
} as const satisfies Record<ReleaseRow['state'], [CompactTone, typeof Clock]>;

function LivePhase({ snapshot }: { snapshot: Task }) {
  const task = useTaskClock(snapshot);
  const build = task.buildSteps.some((step) => step.status === 'running');
  const target = task.targets[task.active];
  const step = target?.steps.find((entry) => entry.status === 'running');
  const phase = task.status === 'cancelling' ? '等待安全取消' :
    step ? deploymentStages[deploymentStage(step.key)] : build ? deploymentStages[0] : '执行中';
  return <p className="release-live-phase">{phase}{step ? ' · ' + target.target.name : ''} · {seconds(task.elapsed)}</p>;
}

export function ReleaseManifest({ api, db, run, liveTask, showRun, setShowRun, draft, setDraft, saved, blocked, onTask, onHistory, onCopy, board, policy, onPolicy, onEditTarget, restoreDraft, onRestore, onNotify }: {
  api: DesktopAPI;
  restoreDraft?: ReleaseComposition;
  onRestore?: (restore: boolean) => void;
  onNotify: import('./Toast').Notify;
  db: Database;
  run: ReleaseRun | null;
  liveTask: Task | null;
  showRun: boolean;
  setShowRun: (value: boolean) => void;
  draft: ReleaseDraft;
  setDraft: (value: ReleaseDraft | ((old: ReleaseDraft) => ReleaseDraft)) => void;
  saved: string[];
  blocked: boolean;
  onTask: (id: string) => void;
  onHistory: (releaseId: string) => void;
  onCopy: (value: string) => void;
  onEditTarget: (target: Target) => void;
  board: RefObject<HTMLDivElement | null>;
  policy: Database['settings']['failurePolicy'] | null;
  onPolicy: (value: Database['settings']['failurePolicy'] | null) => void;
}) {
  const [assets, setAssets] = useState<'templates' | 'history' | 'clear'>();
  const [restoreDeferred, setRestoreDeferred] = useState(false);
  const [problems, setProblems] = useState<ReleaseProblem[]>([]);
  const [checkedCount, setCheckedCount] = useState(0);
  const [progress, setProgress] = useState<{ processed: number; total: number }>();
  const [choosing, setChoosing] = useState<string>();
  const [reauthorized, setReauthorized] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [pickQuery, setPickQuery] = useState('');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(Date.now);
  const [confirmation, setConfirmation] = useState<ReleaseReview>();
  const review = confirmation?.previews ?? [];
  const [resume, setResume] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [modal, setModal] = useState<'add' | 'cancel' | 'end'>();
  const [picks, setPicks] = useState<string[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [allowWeak, setAllowWeak] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drop, setDrop] = useState('');
  const dragging = useRef('');
  const active = run?.state === 'running' || run?.state === 'cancelling';
  const current = run?.rows.find((row) => row.state === 'starting' || row.state === 'running');
  const awaiting = run?.rows.find((row) => row.state === 'unknown' || row === current);
  const processed = run?.rows.filter((row) => !['queued', 'starting', 'running', 'unknown'].includes(row.state)).length ?? 0;
  const unverifiedTargets = run?.rows.reduce((sum, row) => sum + (row.unverifiedTargets ?? 0), 0) ?? 0;
  const step = review.length ? 1 : run && (showRun || active || run.state === 'paused') ? 2 : 0;
  const defaults = db.settings.failurePolicy;
  const manifestDefault = db.settings.releaseFailurePolicy ?? 'stop';
  const expired = !!confirmation?.expiresAt && now >= confirmation.expiresAt;
  const selectedTargets = draft.flatMap((row) => row.targetIds);
  const pending = run?.rows.filter((row) => row.state === 'queued') ?? [];
  const unresolved = run?.rows.some((row) => row.state === 'starting' || row.state === 'running' || row.state === 'unknown');
  const entities = useMemo(() => {
    const targets = new Map<string, Target[]>();
    for (const item of db.targets) {
      const group = targets.get(item.serviceId);
      if (group) group.push(item); else targets.set(item.serviceId, [item]);
    }
    return { targets, targetById: new Map(db.targets.map((item) => [item.id, item] as const)),
      services: new Map(db.services.map((item) => [item.id, item] as const)),
      servers: new Map(db.servers.map((item) => [item.id, item] as const)) };
  }, [db.targets, db.services, db.servers]);
  const inDraft = new Set(draft.map((row) => row.serviceId));
  const available = db.services.filter((item) => !inDraft.has(item.id));
  const target = (id: string) => entities.targetById.get(id);
  const pickMatches = available.filter((item) => [item.name, item.id, item.description].join(' ').toLocaleLowerCase()
    .includes(pickQuery.trim().toLocaleLowerCase()));
  const valid = draft.length >= 2 && draft.every((row) => entities.services.has(row.serviceId) && (!row.jar || row.jarPath || row.build === 'rebuild') &&
    row.targetIds.length && row.targetIds.every((id) => target(id)?.serviceId === row.serviceId));

  function patch(serviceId: string, change: (row: ReleaseDraft[number]) => ReleaseDraft[number]) {
    setDraft((old) => old.map((row) => row.serviceId === serviceId ? change(row) : row));
    setProblems((old) => old.filter((problem) => problem.serviceId !== serviceId));
  }
  function move(serviceId: string, destination: string) {
    if (serviceId === destination) return;
    setDraft((old) => {
      const source = old.findIndex((item) => item.serviceId === serviceId);
      const to = old.findIndex((item) => item.serviceId === destination);
      if (source < 0 || to < 0) return old;
      const next = [...old];
      next.splice(to, 0, next.splice(source, 1)[0]);
      return next;
    });
  }
  function clearApproval() {
    setNames({});
    setCredentials({});
    setAllowWeak(false);
    setTouched({});
  }
  useEffect(() => api.onEvent((event) => {
    if (event.kind === 'release-preview-progress') setProgress(event);
  }), [api]);
  useEffect(() => {
    if (!confirmation?.expiresAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [confirmation?.expiresAt]);
  useEffect(() => {
    if (expired) clearApproval();
  }, [expired]);

  const focusCard = (serviceId: string) => requestAnimationFrame(() => {
    const card = Array.from(board.current?.querySelectorAll<HTMLElement>('[data-release-service]') ?? [])
      .find((item) => item.dataset.releaseService === serviceId);
    card?.scrollIntoView({ block: 'nearest' });
    card?.focus({ preventScroll: true });
  });
  async function action(callback: () => Promise<void>) {
    setError('');
    setBusy(true);
    try { await callback(); }
    catch (error) {
      const message = shortReason(String(error));
      if (step === 1) setError(message);
      else onNotify('error', '发布清单操作失败', message);
    }
    finally { setBusy(false); setProgress(undefined); }
  }
  function prepare(restarting = false) {
    setProblems([]);
    setCheckedCount(0);
    void action(async () => {
      await api.save(db);
      const requests: ReleaseRequest[] = restarting ? pending.map((item) => item.request) :
        draft.map((row) => ({
          serviceId: row.serviceId, targetIds: row.targetIds, build: row.build,
          jarPath: row.build === 'existing' ? row.jarPath : undefined,
          note: row.note, failurePolicy: row.targetPolicy ?? defaults,
          overrides: selectedOverrides(row.targetIds, row.overrides),
          observationOverrides: selectedOverrides(row.targetIds, row.observationOverrides),
        }));
      const next = await api.previewRelease(requests, restarting);
      clearApproval();
      setResume(restarting);
      if (next.problems?.length) {
        setConfirmation(undefined);
        setProblems(next.problems);
        setCheckedCount(next.previews.length);
        onNotify('warning', '清单预检未通过', '请处理标出的服务后重新预检。');
        const invalidIds = new Set(next.problems.map((problem) => problem.serviceId));
        setCollapsed((old) => old.filter((id) => !invalidIds.has(id)));
        focusCard(next.problems[0].serviceId);
      } else {
        setNow(Date.now());
        setConfirmation(next);
        board.current?.scrollTo(0, 0);
      }
    });
  }
  async function chooseJar(serviceId: string, resumed?: ReleaseRow) {
    if (choosing) return;
    setChoosing(serviceId);
    try {
      const path = await api.choose('jar');
      if (!path) return;
      const info = await api.inspectJar(path);
      const expected: ReleaseJar | undefined = resumed ? resumed.jar : draft.find((row) => row.serviceId === serviceId)?.jar;
      if (resumed && (!expected || mavenPathKey(path) !== mavenPathKey(resumed.request.jarPath!) ||
          expected.size !== info.size || expected.sha256 && expected.sha256 !== info.sha256))
        throw new Error('所选 JAR 与原记录不一致，请重新选择原文件；若要更换产物，请结束本轮后重新确认');
      if (resumed) {
        setReauthorized((old) => [...new Set([...old, serviceId])]);
        setProblems((old) => old.filter((problem) => problem.serviceId !== serviceId));
        onNotify('success', '已授权原清单 JAR');
      } else {
        patch(serviceId, (row) => ({ ...row, jarPath: path, jar: { path, size: info.size, sha256: info.sha256 } }));
        if (expected && (expected.sha256 !== info.sha256 || mavenPathKey(expected.path) !== mavenPathKey(path)))
          onNotify('warning', '已选择新的 JAR，请在确认页核对内容');
      }
    } catch (failure) {
      onNotify('error', '无法选择发布产物', shortReason(String(failure)));
    } finally { setChoosing(undefined); }
  }

  const servers = credentialServers(review.flatMap(({ task }) => task.targets.map((item) => item.server)));
  const production = review.flatMap(({ task }) => productionNames(task));
  const weak = review.some(({ task }) => task.targets.some((item) => item.target.hashPolicy === 'size-confirm'));
  const missingPassword = servers.some((item) => item.auth === 'password' &&
    !(item.credentialMode === 'windows' && saved.includes(item.id)) && !credentials[item.id]);
  const approved = review.every(({ task }) => confirmProduction(task, names)) && (!weak || allowWeak) && !missingPassword;
  const confirmedPolicy = resume ? run?.failurePolicy ?? manifestDefault : policy ?? manifestDefault;
  const missing = [
    ...production.filter(({ id, name }) => names[id] !== name).map(({ id }) => 'target:' + id),
    ...servers.filter((server) => server.auth === 'password' && !(server.credentialMode === 'windows' && saved.includes(server.id)) &&
      !credentials[server.id]).map((server) => 'server:' + server.id),
    ...(weak && !allowWeak ? ['weak'] : []),
  ];
  const locateApproval = () => {
    const field = Array.from(board.current?.querySelectorAll<HTMLInputElement>('[data-release-confirm]') ?? [])
      .find((item) => item.dataset.releaseConfirm === missing[0]);
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
  };
  const resetRound = () => {
    setDraft((old) => nextReleaseDraft(old, db));
    onPolicy(null);
    setExpanded([]);
    setCollapsed([]);
    setProblems([]);
    clearApproval();
  };
  const policyText = confirmedPolicy === 'stop' ? '失败后停止后续服务' : '失败后继续其他服务';
  const previewTargets = review.flatMap(({ task }) => task.targets);
  const warnings = review.flatMap(({ task }) => confirmationWarnings(task, true));
  const stage = (task: Task) => task.targets.map((item) => item.target.name).join('、');
  const pendingJars = pending.filter((row) => row.request.jarPath);
  const missingJarAuthorization = pendingJars.some((row) => !reauthorized.includes(row.request.serviceId));
  const problemsByService = new Map(problems.map((problem) => [problem.serviceId, problem.reason]));
  const allCollapsed = draft.length > 0 && draft.every((row) => collapsed.includes(row.serviceId));
  const setNotice = (key: string) => setTouched((old) => ({ ...old, [key]: true }));
  const firstFailure = run?.rows.find((row) => row.taskId && ['failed', 'partial', 'unknown'].includes(row.state));
  const replaceComposition = (value: ReleaseComposition) => {
    const safe = reusableComposition(value, db, true);
    setDraft(safe.rows);
    onPolicy(safe.policy);
    setCollapsed([]);
    setExpanded([]);
    setProblems([]);
  };

  return (
    <section className="release-manifest" aria-label="发布清单">
      <WorkflowSteps className="release-steps" label="发布步骤" current={step} labels={['编排', '确认', '执行']} />
      <div className="release-board" ref={board}>
        {error && <p className="warning" role="alert">{error}</p>}
        {step === 0 && <>
          <div className="release-heading">
            <div><h2>执行顺序</h2><p className="note">按清单顺序逐个发布服务。</p></div>
            <div className="row wrap">
              {restoreDraft && restoreDeferred && <Button size="compact" variant="neutral" onClick={() => setRestoreDeferred(false)}>处理上次草稿</Button>}
              {!!draft.length && <Button size="compact" variant="neutral" disabled={busy}
                onClick={() => setCollapsed(allCollapsed ? [] : draft.map((row) => row.serviceId))}>
                {allCollapsed ? '全部展开' : '全部收起'}
              </Button>}
              <Button size="compact" disabled={busy || !!restoreDraft || !available.length} onClick={() => { setPicks([]); setPickQuery(''); setModal('add'); }}>
                <Plus size={15} />添加服务
              </Button>
              <MoreMenu label="清单操作" iconOnly actions={[
                { label: '发布清单模板', onClick: () => setAssets('templates'), disabled: busy || !!restoreDraft },
                { label: '清单历史', onClick: () => setAssets('history') },
                { label: '清空清单', onClick: () => setAssets('clear'), destructive: true, disabled: busy || !draft.length },
              ]} />
            </div>
          </div>
          {!draft.length && <div className="empty service-empty">
            <ListOrdered size={24} /><strong>清单里还没有服务</strong>
            <span>添加至少两个服务，再选择各自的部署目标。</span>
          </div>}
          {!!problems.length && <div className="release-check-feedback" role="alert">
            <TriangleAlert size={16} />
            <span>本机预检通过 {checkedCount} 个服务，{problems.length} 项待处理</span>
            <Button variant="link" size="compact" onClick={() => focusCard(problems[0].serviceId)}>定位第一项</Button>
          </div>}
          {draft.map((row, index) => {
            const service = entities.services.get(row.serviceId);
            const targets = entities.targets.get(row.serviceId) ?? [];
            const closed = collapsed.includes(row.serviceId);
            const selected = new Set(row.targetIds);
            const missingTargets = row.targetIds.filter((id) => target(id)?.serviceId !== row.serviceId);
            const problem = problemsByService.get(row.serviceId);
            return <section key={row.serviceId} data-release-service={row.serviceId} tabIndex={-1}
              className={'card release-service' + (drop === row.serviceId ? ' release-drop' : '')}>
              <div className="release-heading" onDragOver={(event) => {
                if (!dragging.current) return;
                event.preventDefault();
                setDrop(dragging.current === row.serviceId ? '' : row.serviceId);
              }} onDrop={(event) => {
                event.preventDefault();
                move(dragging.current, row.serviceId);
                dragging.current = '';
                setDrop('');
              }}>
                <div className="row">
                  <Button type="button" variant="ghost" size="icon-compact" className="release-grip"
                    aria-label={'拖动排序 ' + (service?.name ?? row.serviceId)} draggable={!busy}
                    title="拖动调整顺序，也可使用 Alt+↑ / Alt+↓"
                    onDragStart={(event) => {
                      dragging.current = row.serviceId;
                      event.dataTransfer.setData('text/plain', row.serviceId);
                      event.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => { dragging.current = ''; setDrop(''); }}
                    onKeyDown={(event) => {
                      if (busy || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                      const destination = draft[index + (event.key === 'ArrowUp' ? -1 : 1)];
                      if (destination) { event.preventDefault(); move(row.serviceId, destination.serviceId); }
                    }}><GripVertical size={16} /></Button>
                  <Button variant="ghost" size="icon-compact" aria-label={(closed ? '展开 ' : '收起 ') + (service?.name ?? row.serviceId)}
                    aria-expanded={!closed} onClick={() => setCollapsed((old) => closed ? old.filter((id) => id !== row.serviceId) : [...old, row.serviceId])}>
                    {closed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                  </Button>
                  <small className="release-order">{index + 1}</small><h3 className="release-service-name"><EntityIcon kind="service" icon={service?.icon} size={17} strokeWidth={1.75} />{service?.name ?? '服务已删除'}</h3>
                </div>
                <div className="row wrap">
                  {closed ? <small className="note">{selected.size} 个目标 · {row.build === 'existing' ? '使用现有 JAR' : '重新构建'}</small>
                    : <BuildModeChoice mode={row.build} disabled={busy || choosing === row.serviceId}
                      onMode={(build) => patch(row.serviceId, (current) => ({ ...current, build }))} />}
                  <Button variant="ghost" size="icon-compact" disabled={busy}
                    aria-label={'移除 ' + (service?.name ?? row.serviceId)}
                    onClick={() => {
                      setProblems((old) => old.filter((item) => item.serviceId !== row.serviceId));
                      setDraft((old) => old.filter((item) => item.serviceId !== row.serviceId));
                    }}>
                    <X size={15} />
                  </Button>
                </div>
              </div>
              {problem && <p className="warning release-service-problem">{problem}</p>}
              {!service && <p className="warning release-service-problem">此服务（{row.serviceId}）已删除，请从清单中移除。</p>}
              {missingTargets.map((id) => <div className="row wrap warning release-service-problem" key={id}>
                <span>部署目标（{id}）已删除或不再属于此服务。</span>
                <Button variant="neutral" size="compact" disabled={busy} onClick={() => patch(row.serviceId, (current) => {
                  const targetIds = current.targetIds.filter((item) => item !== id);
                  return { ...current, targetIds, overrides: selectedOverrides(targetIds, current.overrides) ?? {},
                    observationOverrides: selectedOverrides(targetIds, current.observationOverrides) };
                })}>移除失效目标</Button>
              </div>)}
              {!closed && service && <>
              {row.build === 'existing' && <div className="row wrap release-jar">
                <small className="path">{row.jarPath ?? (row.jar ? '待重新授权 · ' + row.jar.path : '使用服务配置的 JAR 路径')}</small>
                <Button size="compact" variant="neutral" busy={choosing === row.serviceId} disabled={busy || !!choosing}
                  onClick={() => void chooseJar(row.serviceId)}>{row.jar && !row.jarPath ? '重新授权本地 JAR' : '选择本地 JAR'}</Button>
                {(row.jarPath || row.jar) && <Button size="compact" variant="link" disabled={busy || !!choosing}
                  onClick={() => patch(row.serviceId, (current) => ({ ...current, jarPath: undefined, jar: undefined }))}>使用默认路径</Button>}
              </div>}
              <fieldset className="deployment-targets release-targets" aria-label={(service?.name ?? row.serviceId) + ' 部署目标'} disabled={busy}>
                {targets.map((item) => (
                  <DeploymentTargetRow key={item.id} target={item} server={entities.servers.get(item.serverId)}
                    checked={selected.has(item.id)}
                    onChecked={() => patch(row.serviceId, (current) => ({
                      ...current, targetIds: current.targetIds.includes(item.id)
                        ? current.targetIds.filter((id) => id !== item.id) : [...current.targetIds, item.id],
                    }))}
                    open={expanded.includes(item.id)}
                    onOpen={() => setExpanded((old) => old.includes(item.id) ? old.filter((id) => id !== item.id) : [...old, item.id])}
                    backup={row.overrides[item.id] ?? item.backup}
                    overridden={!!row.overrides[item.id]}
                    onBackup={(backup) => patch(row.serviceId, (current) => ({
                      ...current, overrides: { ...current.overrides, [item.id]: backup },
                    }))}
                    onRestore={() => patch(row.serviceId, (current) => {
                      const overrides = { ...current.overrides };
                      delete overrides[item.id];
                      return { ...current, overrides };
                    })} onCopy={onCopy} onEdit={() => onEditTarget(item)}>
                    <TargetObservationOverride target={item} override={row.observationOverrides?.[item.id]}
                      onChange={(observation) => patch(row.serviceId, (current) => {
                        const observationOverrides = { ...current.observationOverrides };
                        if (observation) observationOverrides[item.id] = observation;
                        else delete observationOverrides[item.id];
                        return { ...current, observationOverrides };
                      })} />
                  </DeploymentTargetRow>
                ))}
              </fieldset>
              {!targets.length && <p className="note">这个服务还没有部署目标，请先到「部署目标」配置。</p>}
              {!!targets.length && !row.targetIds.length && <p className="note">请选择这个服务的部署目标。</p>}
              <div className="row wrap release-target-policy">
                <span className="note">该服务的目标失败策略</span>
                <DeployFailurePolicy value={row.targetPolicy ?? null} fallback={defaults} disabled={busy}
                  onChange={(value) => patch(row.serviceId, (current) => ({ ...current, targetPolicy: value ?? undefined }))} />
              </div>
              <details className="workspace-disclosure release-note">
                <summary>本次备注{row.note && ' · 已填写'}</summary>
                <Field label="本次备注" hint={(row.note?.length ?? 0) + ' / ' + releaseNoteLimit}
                  error={(row.note?.length ?? 0) > releaseNoteLimit ? '备注不能超过 ' + releaseNoteLimit + ' 字符。' : undefined}>
                  <textarea value={row.note ?? ''} disabled={busy} maxLength={releaseNoteLimit} rows={2}
                    onChange={(event) => patch(row.serviceId, (current) => ({ ...current, note: event.target.value }))} />
                </Field>
              </details>
              </>}
            </section>;
          })}
        </>}
        {step === 1 && <>
          <div className="release-review-summary">
            <strong>核对本次发布</strong>
            <span className="note">{review.length} 个服务 · {previewTargets.length} 个目标 · {policyText}</span>
            {production.length > 0 && <Badge kind="warn">{production.length} 个正式目标</Badge>}
            <ConfirmWarning warnings={warnings} />
            {expired ? <p role="alert" className="warning">本次确认已过期，请重新预检和填写确认信息。</p>
              : confirmation?.expiresAt && <small className="note">确认剩余 {seconds(Math.max(1, Math.ceil((confirmation.expiresAt - now) / 1000)))}</small>}
          </div>
          {review.map(({ task }, index) => (
            <Card className="release-review" key={task.service.id}>
              <div className="confirm-header">
                <small className="release-order">{index + 1}</small>
                <h3 className="release-service-name"><EntityIcon kind="service" icon={task.service.icon} size={17} strokeWidth={1.75} />{task.service.name}</h3>
                <Badge>{task.build === 'rebuild' ? '重新构建一次' : '使用现有 JAR'}</Badge>
              </div>
              <p className="confirm-brief">{stage(task)} · {task.failurePolicy === 'stop' ? '失败后停止后续目标' : '失败后继续其他目标'}</p>
              {task.note && <p className="note">本次内容：{task.note}</p>}
              <ConfirmTargets task={task} showObservation />
              {productionNames(task).length > 0 && <div className="production-confirm">
                <strong>正式环境确认</strong>
                {productionNames(task).map(({ id, name }) => <Field key={id} label={'输入环境名称：' + name}
                  error={touched['target:' + id] && names[id] !== name ? '请输入完整的正式环境名称。' : undefined}>
                  <input value={names[id] ?? ''} placeholder={name} autoComplete="off" disabled={expired || busy}
                    data-release-confirm={'target:' + id} onBlur={() => setNotice('target:' + id)}
                    onChange={(event) => setNames((old) => ({ ...old, [id]: event.target.value }))} />
                </Field>)}
              </div>}
              <details className="workspace-disclosure">
                <summary>构建、产物与 Git 详情</summary>
                {task.build === 'rebuild' && <dl className="detail-list">
                  <dt>构建命令</dt><dd className="path">{task.buildContext.command}</dd>
                  <dt>构建目录</dt><dd className="path">{task.buildContext.workDir}</dd>
                  <dt>构建 JDK</dt><dd>{task.buildContext.jdk}</dd>
                </dl>}
                <ArtifactInfo value={task.artifact} />
                <p className="branch">{task.service.git.branch} <HashValue label="Git 提交" value={task.service.git.commit} onCopy={onCopy} /></p>
              </details>
            </Card>
          ))}
          {weak && <label className="check-row warning"><input type="checkbox" checked={allowWeak} disabled={expired || busy} data-release-confirm="weak"
            onChange={(event) => setAllowWeak(event.target.checked)} />确认允许目标在缺少 SHA-256 工具时仅校验字节数</label>}
          {!!servers.length && <Card title="本次认证" className="release-review">
            {servers.map((server) => <Field key={server.id} label={server.name + ' · ' +
              (server.auth === 'password' ? '登录密码' : '私钥口令（未加密可留空）')}
              error={touched['server:' + server.id] && missing.includes('server:' + server.id) ? '请输入服务器登录密码。' : undefined}
              hint={server.credentialMode === 'windows'
                ? saved.includes(server.id) ? '留空复用已保存的凭据，输入新值将更新。' : '输入后使用当前 Windows 用户加密保存。'
                : '仅用于本次发布，清单暂停或结束后清除。'}>
              <input type="password" autoComplete="off" value={credentials[server.id] ?? ''} disabled={expired || busy}
                data-release-confirm={'server:' + server.id} onBlur={() => setNotice('server:' + server.id)}
                onChange={(event) => setCredentials((old) => ({ ...old, [server.id]: event.target.value }))} />
            </Field>)}
          </Card>}
        </>}
        {step === 2 && run && <>
          <div className="release-result" role="status">
            <div className="release-heading">
              <strong className="release-service-name">{run.state === 'done' ? run.message : `已处理 ${processed} / ${run.rows.length} 个服务`}</strong>
              {run.state === 'paused' && <Badge kind="warn">已暂停</Badge>}
              {active && current && <span className="note">当前服务 · {current.name}</span>}
            </div>
            {active && <progress aria-label="清单处理进度" max={run.rows.length} value={processed} />}
            {run.state === 'cancelling' && <p className="note">{run.message}</p>}
            {run.state === 'paused' && <p className="note">{awaiting && <strong>{awaiting.name} · </strong>}{run.message}</p>}
            {run.state === 'done' && <div className="row wrap release-totals">
              {(['success', 'partial', 'failed', 'cancelled', 'unknown', 'skipped'] as const).map((state) => {
                const count = run.rows.filter((row) => row.state === state).length;
                return (count > 0 || state === 'success') && <span key={state}>{labels[state]} {count} 个服务</span>;
              })}
            </div>}
            {run.state === 'done' && <div className="row wrap">
              {run.startedAt && run.finishedAt && <span className="note">总耗时 {seconds((run.finishedAt - run.startedAt) / 1000)}</span>}
              {firstFailure?.taskId && <Button size="compact" variant="link" onClick={() => onTask(firstFailure.taskId!)}>查看首个异常日志</Button>}
            </div>}
            {unverifiedTargets > 0 && <p className="note">{unverifiedTargets} 个目标健康未验证</p>}
          </div>
          {run.state === 'paused' && pendingJars.length > 0 && <div className="stack release-review">
            <strong>重新授权未执行服务的本地 JAR</strong>
            {pendingJars.map((row) => <div className="row wrap" key={row.request.serviceId}>
              <span className="note grow">{row.name} · {row.request.jarPath}</span>
              <Button variant="neutral" size="compact" disabled={busy || !!choosing} busy={choosing === row.request.serviceId}
                onClick={() => void chooseJar(row.request.serviceId, row)}>
                {reauthorized.includes(row.request.serviceId) ? '已授权 · 重新选择' : '重新授权本地 JAR'}</Button>
            </div>)}
          </div>}
          {run.state === 'paused' && problems.map((problem) => <p key={problem.serviceId} role="alert" className="warning">
            {run.rows.find((row) => row.request.serviceId === problem.serviceId)?.name ?? problem.serviceId} · {problem.reason}
          </p>)}
          <div className="release-run-list">
            {run.rows.map((row, index) => {
              const service = entities.services.get(row.request.serviceId);
              const [tone, icon] = runStatus[row.state];
              const Row = row.taskId ? 'button' : 'div';
              return <Row className={'release-run-row release-' + row.state} key={row.request.serviceId}
                type={row.taskId ? 'button' : undefined} onClick={row.taskId ? () => onTask(row.taskId!) : undefined}
                aria-label={row.taskId ? '查看 ' + row.name + ' 执行日志' : undefined}>
                <small className="release-order">{index + 1}</small>
                <div className="grow"><div className="row wrap"><strong className="release-run-name"><EntityIcon kind="service" icon={service?.icon} size={16} strokeWidth={1.75} />{row.name}</strong>
                  <CompactStatus tone={tone} icon={icon} label={labels[row.state]} />
                  {row.elapsed !== undefined && <small>{seconds(row.elapsed)}</small>}</div>
                  <small>{row.targets.join('、')}</small>
                  {active && row === current && liveTask?.id === row.taskId && liveTask &&
                    <LivePhase key={liveTask.id} snapshot={liveTask} />}
                  {!!row.unverifiedTargets && <p className="note">{row.unverifiedTargets} 个目标健康未验证</p>}
                  {row.detail && <p className="note">{row.failureTarget && row.failureTarget + ' · '}{row.detail}</p>}
                </div>
                {row.taskId && <span className="row release-log-link">执行日志<ChevronRight size={14} /></span>}
              </Row>;
            })}
          </div>
        </>}
      </div>
      <div className="deployment-footer" aria-label="发布清单操作">
        <div className="deployment-count">
          <strong>{step === 0 ? draft.length + ' 个服务 · ' + selectedTargets.length + ' 个目标' :
            step === 1 ? review.length + ' 个待发布服务' : run?.state === 'done' ? '清单已结束' : '发布进度'}</strong>
          <small>{step === 0 ? '每个服务独立生成部署任务' : step === 1 && production.length
            ? production.filter(({ id, name }) => names[id] === name).length + ' / ' + production.length + ' 个正式目标已确认'
            : step === 1 ? '确认后按顺序执行' : '从服务行进入完整执行日志'}</small>
        </div>
        {step === 0 && <>
          <DeployFailurePolicy manifest value={policy} fallback={manifestDefault} disabled={busy || !!restoreDraft} onChange={onPolicy} />
          {progress && <span role="status" className="note">已检查 {progress.processed} / {progress.total} 个服务</span>}
          <Button disabled={!valid || busy || !!choosing || blocked} busy={busy} onClick={() => prepare()}>下一步：确认</Button>
        </>}
        {step === 1 && <>
          <Button variant="neutral" disabled={busy} onClick={() => { setConfirmation(undefined); clearApproval(); setError(''); board.current?.scrollTo(0, 0); }}>
            <ArrowLeft size={15} />{resume ? '返回清单' : '返回修改'}
          </Button>
          {!expired && !!missing.length && <Button size="compact" variant="link" onClick={locateApproval}>还有 {missing.length} 项待确认</Button>}
          {expired ? <Button disabled={busy || blocked} onClick={() => prepare(resume)}>重新预检</Button>
          : <Button disabled={!approved || busy || blocked} onClick={() => void action(async () => {
            if (!confirmation) return;
            await api.startRelease(confirmation.token, credentials, { productionWord: '', productionNames: names, allowWeak, protectCurrent: true }, confirmedPolicy, resume);
            clearApproval();
            if (!resume) resetRound();
            setConfirmation(undefined);
            setShowRun(true);
            board.current?.scrollTo(0, 0);
          })}><Rocket size={15} />开始发布</Button>}
        </>}
        {step === 2 && active && <Button variant="danger" busy={run?.state === 'cancelling'} onClick={() => setModal('cancel')}>取消清单</Button>}
        {step === 2 && run?.state === 'paused' && <>
          <Button variant="danger" disabled={busy} onClick={() => setModal('end')}>结束清单</Button>
          {unresolved ? <Button disabled={busy} onClick={() => void action(() => api.checkRelease())}>刷新核实结果</Button>
            : <Button disabled={!pending.length || busy || missingJarAuthorization || !!choosing || blocked} onClick={() => prepare(true)}>复核未执行服务</Button>}
        </>}
        {step === 2 && run?.state === 'done' && run.id && run.rows.some((row) => row.taskId) &&
          <Button variant="neutral" onClick={() => onHistory(run.id!)}>查看清单历史</Button>}
        {step === 2 && run?.state === 'done' && <Button onClick={() => {
          setReauthorized([]);
          resetRound();
          setShowRun(false);
          setError('');
          board.current?.scrollTo(0, 0);
        }}>返回清单配置</Button>}
      </div>
      {modal === 'add' && <Modal title="添加服务" size="picker" onClose={() => setModal(undefined)} footer={<>
        <Button variant="neutral" onClick={() => setModal(undefined)}>取消</Button>
        <Button disabled={!picks.length} onClick={() => {
          setDraft((old) => [...old, ...picks.map((serviceId): ReleaseDraft[number] => ({ serviceId, targetIds: [], build: 'rebuild', overrides: {} }))]);
          setModal(undefined);
        }}>加入清单</Button>
      </>}>
        <div className="release-picker">
        <div className="row wrap release-pick-toolbar">
          <Input className="grow" aria-label="搜索待添加服务" placeholder="搜索服务" value={pickQuery}
            onChange={(event) => setPickQuery(event.target.value)} />
          <Button variant="neutral" size="compact" disabled={!pickMatches.length} onClick={() => {
            const visible = new Set(pickMatches.map((item) => item.id));
            setPicks((old) => pickMatches.every((item) => old.includes(item.id))
              ? old.filter((id) => !visible.has(id)) : [...new Set([...old, ...visible])]);
          }}>{pickMatches.length > 0 && pickMatches.every((item) => picks.includes(item.id)) ? '取消选中当前结果' : '选中当前结果'}</Button>
        </div>
        <div className="release-add">{pickMatches.map((item) => (
          <label className="row" key={item.id}><Checkbox checked={picks.includes(item.id)} aria-label={item.name}
            onCheckedChange={(checked) => setPicks((old) => checked ? [...old, item.id] : old.filter((id) => id !== item.id))} />
            <EntityIcon kind="service" icon={item.icon} size={16} strokeWidth={1.75} />
            <strong>{item.name}</strong>{item.description && <small>{item.description}</small>}
            {!entities.targets.has(item.id) && <small>无部署目标</small>}</label>
        ))}
          {!pickMatches.length && <p className="empty">没有匹配的服务。</p>}
        </div>
        </div>
      </Modal>}
      {step === 0 && restoreDraft && onRestore && !restoreDeferred && <Modal title="恢复上次发布清单？" size="compact"
        onClose={() => setRestoreDeferred(true)} footer={<>
          <Button variant="neutral" onClick={() => onRestore(false)}>放弃草稿</Button>
          <Button onClick={() => onRestore(true)}>恢复草稿</Button>
        </>}>
        <p>上次编排包含 {restoreDraft.rows.length} 个服务。正式目标需重新选择，自选 JAR 需重新授权。</p>
      </Modal>}
      {assets === 'templates' && <ReleaseTemplates api={api} composition={{ rows: draft, policy }}
        onLoad={replaceComposition} onClose={() => setAssets(undefined)} />}
      {assets === 'history' && <ReleaseHistoryList api={api} labels={labels} onTask={onTask} onHistory={onHistory}
        onClose={() => setAssets(undefined)} />}
      {assets === 'clear' && <DangerConfirm title="清空发布清单？" action="清空清单"
        onClose={() => setAssets(undefined)} onConfirm={() => {
          replaceComposition({ rows: [], policy: null });
          setAssets(undefined);
        }}><p>将删除当前编排和自动保存的草稿。已执行的任务、清单历史和已保存的模板会保留。</p></DangerConfirm>}
      {modal && modal !== 'add' && <Modal title={modal === 'cancel' ? '取消发布清单？' : '结束发布清单？'}
        onClose={() => setModal(undefined)} footer={<>
          <Button variant="neutral" onClick={() => setModal(undefined)}>返回</Button>
          <Button variant="danger" onClick={() => {
            setModal(undefined);
            void action(() => modal === 'cancel' ? api.cancelRelease() : api.endRelease());
          }}>{modal === 'cancel' ? '确认取消' : '确认结束'}</Button>
        </>}>
        <p>{modal === 'cancel' ? '当前任务会在安全点停下，后续服务不会启动。已完成的结果会保留。'
          : '后续服务不会启动，原任务与待核实现场会保留。'}</p>
      </Modal>}
    </section>
  );
}
