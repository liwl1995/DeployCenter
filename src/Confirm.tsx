import { ConfirmTargets } from './ConfirmTargets';
import { GitBranch, Rocket } from 'lucide-react';
import { useRef, useState } from 'react';
import { storageSize } from './DataSettings';
import { ArtifactInfo } from './ArtifactInfo';
import { ConfirmWarning, confirmationWarnings } from './ConfirmWarning';
import { EntityIcon } from './entity-icons';
import { credentialServers } from './credentials';
import { prototype } from './defaults';
import { HashValue } from './DeployDetails';
import { Button } from './design/ui/button';
import { pendingSchedule, scheduleTimeError, scheduleWindow, type ReleaseSchedule } from './schedules';
import { fmtTime, type Task } from './model';
import { desktop, type Approval } from './platform';
import { confirmProduction, productionNames } from './presentation';
import { Badge, Card, Field, Modal, Switch } from './ui';
import { Disclosure } from './WorkspaceLayout';
import { shortReason } from './compact-list';

const fixture = prototype && !desktop;

export function Confirm({
  task: initial,
  onStart,
  onCopy,
  onClose,
  returnFocus,
  saved = [],
  schedule,
  scheduledAt,
  planId,
  plans = [],
}: {
  schedule?: 'create' | 'reprepare' | 'reschedule' | 'resume';
  planId?: string;
  plans?: ReleaseSchedule[];
  scheduledAt?: number;
  onCopy: (value: string) => void;
  saved?: string[];
  task: Task;
  onStart: (
    t: Task,
    credentials: Record<string, string>,
    approval: Approval,
    scheduledAt?: number,
  ) => void | Promise<void>;
  onClose: () => void;
  returnFocus?: HTMLElement;
}) {
  const [scheduleTime, setScheduleTime] = useState(() => {
    if ((schedule === 'reschedule' || schedule === 'resume') && scheduledAt !== undefined && scheduledAt <= Date.now())
      return '';
    const date = new Date(
      scheduledAt && scheduledAt > Date.now() ? scheduledAt : Date.now() + 3600000,
    );
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [names, setNames] = useState<Record<string, string>>({});
  const [word, setWord] = useState(''),
    [fallback, setFallback] = useState(false),
    [protect, setProtect] = useState(true);
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false),
    [error, setError] = useState('');
  const changingTime = schedule === 'reschedule' || schedule === 'resume';
  const [timeTouched, setTimeTouched] = useState(false);
  const timeInput = useRef<HTMLInputElement>(null);
  const at = new Date(scheduleTime).getTime();
  const timeError = scheduleTimeError(at);
  const conflicts = timeError ? [] : plans.filter((plan) => plan.id !== planId &&
    pendingSchedule(plan) && plan.state !== 'paused' && Math.abs(plan.scheduledAt - at) <= scheduleWindow);
  const servers = credentialServers(initial.targets.map((r) => r.server));
  const production = !initial.dryRun && initial.targets.some((r) => r.target.production),
    degraded =
      !initial.dryRun && initial.targets.some((r) => r.target.hashPolicy === 'size-confirm');
  const needsPassword = (s: (typeof servers)[number]) =>
    !changingTime && s.auth === 'password' &&
    !(desktop && s.credentialMode === 'windows' && saved.includes(s.id));
  const firstPassword = servers.find(needsPassword);
  const title = schedule
    ? { create: '确认定时发布', reprepare: '重新准备发布计划', reschedule: '调整发布时间', resume: '恢复发布计划' }[schedule]
    : initial.dryRun
      ? '确认试运行（远程只读）'
      : initial.operation === 'rollback'
        ? '确认回滚'
        : '确认部署';
  const actions = (
    <>
      {error && (
        <p role="alert" className="warning confirm-error">
          {error}
        </p>
      )}
      <div className="row wrap end">
        <Button
          variant="neutral" size="compact"
          data-autofocus={(!changingTime && !production && !firstPassword && !degraded) || undefined}
          disabled={starting}
          onClick={onClose}
        >
          {changingTime ? '取消' : '返回检查'}
        </Button>
        <Button
          data-confirm
          variant="default" size="compact"
          busy={starting}
          disabled={
            starting ||
            (production && (fixture ? word !== 'DEPLOY' : !confirmProduction(initial, names))) ||
            (degraded && !fallback) ||
            servers.some((s) => needsPassword(s) && !credentials[s.id])
          }
          onClick={async () => {
            if (schedule && scheduleTimeError(at)) {
              setTimeTouched(true);
              timeInput.current?.focus();
              return;
            }
            setStarting(true);
            setError('');
            const task = structuredClone(initial);
            if (task.operation === 'rollback') {
              task.protectCurrent = protect;
              task.targets.forEach((r) => {
                r.backup.enabled = protect;
                r.steps = r.steps.map((s) =>
                  s.key === 'backup'
                    ? { ...s, label: protect ? '备份当前版本并校验' : '回滚前不另存当前版本' }
                    : s,
                );
              });
            }
            try {
              await onStart(
                task,
                credentials,
                {
                  productionWord: word,
                  productionNames: names,
                  allowWeak: fallback,
                  protectCurrent: protect,
                },
                schedule ? at : undefined,
              );
              setCredentials({});
            } catch (e) {
              if (schedule && scheduleTimeError(at)) {
                setTimeTouched(true);
                timeInput.current?.focus();
              } else setError(shortReason(String(e)));
            } finally {
              setStarting(false);
            }
          }}
        >
          <Rocket size={17} />
          {schedule
            ? schedule === 'resume' ? '确认恢复' : changingTime ? '确认改期' : '确认计划'
            : initial.dryRun
              ? '开始试运行'
              : initial.operation === 'rollback'
                ? '回滚'
                : '部署'}
        </Button>
      </div>
    </>
  );
  return (
    <Modal title={title} onClose={onClose} closeDisabled={starting} wide footer={actions} returnFocus={returnFocus}>
      {schedule && (
        <>
          <Field label="发布时间" error={timeTouched ? timeError : undefined}>
            <input
              ref={timeInput}
              aria-label="发布时间"
              type="datetime-local"
              data-autofocus={(changingTime && !production && !degraded) || undefined}
              value={scheduleTime}
              onBlur={() => setTimeTouched(true)}
              onChange={(e) => setScheduleTime(e.target.value)}
            />
          </Field>
          {changingTime && scheduledAt !== undefined && <p className="note">原发布时间 {fmtTime(new Date(scheduledAt).toISOString())}</p>}
          {!timeError && <p className="note">最晚启动 {fmtTime(new Date(at + scheduleWindow).toISOString())} · {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>}
          <p className="note">
            任务占用或远端锁可在 15 分钟启动窗口内等待。退出或休眠错过时间不补发，可手动重新安排。
          </p>
          {conflicts.length > 0 && <div className="warning">
            <p>附近有 {conflicts.length} 个计划，任务会按顺序执行，后续计划可能等待或错过启动窗口。</p>
            <ul>{conflicts.slice(0, 5).map((plan) => <li key={plan.id}>{plan.task.service.name} · {fmtTime(new Date(plan.scheduledAt).toISOString())}</li>)}</ul>
          </div>}
          {!!servers.length && (
            <p className="note">
              {changingTime
                ? '需要登录密码或私钥口令时，使用本机 Windows 已保存的凭据。改期会检查本机凭据能否读取。'
                : '定时发布的密码和私钥口令通过 Windows 加密保存。'}
            </p>
          )}
        </>
      )}
      <div className="confirm-header">
        <h3 className="confirm-target-name"><EntityIcon kind="service" icon={initial.service.icon} size={17} strokeWidth={1.75} />{initial.service.name}</h3>
        <Badge>
          {changingTime ? '复用原计划产物' : initial.dryRun
            ? '试运行 · 不构建、不上传、不修改远端'
            : initial.operation === 'rollback'
              ? '回滚历史备份，不构建'
              : initial.build === 'rebuild'
                ? '重新构建一次'
                : '使用现有 JAR'}
        </Badge>
        <ConfirmWarning warnings={confirmationWarnings(initial)} />
      </div>
      <p className="confirm-brief">
        {initial.targets.length} 个目标 · {initial.artifact.name} ·{' '}
        {initial.failurePolicy === 'stop' ? '失败后停止后续目标' : '失败后继续其他目标'}
      </p>
      {initial.note && <p className="note">本次内容：{initial.note}</p>}
      {initial.operation === 'rollback' && (
        <>
          <Field label="恢复来源">
            <p className="code">{initial.sourceBackup}</p>
          </Field>
          <div className="form-grid">
            <Card title="当前版本 · 最近部署记录">
              {initial.rollbackVersions?.current ? <>
                <p>{fmtTime(initial.rollbackVersions.current.time)} · {storageSize(initial.rollbackVersions.current.size)}</p>
                <HashValue label="SHA-256" value={initial.rollbackVersions.current.hash} onCopy={onCopy} />
                {initial.rollbackVersions.current.note && <p className="note">{initial.rollbackVersions.current.note}</p>}
              </> : <p className="note">没有可对照的当前版本记录。</p>}
            </Card>
            <Card title="恢复版本 · 备份记录">
              <p>{initial.rollbackVersions && fmtTime(initial.rollbackVersions.backupTime) + ' · '}{storageSize(initial.artifact.size)}</p>
              <HashValue label="SHA-256" value={initial.artifact.sha256} onCopy={onCopy} />
              {initial.rollbackVersions?.backupVersion && <p className="note">版本 {initial.rollbackVersions.backupVersion}</p>}
              {initial.rollbackVersions?.backupNote && <p className="note">{initial.rollbackVersions.backupNote}</p>}
            </Card>
          </div>
          <p className={initial.artifact.sha256 ? 'note' : 'warning'}>
            {initial.artifact.sha256
              ? '备份 SHA-256 来自本机记录。执行时将探测远端校验能力并核对文件大小。'
              : '历史备份没有 SHA-256。按目标现有规则，只有远端没有哈希工具且你明确允许按大小校验时，才能继续。'}
          </p>
          <Switch
            label="回滚前保护当前运行版本"
            checked={protect}
            onChange={setProtect}
            description="与恢复来源分开保存，恢复失败时用于保护当前版本"
          />
        </>
      )}
      <ConfirmTargets task={initial} showObservation={!!schedule} />
      {!schedule && <p className="note">
        {fixture
          ? '所有执行均为本地模拟。'
          : initial.dryRun
            ? '本次仅执行只读检查，不上传或修改远程文件。'
            : '确认后将执行真实部署。'}
      </p>}
      {degraded && (
        <label className="check-row warning">
          <input
            type="checkbox"
            className="ui-checkbox"
            data-autofocus={(!production && !firstPassword) || undefined}
            checked={fallback}
            onChange={(e) => setFallback(e.target.checked)}
          />
          确认允许缺少 SHA-256 工具时仅校验字节数（较弱校验）
        </label>
      )}
      {!changingTime && servers.map((s) => (
        <div className="confirm-target mt" key={s.id}>
          <h3>{s.name} · 本次认证</h3>
          <Field
            label={
              (s.auth === 'password' ? '登录密码' : '私钥口令（未加密可留空）') + ' · ' + s.name
            }
            hint={s.credentialMode === 'windows'
              ? fixture ? 'Windows 凭据管理器是正式版能力，模拟时仅使用本次输入。'
                : saved.includes(s.id) ? '留空复用本机加密凭据，输入新值将更新。' : '输入后使用当前 Windows 用户加密保存。'
              : '仅保留在当前任务内存，任务结束清除，不进入配置、日志或导出。'}
          >
            <input
              type="password"
              data-autofocus={(!production && firstPassword?.id === s.id) || undefined}
              autoComplete="off"
              value={credentials[s.id] || ''}
              onChange={(e) => setCredentials((old) => ({ ...old, [s.id]: e.target.value }))}
            />
          </Field>
        </div>
      ))}
      {production && !fixture && (
        <div className="production-confirm">
          <strong>正式环境确认</strong>
          <p>{changingTime ? '逐个输入环境名称，确认改期后的发布目标。' : '逐个输入环境名称，确认本次会修改的位置；回滚也需要同样核对。'}</p>
          {productionNames(initial).map((target) => (
            <Field key={target.id} label={'输入环境名称：' + target.name}>
              <input
                data-autofocus
                value={names[target.id] || ''}
                onChange={(e) => setNames((old) => ({ ...old, [target.id]: e.target.value }))}
                autoComplete="off"
                placeholder={target.name}
              />
            </Field>
          ))}
        </div>
      )}
      {production && fixture && (
        <div className="production-confirm">
          <label className="field">
            <strong>正式环境确认</strong>
            <span>请输入 DEPLOY，确认目标及远程文件。</span>
            <input
              data-autofocus
              value={word}
              onChange={(e) => setWord(e.target.value)}
              autoComplete="off"
              placeholder="DEPLOY"
            />
          </label>
        </div>
      )}
      <Disclosure title={!changingTime && initial.build === 'rebuild' ? '构建、产物与 Git 详情' : '产物与 Git 详情'}>
        {!changingTime && initial.build === 'rebuild' && (
          <Card title="构建配置">
            <dl className="detail-list">
              <dt>构建工具</dt>
              <dd className="path">{initial.buildContext.tool}</dd>
              <dt>完整命令</dt>
              <dd className="path">{initial.buildContext.command}</dd>
              <dt>工作目录</dt>
              <dd className="path">{initial.buildContext.workDir}</dd>
              <dt>JDK</dt>
              <dd>
                {initial.buildContext.jdk} · {initial.buildContext.jdkPath}
              </dd>
              <dt>预期 JAR</dt>
              <dd className="path">{initial.buildContext.jarPath}</dd>
            </dl>
          </Card>
        )}
        <ArtifactInfo value={initial.artifact} />
        {initial.build === 'rebuild' && (
          <p className="note">
            {desktop
              ? '现有文件信息仅供参考；构建完成后将重新校验并生成不可变产物快照。'
              : '上方为当前示例产物；新产物大小、修改时间和哈希将在构建后重新检查。'}
          </p>
        )}
        <p className="branch">
          <GitBranch size={15} />
          {initial.service.git.branch}
          <HashValue label="Git 提交" value={initial.service.git.commit} onCopy={onCopy} />
        </p>
      </Disclosure>
    </Modal>
  );
}
