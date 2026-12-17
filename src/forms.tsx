import { Button } from './design/ui/button';
import { useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { PageTabs } from './design/ui/page-tabs';
import type { DiagnosticResult } from './features';
import { localJar } from './model';
import { ShieldCheck } from 'lucide-react';
import { Field, Switch, Demo, Modal, PathInput, InputWithEnd } from './ui';
import { CredentialPrompt } from './DesktopViews';
import { EntitySelect } from './EntitySelect';
import { serverIdentity } from './ServersWorkspace';
import {
  type Database,
  type Service,
  type Server,
  type Target,
  type Health,
  type Backup,
  remoteJar,
  shellQuote,
} from './model';
import { desktop } from './platform';
import { healthTiming } from './health-timing';
import { prototype } from './defaults';
import { mavenInstallations, mavenPathKey } from './maven';
import { ToastContext, type Notify } from './Toast';
import { useDiscardChanges } from './UnsavedChanges';
import { HealthTimingPreview } from './HealthTimingPreview';
import { ServicePathStatus, useServicePathChecks } from './ServicePathStatus';
import { servicePathDependents, type ServicePathField, type ServicePathIssues } from './service-paths';
import { TargetRuntimeFields } from './TargetRuntimeFields';
type SaveProps<T> = { initial: T; db: Database; onSave: (value: T) => void; onClose: () => void; onDirtyChange?: (changed: boolean) => void };

function sameDraft(a: object, b: object) {
  const encode = (value: object) => JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item);
  return encode(a) === encode(b);
}

const serviceDraft = (service: Service) => ({
  ...service, buildTimeout: service.buildTimeout || 1800, logEncoding: service.logEncoding || 'auto',
});
const serverDraft = (server: Server) => ({ ...server, sshConfigFile: server.sshConfigFile || '' });
const targetDraft = (target: Target) => ({
  ...target,
  commandTimeout: target.commandTimeout || 120,
  stabilitySeconds: target.stabilitySeconds || 5,
  appLogPath: target.appLogPath || '',
  observation: target.observation ?? { enabled: false, duration: 60 },
  health: { ...target.health, location: target.health.location || 'remote' },
  backup: { ...target.backup, keepLast: target.backup.keepLast ?? 0 },
});
const Submit = ({ onClose, children, saving, className = 'modal-actions' }: {
  onClose: () => void;
  children?: ReactNode;
  saving?: boolean;
  className?: string;
}) => (
  <footer className={className}>
    <Button type="button" variant="neutral" size="compact" onClick={onClose}>
      取消
    </Button>
    {children}
    <Button variant="default" size="compact" type="submit" busy={saving}>
      保存配置
    </Button>
  </footer>
);
function relativeProjectDirectory(root: string, directory: string) {
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const project = normalize(root);
  const selected = normalize(directory);
  if (!project) return directory;
  if (selected.toLowerCase() === project.toLowerCase()) return '.';
  return selected.toLowerCase().startsWith(project.toLowerCase() + '/')
    ? selected.slice(project.length + 1).replace(/\//g, '\\')
    : directory;
}

const buildDirectoryLabels = { root: '项目根目录', workDir: '构建工作目录' } as const;
function invalidBuildDirectory(issues: ServicePathIssues) {
  if (issues.root?.status === 'error') return 'root';
  if (issues.workDir?.status === 'error') return 'workDir';
}

function buildVerificationMessage(reason: string) {
  const detail = reason.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '');
  if (/\b(?:ENOENT|ENOTDIR)\b/.test(detail)) return '找不到构建所需的目录或程序，请检查项目目录、JDK 和 Maven 配置。';
  if (/\b(?:EACCES|EPERM)\b/.test(detail)) return '无法访问构建所需的目录或程序，请检查本机权限。';
  const firstLine = detail.trim().split(/\r?\n/, 1)[0];
  return /[\u3400-\u9fff]/.test(firstLine) ? firstLine : '请检查项目目录、JDK 和 Maven 配置。';
}

