import { Button } from './design/ui/button';
import { useContext, useState } from 'react';
import { copyText } from './clipboard';
import type { DesktopAPI } from './platform';
import type { Server, Target } from './model';
import { fmtTime, serverAddress } from './model';
import type { DiagnosticKind, DiagnosticResult } from './features';
import { Field } from './ui';
import { failureAdvice } from './presentation';
import { ToastContext } from './Toast';
import { plainLogText } from './terminal-output';
const labels: Record<DiagnosticKind, string> = {
  directory: '目标目录文件',
  disk: '磁盘剩余',
  container: '容器状态',
  logs: '最近应用日志',
  process: '服务进程',
  lock: '目标任务锁',
  server: '服务器体检',
};
export function DiagnosticPanel({
  api,
  target,
  server,
  saved,
  initial = 'directory',
}: {
  api: DesktopAPI;
  target?: Target;
  server: Server;
  saved: string[];
  initial?: DiagnosticKind;
}) {
  const notify = useContext(ToastContext);
  const [kind, setKind] = useState<DiagnosticKind>(target ? initial : 'server'),
    [credential, setCredential] = useState(''),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<DiagnosticResult>(),
    [error, setError] = useState('');
  const output = result ? plainLogText(result.output) : '';
  const execute = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(
        target
          ? await api.diagnose(target.id, kind as Exclude<DiagnosticKind, 'server'>, credential)
          : await api.serverHealth(server.id, credential),
      );
      setCredential('');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p>
        {server.name} · {serverAddress(server)}
      </p>
      {target && <p className="path">当前目标目录：{target.directory}</p>}
      <p className="note">
        仅执行列出的固定只读命令；不会执行启停、健康检查脚本或修改远程内容。诊断使用当前保存的目标和服务器配置。
      </p>
      {target && (
        <Field label="诊断项目">
          <select value={kind} onChange={(e) => setKind(e.target.value as DiagnosticKind)}>
            {(
              [
                'directory',
                'disk',
                'process',
                'lock',
                ...(target.mode === 'docker'
                  ? ['container', 'logs']
                  : target.appLogPath
                    ? ['logs']
                    : []),
              ] as DiagnosticKind[]
            ).map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </select>
        </Field>
      )}
      {server.auth !== 'alias' && (
        <Field
          label={server.auth === 'password' ? '本次登录密码' : '本次私钥口令'}
          hint={
            saved.includes(server.id) && server.credentialMode === 'windows'
              ? '可留空复用已保存凭据，本次输入不会另行保存。'
              : '只用于本次诊断内存，不进入配置和导出。'
          }
        >
          <input
            type="password"
            autoComplete="off"
            value={credential}
            onChange={(e) => setCredential(e.target.value)}
          />
        </Field>
      )}
      <Button busy={busy} variant="default" size="compact" disabled={busy} onClick={() => void execute()}>
        执行只读诊断
      </Button>
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      {result && (
        <>
          <p className="note">
            {result.ok ? '检查完成' : '检查未通过'} · {fmtTime(result.time)}
          </p>
          <p className="path">执行命令：{result.command}</p>
          <pre className="terminal">{output || '没有输出'}</pre>
          <Button
            variant="neutral" size="compact" className="mt"
            onClick={() => {
              const text = result.command + '\n' + output;
              void (async () => {
                try {
                  await copyText(text);
                  notify('success', '已复制命令和结果');
                } catch {
                  notify('error', '复制失败', '请重试，或选中文字后按 Ctrl+C。');
                }
              })();
            }}
          >
            复制命令和结果
          </Button>
        </>
      )}
    </>
  );
}
export function FailureActions({
  error,
  directory,
  onDiagnose,
  onLogs,
  onIdentity,
  onBuild,
}: {
  error: string;
  directory: string;
  onDiagnose: (kind: DiagnosticKind) => void;
  onLogs: () => void;
  onIdentity: () => void;
  onBuild: () => void;
}) {
  const advice = failureAdvice(error);
  return (
    <div className="notice mt">
      <strong>{advice.reason}</strong>
      <p>{advice.text}</p>
      {advice.action === 'diagnose' && (
        <>
          <p className="path">目标目录：{directory}</p>
          <Button
            variant="neutral" size="compact"
            onClick={() => onDiagnose(/空间/.test(advice.reason) ? 'disk' : 'directory')}
          >
            查看{/空间/.test(advice.reason) ? '磁盘剩余' : '目录权限'}
          </Button>
        </>
      )}
      {advice.action === 'logs' && (
        <Button variant="neutral" size="compact" onClick={onLogs}>
          查看应用日志
        </Button>
      )}
      {advice.action === 'identity' && (
        <Button variant="neutral" size="compact" onClick={onIdentity}>
          查看服务器配置
        </Button>
      )}
      {advice.action === 'build' && (
        <Button variant="neutral" size="compact" onClick={onBuild}>
          定位第一处错误
        </Button>
      )}
    </div>
  );
}