export function ServiceForm({ initial, db, onSave, onClose, onDirtyChange, onNotify, inDialog = false, draft,
  onDraftChange, scrollRef }: SaveProps<Service> & {
  onNotify: Notify;
  inDialog?: boolean;
  draft?: Partial<Service>;
  onDraftChange?: (change: (previous?: Partial<Service>) => Partial<Service>) => void;
  scrollRef?: Ref<HTMLDivElement>;
}) {
  const [local, setLocal] = useState(() => structuredClone(initial));
  const controlled = !!onDraftChange;
  const v = useMemo(() => controlled ? { ...initial, ...draft } : local, [controlled, initial, draft, local]);
  const changed = !sameDraft(serviceDraft(initial), serviceDraft(v));
  useLayoutEffect(() => onDirtyChange?.(changed), [changed, onDirtyChange]);
  const discard = useDiscardChanges(!inDialog && changed, onClose);
  const set = (change: (previous: Service) => Service) => {
    if (!onDraftChange) {
      setLocal(change);
      return;
    }
    // 草稿只覆盖用户编辑过的字段，后台刷新仍可更新 Git 信息和图标。
    onDraftChange((previous) => Object.fromEntries(Object.entries(change({ ...initial, ...previous }))
      .filter(([key, value]) => !Object.is(value, initial[key as keyof Service]))));
  };
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const revision = useRef(0);
  const paths = useServicePathChecks(v);
  const timeout = v.buildTimeout || 1800;
  const errors = {
    name: !v.name.trim() && '请输入服务名称',
    code: !v.code.trim() && '请输入服务标识',
    root: !v.root.trim() && '请填写项目根目录',
    workDir: !v.workDir.trim() && '请填写构建工作目录',
    buildTimeout: desktop && (!Number.isInteger(timeout) || timeout < 30 || timeout > 86400) && '构建超时应为 30–86400 秒的整数',
    args: !v.args.trim() && '请输入构建参数',
    jarDir: !v.jarDir.trim() && '请填写产物目录',
    jarName: !v.jarName.trim() ? '请输入本地 JAR 文件名'
      : !/^[^/\\]+\.jar$/.test(v.jarName) && '请输入以 .jar 结尾的文件名，不含目录',
  };
  const fieldError = (key: keyof typeof errors) => submitted && errors[key] || undefined;
  const pathError = (key: ServicePathField) => {
    const result = paths.current(key)?.result;
    return fieldError(key) || (result?.status === 'error' ? result.message : undefined);
  };
  const existing = db.services.some((service) => service.id === initial.id);
  const checkOpeningPaths = useEffectEvent(() => { void paths.check(); });
  useEffect(() => { if (existing) checkOpeningPaths(); }, [existing, initial.id]);
  const update = (key: keyof Service, value: string) => set((old) => ({ ...old, [key]: value }));
  const mavens = mavenInstallations(db);
  const maven = v.mavenPath ? mavenPathKey(v.mavenPath) : '';
  useLayoutEffect(() => () => { revision.current++; }, [v, db.jdks]);
  const pathControl = (field: ServicePathField, label: string) => {
    const result = paths.current(field)?.result;
    return {
      end: desktop ? <ServicePathStatus label={label} result={result} /> : undefined,
      'aria-invalid': result?.status === 'error' || undefined,
      onBlur: () => {
        if (!paths.current(field)) void paths.check(servicePathDependents[field]);
      },
    };
  };
  const pickPath = (field: 'root' | 'workDir' | 'jarDir', path: string) => {
    const value = field === 'root' ? path : relativeProjectDirectory(v.root, path);
    update(field, value);
    void paths.check(servicePathDependents[field], { ...v, [field]: value });
  };
  function checkBuildDirectories(issues: ServicePathIssues | undefined, title: string) {
    if (!issues) {
      onNotify('error', title, '无法检查本机目录，请重试。');
      return false;
    }
    const field = invalidBuildDirectory(issues);
    if (!field) return true;
    const label = buildDirectoryLabels[field];
    form.current?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.focus();
    return false;
  }
  async function verify() {
    if (!desktop || probing || saving) return;
    const current = revision.current;
    setProbing(true);
    let failure: string | undefined;
    try {
      const issues = await paths.check();
      if (current !== revision.current || !checkBuildDirectories(issues, '构建配置验证失败')) return;
      const result = await desktop.toolInfo(v.id, v);
      if (!result.available) failure = result.reason || '';
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      setProbing(false);
    }
    if (current !== revision.current) return;
    if (failure === undefined) onNotify('success', '构建配置验证通过');
    else onNotify('error', '构建配置验证失败', buildVerificationMessage(failure));
  }
  return (<>
    <form
      ref={form}
      noValidate
      className={inDialog ? 'modal-form' : 'service-build-form'}
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving) return;
        setSubmitted(true);
        if (Object.values(errors).some(Boolean)) {
          focusInvalid(form.current);
          return;
        }
        if (desktop) {
          const current = revision.current;
          setSaving(true);
          const issues = await paths.check();
          if (!form.current?.isConnected) return;
          setSaving(false);
          if (current !== revision.current || !checkBuildDirectories(issues, '无法保存服务配置')) return;
        }
        onSave(v);
      }}
    >
      <div className={inDialog ? 'modal-form-scroll' : 'service-workspace-scroll'} ref={scrollRef}>
      <div className="form-grid">
        <Field label="服务名称" error={fieldError('name')}>
          <input required value={v.name} onChange={(e) => update('name', e.target.value)} />
        </Field>
        <Field label="服务标识" error={fieldError('code')}>
          <input required value={v.code} onChange={(e) => update('code', e.target.value)} />
        </Field>
        <Field label="备注" wide>
          <input value={v.description} onChange={(e) => update('description', e.target.value)} />
        </Field>
        <Field label="项目根目录" wide error={pathError('root')}>
          <PathInput
            label="项目根目录"
            kind="directory"
            required
            value={v.root}
            onChange={(value) => update('root', value)}
            onPick={(value) => pickPath('root', value)}
            {...pathControl('root', '项目根目录')}
          />
        </Field>
        <Field label="构建工作目录" error={pathError('workDir')} hint="相对路径以项目根目录解析">
          <PathInput label="构建工作目录" kind="directory" required value={v.workDir} defaultPath={v.root}
            onChange={(value) => update('workDir', value)}
            onPick={(value) => pickPath('workDir', value)}
            {...pathControl('workDir', '构建工作目录')}
            onError={(reason) => onNotify('error', '无法浏览构建工作目录', String(reason))} />
        </Field>
        <Field label="构建 JDK">
          <select value={v.jdk} onChange={(e) => update('jdk', e.target.value)}>
            <option value="">请选择</option>
            {db.jdks.map((j) => (
              <option key={j.name}>{j.name}</option>
            ))}
          </select>
        </Field>
        <Field label="构建工具">
          <select value={v.tool} onChange={(event) => {
            const tool = event.target.value as Service['tool'];
            set((old) => ({ ...old, tool, useDefaultMaven: undefined }));
          }}>
            <option value="wrapper">项目 Maven Wrapper</option>
            <option value="maven">本地 Maven</option>
            <option value="auto">自动（Wrapper 优先）</option>
          </select>
        </Field>
        {v.tool !== 'wrapper' && <Field label="本机 Maven" hint={v.tool === 'auto' ? '项目没有 Wrapper 时使用。' : undefined}>
          <select value={maven} onChange={(event) => {
            const selection = event.target.value;
            const entry = mavens.find((item) => mavenPathKey(item.path) === selection);
            update('mavenPath', entry?.path ?? '');
          }}>
            <option value="">系统 PATH</option>
            {v.mavenPath && !mavens.some((item) => mavenPathKey(item.path) === mavenPathKey(v.mavenPath)) &&
              <option value={mavenPathKey(v.mavenPath)}>{v.mavenPath}</option>}
            {mavens.map((item) => <option key={item.path} value={mavenPathKey(item.path)} title={item.path}>{item.name}</option>)}
          </select>
        </Field>}
        {desktop && (
          <>
            <Field label="构建超时（秒）" error={fieldError('buildTimeout')}>
              <input
                type="number"
                min="30"
                max="86400"
                value={timeout}
                onChange={(e) => set((old) => ({ ...old, buildTimeout: Number(e.target.value) }))}
              />
            </Field>
            <Field label="构建日志编码">
              <select
                value={v.logEncoding || 'auto'}
                onChange={(e) =>
                  set((old) => ({ ...old, logEncoding: e.target.value as Service['logEncoding'] }))
                }
              >
                <option value="auto">自动识别 UTF-8 / GBK</option>
                <option value="utf8">UTF-8</option>
                <option value="gb18030">GBK / GB18030</option>
              </select>
            </Field>
          </>
        )}
        <Field label="构建参数" wide error={fieldError('args')}>
          <input required value={v.args} onChange={(e) => update('args', e.target.value)} />
        </Field>
        <Field label="Maven Profiles" hint="多个 Profile 用逗号分隔">
          <input
            value={v.profiles}
            placeholder="test,release"
            onChange={(e) => update('profiles', e.target.value)}
          />
        </Field>
        <Field label="产物目录" error={pathError('jarDir')}>
          <PathInput label="产物目录" kind="directory" required value={v.jarDir} defaultPath={v.root} placeholder="例如 target"
            onChange={(value) => update('jarDir', value)}
            onPick={(value) => pickPath('jarDir', value)}
            {...pathControl('jarDir', '产物目录')}
            onError={(reason) => onNotify('error', '无法浏览产物目录', String(reason))} />
        </Field>
        <Field label="本地 JAR 文件名" error={pathError('jarName')} hint="各部署目标可配置不同的远程文件名">
          <InputWithEnd
            required
            pattern="[^/\\]+\.jar"
            value={v.jarName}
            placeholder="例如 example-app.jar"
            onChange={(e) => update('jarName', e.target.value)}
            {...pathControl('jarName', '本地 JAR 文件名')}
          />
        </Field>
      </div>
      {!desktop && v.root && v.jarDir && v.jarName && <p className="note path">本地 JAR · {localJar(v)}</p>}
      <p className="note">
        <ShieldCheck size={16} /> JAVA_HOME 和 PATH 只作用于本次构建进程，不修改系统环境变量。
      </p>
      </div>
      <Submit onClose={inDialog ? onClose : discard.requestClose} saving={saving} className={inDialog ? undefined : 'deployment-footer service-build-actions'}>
        {desktop && <Button type="button" variant="neutral" size="compact" busy={probing}
          onClick={() => void verify()}>验证</Button>}
      </Submit>
    </form>
    {discard.confirmation}
    </>
  );
}
function focusInvalid(container: HTMLElement | null) {
  // 等页签切换、折叠区展开和错误描述渲染完成后再定位。
  requestAnimationFrame(() => container?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

export function ServerForm({
  initial,
  db,
  onSave,
  onClose,
  onDirtyChange,
  encryptionAvailable = true,
  saved = [],
  onTestResult,
}: SaveProps<Server> & {
  encryptionAvailable?: boolean;
  saved?: string[];
  onTestResult?: (server: Server, result: DiagnosticResult) => void;
}) {
  const notify = useContext(ToastContext);
  const [v, set] = useState(structuredClone(initial));
  const changed = !sameDraft(serverDraft(initial), serverDraft(v));
  useLayoutEffect(() => onDirtyChange?.(changed), [changed, onDirtyChange]);
  const [candidate, setCandidate] = useState<{ hosts: string[]; warnings: string[] }>({
    hosts: [],
    warnings: [],
  });
  const [testing, setTesting] = useState(false);
  const [prompt, setPrompt] = useState(false);
  const [failedIdentity, setFailedIdentity] = useState('');
  const listId = useId();
  const testRevision = useRef(0);
  useEffect(() => () => { testRevision.current++; }, [v]);
  const form = useRef<HTMLFormElement>(null);
  const [attempted, setAttempted] = useState(false);
  const alias = v.auth === 'alias';
  const errors = {
    name: !v.name.trim() && '请输入服务器名称',
    alias: alias && !v.alias.trim() && '请输入 SSH 别名',
    host: !alias && !v.host.trim() && '请输入 IP 地址或域名',
    port: !alias && (!Number.isInteger(v.port) || v.port < 1 || v.port > 65535) && '请输入 1–65535 的整数',
    user: !alias && !v.user.trim() && '请输入登录用户名',
    keyPath: v.auth === 'key' && !v.keyPath.trim() && '请选择或填写 SSH 私钥路径',
  };
  const fieldError = (key: keyof typeof errors) => attempted && errors[key] || undefined;
  const validate = () => {
    setAttempted(true);
    if (!Object.values(errors).some(Boolean)) return true;
    focusInvalid(form.current);
    return false;
  };
  const stored = db.servers.find((server) => server.id === v.id);
  const canReuse = v.credentialMode === 'windows' && saved.includes(v.id) &&
    !!stored && serverIdentity(stored) === serverIdentity(v);
  useEffect(() => {
    if (!desktop || v.auth !== 'alias') return;
    let alive = true;
    void desktop
      .sshAliases(v.sshConfigFile || undefined)
      .then((value) => {
        if (alive) setCandidate(value);
      })
      .catch(() => {
        if (alive)
          setCandidate({ hosts: [], warnings: ['无法读取候选列表，可继续手动输入别名。'] });
      });
    return () => {
      alive = false;
    };
  }, [v.auth, v.sshConfigFile]);
  const test = async (credential?: string) => {
    const current = testRevision.current;
    setTesting(true);
    try {
      const result = await desktop!.testDraft(v, credential);
      if (current !== testRevision.current) return;
      onTestResult?.(v, result);
      setFailedIdentity('');
      if (result.ok) notify('success', '连接验证通过');
      else notify('error', '连接验证失败', 'SSH 已连接，服务器未通过只读检查，请核对远端环境。');
    } catch (e) {
      if (current !== testRevision.current) return;
      if (canReuse && !credential) setFailedIdentity(serverIdentity(v));
      notify('error', '连接验证失败', String(e));
    } finally {
      setTesting(false);
    }
  };
  const update = (key: keyof Server, value: string | number) =>
    set((old) => ({ ...old, [key]: value }));
  return (
    <>
    <form
      ref={form}
      noValidate
      className="modal-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (validate()) onSave(v);
      }}
    >
      <div className="modal-form-scroll">
      <div className="form-grid">
        <Field label="服务器名称" error={fieldError('name')} wide>
          <input required value={v.name} onChange={(e) => update('name', e.target.value)} placeholder="例如 示例服务器" />
        </Field>
        <Field label="认证方式" wide>
          <select value={v.auth} onChange={(e) => update('auth', e.target.value)}>
            <option value="alias">SSH 别名</option>
            <option value="password">用户名 + 密码</option>
            <option value="key">SSH 私钥</option>
          </select>
        </Field>
        {v.auth === 'alias' ? (
          <>
            <Field
              label="SSH 别名" error={fieldError('alias')}
              wide
            >
              <input
                required
                list={listId}
                value={v.alias}
                placeholder="例如 example-host"
                onChange={(e) => update('alias', e.target.value)}
              />
            </Field>
            <datalist id={listId}>
              {candidate.hosts.map((host) => (
                <option key={host} value={host} />
              ))}
            </datalist>
            {candidate.warnings.map((warning) => (
              <p className="note wide" key={warning}>
                {warning}
              </p>
            ))}
            {desktop && (
              <Field
                label="SSH 配置文件（可选）"
                hint="留空使用当前 Windows 用户的默认 SSH 配置。"
                wide
              >
                <PathInput
                  label="SSH 配置文件（可选）"
                  kind="ssh-config"
                  value={v.sshConfigFile || ''}
                  onChange={(value) => update('sshConfigFile', value)}
                  onError={(reason) => notify('error', '无法浏览 SSH 配置文件', String(reason))}
                />
              </Field>
            )}
          </>
        ) : (
          <>
            <Field label="IP 地址或域名" error={fieldError('host')}>
              <input required value={v.host} onChange={(e) => update('host', e.target.value)} placeholder="例如 192.0.2.10" />
            </Field>
            <Field label="SSH 端口" error={fieldError('port')}>
              <input
                required
                type="number"
                min="1"
                max="65535"
                value={v.port}
                onChange={(e) => update('port', +e.target.value)}
              />
            </Field>
            <Field label="登录用户名" error={fieldError('user')} wide>
              <input required value={v.user} onChange={(e) => update('user', e.target.value)} placeholder="例如 deploy-user" />
            </Field>
            {v.auth === 'key' && (
              <Field label="SSH 私钥路径" error={fieldError('keyPath')} wide>
                <PathInput
                  label="SSH 私钥路径"
                  kind="key"
                  required
                  value={v.keyPath}
                  onChange={(value) => update('keyPath', value)}
                />
              </Field>
            )}
            <Field label="凭据保存方式" wide>
              <select
                value={v.credentialMode}
                onChange={(e) => update('credentialMode', e.target.value)}
              >
                <option value="ask">每次部署时询问</option>
                <option value="windows" disabled={desktop && !encryptionAvailable}>
                  {desktop
                    ? '使用 Windows 加密保存到本机'
                    : '保存到 Windows 凭据管理器（正式版实现）'}
                </option>
              </select>
            </Field>
            <p className="note wide">
              {v.credentialMode === 'windows'
                ? prototype && !desktop
                  ? 'Windows 凭据管理器是正式版能力；原型仍在部署确认时询问，不保存口令。'
                  : '使用当前 Windows 用户的 DPAPI 加密；下次部署可复用。加密不可用时将阻止保存。'
                : '部署确认时按服务器询问密码或私钥口令，仅保留在任务内存。'}
            </p>
          </>
        )}
        <Field label="备注" wide>
          <textarea value={v.note} onChange={(e) => update('note', e.target.value)} />
        </Field>
      </div>
      <p className="note">
        <ShieldCheck size={16} /> 密码和密钥走 SSH 库，别名走系统
        OpenSSH。保存的口令不会进入导出文件。
      </p>
      </div>
      <Submit onClose={onClose}>
        {desktop && <Button type="button" variant="neutral" size="compact" busy={testing} onClick={() => {
          if (!validate()) return;
          if (v.auth === 'alias' || (canReuse && failedIdentity !== serverIdentity(v))) void test();
          else setPrompt(true);
        }}>验证</Button>}
      </Submit>
    </form>
    {prompt && <Modal title="验证服务器连接" onClose={() => setPrompt(false)}>
      <CredentialPrompt servers={[v]} saved={[]} label="验证" temporary onSubmit={async (values) => {
        setPrompt(false);
        await test(values[v.id]);
      }} />
    </Modal>}
    </>
  );
}
export function BackupFields({
  keepError,
  templateError,
  value,
  onChange,
}: {
  keepError?: string;
  templateError?: string;
  value: Backup;
  onChange: (v: Backup) => void;
}) {
  return (
    <>
      <Switch
        label="备份旧 JAR"
        checked={value.enabled}
        onChange={(enabled) => onChange({ ...value, enabled })}
      />
      {value.enabled && (
        <>
          <div className="form-grid">
            <Field label="备份目录" hint="相对路径以远程部署目录解析">
              <input
                value={value.directory}
                onChange={(e) => onChange({ ...value, directory: e.target.value })}
              />
            </Field>
            <Field
              label="建议保留备份数量"
              error={keepError}
              hint="0 为不建议清理；仅预选较旧备份，远程删除仍须预览并确认"
            >
              <input
                type="number"
                min="0"
                max="10000"
                value={value.keepLast ?? 0}
                onChange={(e) => onChange({ ...value, keepLast: Number(e.target.value) })}
              />
            </Field>
            <Field label="备份命名模板" error={templateError} hint="支持 {name}、{yyyyMMdd-HHmmss}、{task}">
              <input
                required
                value={value.template}
                onChange={(e) => onChange({ ...value, template: e.target.value })}
              />
            </Field>
          </div>
        </>
      )}
    </>
  );
}
const targetTabs = ['基本信息', '运行方式', '健康检查', '备份与安全'] as const;
const jarFileName = /^[^/\\\x00-\x1f\x7f]+\.jar$/;

export function TargetForm({ initial, db, onSave, onClose, onDirtyChange, initialTab }: SaveProps<Target> & { initialTab?: "健康检查" }) {
  const notify = useContext(ToastContext);
  const [baseline] = useState(() => ({
    ...structuredClone(initial),
    health: {
      ...initial.health,
      startDelay: initial.health.startDelay ?? 0,
      maxWait: healthTiming(initial.health).window,
    },
  }));
  const [v, set] = useState(baseline);
  const changed = !sameDraft(targetDraft(baseline), targetDraft(v));
  useLayoutEffect(() => onDirtyChange?.(changed), [changed, onDirtyChange]);
  const [tab, setTab] = useState<(typeof targetTabs)[number]>(initialTab ?? targetTabs[0]);
  const [checked, setChecked] = useState<readonly (typeof targetTabs)[number][]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const tabId = useId();
  const formScroll = useRef<HTMLDivElement>(null);
  const logObservation = useRef<HTMLDetailsElement>(null);
  const step = targetTabs.indexOf(tab);
  const lastStep = step === targetTabs.length - 1;
  const previousTab = useRef(tab);
  useLayoutEffect(() => {
    // 切换后当前步骤才解除禁用，首次打开时仍由弹窗管理焦点。
    if (previousTab.current !== tab) document.getElementById(tabId + '-' + tab)?.focus();
    previousTab.current = tab;
  }, [tab, tabId]);
  const showTab = (next: (typeof targetTabs)[number]) => {
    if (next === tab) return;
    formScroll.current?.scrollTo?.(0, 0);
    setTab(next);
  };
  const update = <K extends keyof Target>(key: K, value: Target[K]) => {
    set((old) => ({ ...old, [key]: value }));
  };
  function generateCommand(action: 'stop' | 'start') {
    if (!jarFileName.test(v.fileName) || v.fileName !== v.fileName.trim()) {
      notify('warning', '请先填写有效的远程 JAR 文件名');
      return;
    }
    const executable = './' + v.fileName;
    update(action, (/^[a-zA-Z0-9._-]+$/.test(v.fileName) ? executable : shellQuote(executable)) + ' ' + action);
  }
  const health = <K extends keyof Health>(key: K, value: Health[K]) =>
    update('health', { ...v.health, [key]: value });
  const canChooseHealthLocation = !!desktop && (v.health.type === 'http' || v.health.type === 'tcp');
  const docker = v.mode === 'docker';
  const h = v.health;
  const enabled = h.type !== 'none';
  const outside = (n: number, min: number, max = Infinity) => !Number.isInteger(n) || n < min || n > max;
  const invalidDelay = outside(h.startDelay ?? 0, 0, 3600);
  const invalidWindow = outside(h.maxWait ?? 1, 1, 3600);
  const invalidLog = !!v.appLogPath && (!v.appLogPath.startsWith('/') || /[\r\n\0]/.test(v.appLogPath));
  const errors = {
    基本信息: {
      name: !v.name.trim() && '请输入环境名称',
      serverId: !v.serverId && '请选择关联服务器',
      directory: !v.directory.startsWith('/') && '请输入以 / 开头的远程目录',
      fileName: (!v.fileName.endsWith('.jar') || /[/\\\x00\r\n]/.test(v.fileName)) && '请输入以 .jar 结尾的文件名，不含目录',
    },
    运行方式: {
      start: !docker && !v.start.trim() && !v.restart.trim() && '请填写启动命令或替代重启命令',
      container: docker && !v.container.trim() && '请输入容器名称',
      containerJar: docker && !v.containerJar.startsWith('/') && '请输入以 / 开头的容器内 JAR 路径',
      stability: !!desktop && docker && outside(v.stabilitySeconds ?? 5, 1, 300) && '请输入 1–300 秒的整数',
      timeout: !!desktop && outside(v.commandTimeout ?? 120, 5, 3600) && '请输入 5–3600 秒的整数',
    },
    健康检查: {
      type: enabled && outside(h.retries, 1) ? '健康检查重试次数无效，请核对配置'
        : !enabled && (invalidDelay || invalidWindow) && '请切换检查方式并修正等待时间',
      value: enabled && !h.value.trim() && (h.type === 'command' ? '请输入检查命令' : '请输入检查地址'),
      delay: enabled && invalidDelay && '请输入 0–3600 的整数',
      timeout: enabled && outside(h.timeout, 1) && '请输入正整数',
      window: enabled && invalidWindow && '请输入 1–3600 的整数',
      interval: enabled && outside(h.interval, 1) && '请输入正整数',
      log: (invalidLog || (!docker && v.observation?.enabled && !v.appLogPath)) && '请填写有效的应用日志绝对路径',
      duration: !!v.observation && outside(v.observation.duration, 10, 3600) && '请输入 10–3600 秒的整数',
    },
    备份与安全: {
      keep: v.backup.enabled && outside(v.backup.keepLast ?? 0, 0, 10000) && '请输入 0–10000 的整数',
      template: v.backup.enabled && !v.backup.template.trim() && '请输入备份命名模板',
    },
  };
  const fieldError = <T extends keyof typeof errors>(page: T, key: keyof typeof errors[T]) => {
    const message = errors[page][key];
    return checked.includes(page) && typeof message === 'string' ? message : undefined;
  };
  const validate = (pages: readonly (keyof typeof errors)[]) => {
    setChecked((previous) => [...new Set([...previous, ...pages])]);
    const first = pages.find((page) => Object.values(errors[page]).some(Boolean));
    if (!first) return true;
    showTab(first);
    if (first === '运行方式' && (errors.运行方式.timeout || errors.运行方式.stability)) setAdvancedOpen(true);
    if (first === '健康检查' && errors.健康检查.duration && logObservation.current) logObservation.current.open = true;
    focusInvalid(document.getElementById(tabId + '-panel-' + first));
    return false;
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!lastStep || !validate(targetTabs)) return;
    // 两种方式可在编辑时来回查看，保存时仅写入所选方式的变更。
    const unchangedMode = v.mode === baseline.mode;
    onSave(v.mode === 'jar' ? {
      ...v, container: unchangedMode ? baseline.container : '', containerJar: unchangedMode ? baseline.containerJar : '',
      mount: baseline.mount, stabilitySeconds: baseline.stabilitySeconds,
    } : {
      ...v, stop: unchangedMode ? baseline.stop : '', start: unchangedMode ? baseline.start : '',
      restart: unchangedMode ? baseline.restart : '', chmod: unchangedMode && baseline.chmod, stopFailure: baseline.stopFailure,
    });
  };
  return (
    <form className="modal-form" noValidate onSubmit={submit}>
      <PageTabs
        aria-label="部署目标配置"
        className="modal-form-tabs"
        items={targetTabs.map((value) => ({ value, label: value, disabled: value !== tab }))}
        value={tab}
        onValueChange={() => {}}
        idPrefix={tabId}
        controls={(value) => tabId + '-panel-' + value}
      />
      <div className="modal-form-scroll" ref={formScroll}>
      <div className="form-grid" role="tabpanel" id={tabId + '-panel-基本信息'} aria-labelledby={tabId + '-基本信息'} hidden={tab !== '基本信息'}>
        <Field label="关联服务">
          <EntitySelect kind="service" value={v.serviceId} onValueChange={(value) => update('serviceId', value)}
            options={db.services.map((s) => ({ value: s.id, label: s.name, icon: s.icon }))} />
        </Field>
        <Field label="环境名称" error={fieldError('基本信息', 'name')}>
          <input value={v.name} onChange={(e) => update('name', e.target.value)} placeholder="例如 测试环境" />
        </Field>
        <Field label="关联服务器" error={fieldError('基本信息', 'serverId')} hint="同一台服务器可被多个服务复用" wide>
          <EntitySelect kind="server" value={v.serverId} onValueChange={(value) => update('serverId', value)}
            empty={v.serverId ? undefined : { value: '', label: '请选择服务器' }}
            options={db.servers.map((s) => ({ value: s.id, label: s.name, icon: s.icon }))} />
        </Field>
        <Field label="远程 JAR 目录" error={fieldError('基本信息', 'directory')}>
          <input
            value={v.directory}
            onChange={(e) => update('directory', e.target.value)}
            placeholder="例如 /opt/example-app"
          />
        </Field>
        <Field label="远程 JAR 文件名" error={fieldError('基本信息', 'fileName')} hint="独立于本地文件名">
          <input value={v.fileName} onChange={(e) => update('fileName', e.target.value)} placeholder="例如 example-app.jar" />
        </Field>
        <div className="wide">
          <Switch
            label="正式环境"
            description="每次部署和回滚都必须核对并输入本次正式环境名称，永不自动勾选"
            checked={v.production}
            onChange={(x) => update('production', x)}
          />
        </div>
        {v.directory && v.fileName && <p className="code wide">{remoteJar(v)}</p>}
      </div>
      <div role="tabpanel" id={tabId + '-panel-运行方式'} aria-labelledby={tabId + '-运行方式'} hidden={tab !== '运行方式'}>
        <TargetRuntimeFields error={(key) => fieldError('运行方式', key)} value={v} update={update} generateCommand={generateCommand}
          advancedOpen={advancedOpen} onAdvancedOpen={setAdvancedOpen} />
      </div>
      <div role="tabpanel" id={tabId + '-panel-健康检查'} aria-labelledby={tabId + '-健康检查'} hidden={tab !== '健康检查'}>
        <div className="form-grid">
          <Field label="检查方式" error={fieldError('健康检查', 'type')} wide={!canChooseHealthLocation}>
            <select
              value={v.health.type}
              onChange={(e) => health('type', e.target.value as Health['type'])}
            >
              <option value="none">不配置（只确认启动，健康未验证）</option>
              <option value="http">HTTP</option>
              <option value="tcp">TCP 端口</option>
              <option value="command">自定义远程命令</option>
            </select>
          </Field>
          {canChooseHealthLocation && (
            <Field label="检查位置">
              <select
                value={v.health.location || 'remote'}
                onChange={(e) => health('location', e.target.value as 'local' | 'remote')}
              >
                <option value="remote">在服务器上通过 SSH 检查</option>
                <option value="local">从本机检查</option>
              </select>
            </Field>
          )}
          {v.health.type !== 'none' && (
            <>
              <Field error={fieldError('健康检查', 'value')}
                label={
                  v.health.type === 'http'
                    ? 'HTTP 健康地址'
                    : v.health.type === 'tcp'
                      ? 'TCP 地址（host:port）'
                      : '检查命令（退出码 0 为通过）'
                }
                hint={v.health.type === 'http' ? '发送 GET 请求，仅 HTTP 2xx 通过。请选择支持 GET 的健康检查接口。' : undefined}
                wide
              >
                <input value={v.health.value} onChange={(e) => health('value', e.target.value)} />
              </Field>
              <div className="health-timing-fields wide">
                <Field label="启动等待（秒）" error={fieldError('健康检查', 'delay')}>
                  <input type="number" min="0" max="3600" value={v.health.startDelay}
                    onChange={(e) => health('startDelay', +e.target.value)} />
                </Field>
                <Field label="单次超时（秒）" error={fieldError('健康检查', 'timeout')}>
                  <input type="number" min="1" value={v.health.timeout}
                    onChange={(e) => health('timeout', +e.target.value)} />
                </Field>
                <Field label="最长等待窗口（秒）" error={fieldError('健康检查', 'window')}>
                  <input type="number" min="1" max="3600" value={v.health.maxWait}
                    onChange={(e) => health('maxWait', +e.target.value)} />
                </Field>
                <Field label="重试间隔（秒）" error={fieldError('健康检查', 'interval')}>
                  <input type="number" min="1" value={v.health.interval}
                    onChange={(e) => health('interval', +e.target.value)} />
                </Field>
              </div>
            </>
          )}
        </div>
        {v.health.type !== 'none' && (
          <>
            <HealthTimingPreview health={v.health} />
            <p className="note">有可用备份时，可在任务详情发起回滚并确认。</p>
          </>
        )}
        <p className="note">
          {desktop
            ? 'HTTP/TCP 按所选位置执行，自定义命令在服务器上执行；未配置时标记健康未验证。'
            : '从目标服务器执行。未配置健康检查时，任务结果会明确标记「健康未验证」。'}
        </p>
        {desktop && (v.mode === 'jar' || invalidLog) && (
          <Field
            label="应用日志绝对路径" error={fieldError('健康检查', 'log')}
            hint="填写 SSH 用户可读取的日志文件，例如 /var/log/service/application.log。服务工作台的日志页和部署后观察使用同一路径。"
          >
            <input
              value={v.appLogPath || ''}
              onChange={(e) => update('appLogPath', e.target.value)}
              placeholder="/var/log/service/application.log"
            />
          </Field>
        )}
        {desktop && (
          <details className="mt" ref={logObservation}>
            <summary>部署后日志观察</summary>
            <Switch
              label="健康未验证时自动观察日志"
              checked={v.observation?.enabled || false}
              onChange={(enabled) =>
                update('observation', { enabled, duration: v.observation?.duration || 60 })
              }
              description="部署完成后跟随应用或容器日志，不影响部署结果。本次部署中可以临时覆盖。"
            />
            <Field label="默认观察时间（秒）" error={fieldError('健康检查', 'duration')} hint="10–3600 秒；到时或关闭日志窗口即停止连接。">
              <input
                type="number"
                min="10"
                max="3600"
                value={v.observation?.duration ?? 60}
                onChange={(e) =>
                  update('observation', {
                    enabled: v.observation?.enabled || false,
                    duration: Number(e.target.value),
                  })
                }
              />
            </Field>
          </details>
        )}
      </div>
      <div role="tabpanel" id={tabId + '-panel-备份与安全'} aria-labelledby={tabId + '-备份与安全'} hidden={tab !== '备份与安全'}>
        <BackupFields value={v.backup} onChange={(x) => update('backup', x)}
          keepError={fieldError('备份与安全', 'keep')} templateError={fieldError('备份与安全', 'template')} />
        <hr />
        <Field label="远程校验策略">
          <select
            value={v.hashPolicy}
            onChange={(e) => update('hashPolicy', e.target.value as Target['hashPolicy'])}
          >
            <option value="required">必须 SHA-256，不满足则终止</option>
            <option value="size-confirm">无哈希工具时允许字节数（部署时额外确认）</option>
          </select>
        </Field>
        <Switch
          label="允许创建不存在的远程目录"
          description="默认关闭；开启后会在部署确认中明确列出"
          checked={v.createDirectory}
          onChange={(x) => update('createDirectory', x)}
        />
        {prototype && db.settings.demoMode && (
          <Demo>
            {' '}
            <Switch
              label="模拟首次部署（无旧 JAR）"
              checked={!v.hasOldJar}
              onChange={(x) => update('hasOldJar', !x)}
            />
          </Demo>
        )}
      </div>
      </div>
      <footer className="modal-actions">
        <Button type="button" variant="neutral" size="compact" onClick={onClose}>
          取消
        </Button>
        {step > 0 && (
          <Button type="button" variant="neutral" size="compact" onClick={() => showTab(targetTabs[step - 1])}>
            上一步
          </Button>
        )}
        {lastStep ? (
          <Button key="save" type="submit" variant="default" size="compact">
            保存配置
          </Button>
        ) : (
          <Button
            key="next"
            type="button"
            variant="default" size="compact"
            onClick={() => { if (validate([tab])) showTab(targetTabs[step + 1]); }}
          >
            下一步
          </Button>
        )}
      </footer>
    </form>
  );
}
