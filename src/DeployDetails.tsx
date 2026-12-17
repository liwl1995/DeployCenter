import { Button } from './design/ui/button';
import { Check, Circle, CircleX, Loader2 } from 'lucide-react';
import type { LocalPrecheck, PrecheckItem } from './features';
import { knownCommit, shortHash, validHash } from './presentation';
import type { Target } from './model';
const icons = { pass: Check, fail: CircleX, unchecked: Circle, pending: Loader2 };
const states: Record<PrecheckItem['state'], string> = {
  pass: '通过',
  fail: '未通过',
  unchecked: '未检查',
  pending: '检查中',
};
export function blocksDeployment(item: PrecheckItem) {
  return item.blocking && item.state !== 'pass';
}
export function deploymentBlockReason(
  check: LocalPrecheck | null,
  pending: boolean,
  selected: number,
) {
  if (!selected) return '请先选择部署目标。';
  if (pending) return '正在检查本地环境和产物，请稍候。';
  if (!check) return '尚未完成本次选择的本机预检。';
  return check.items.find(blocksDeployment)?.reason || '';
}
export function locatePrecheck(container: HTMLElement | null) {
  const panel = container?.querySelector<HTMLDetailsElement>('.deployment-precheck');
  const first = panel?.querySelector<HTMLElement>('[data-blocking]');
  if (!panel || !first) return;
  panel.open = true;
  first.focus({ preventScroll: true });
  first.scrollIntoView({ block: 'center' });
}
export function PrecheckPanel({
  check,
  pending,
}: {
  check: LocalPrecheck | null;
  pending: boolean;
}) {
  const items = pending ? [] : check?.items ?? [];
  const count = items.filter(blocksDeployment).length;
  return (
    <details className="workspace-disclosure deployment-precheck">
      <summary>
        <strong>部署预检</strong>
        {pending ? <span className="precheck-pending">检查中</span>
          : count > 0 ? <span className="precheck-count">{count} 项阻塞</span>
          : items.length > 0 && <span>本机预检通过</span>}
        <span className="precheck-scope">仅检查本机，未连接服务器</span>
      </summary>
      <div className="disclosure-body">
        {items.length ? (
          <ul className="precheck-list" aria-label="部署预检明细">
            {items.map((item, index) => {
              const Icon = icons[item.state];
              const blocking = blocksDeployment(item);
              return (
                <li key={item.key + '-' + index} data-blocking={blocking || undefined} tabIndex={blocking ? -1 : undefined}>
                  <strong>{item.label}</strong>
                  <span className="precheck-reason">{item.reason}</span>
                  <span className="precheck-state" data-state={item.state}>
                    <Icon size={14} aria-hidden="true" className={item.state === 'pending' ? 'spin' : undefined} />
                    {states[item.state]}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : <p className="note">{pending ? '正在检查本地环境和产物…' : '暂无本机预检结果。'}</p>}
      </div>
    </details>
  );
}
export function HashValue({
  value,
  label,
  onCopy,
}: {
  value?: string;
  label: string;
  onCopy: (value: string) => void;
}) {
  return (
    <span className="hash-value">
      <span>{label}</span>
      {validHash(value) ? (
        <>
          <code title={value}>{shortHash(value)}</code>
          <Button
            variant="ghost" size="icon-compact"
            aria-label={'复制' + label}
            title={'复制完整' + label}
            onClick={() => onCopy(value!)}
          >
            复制
          </Button>
        </>
      ) : (
        <em>未记录</em>
      )}
    </span>
  );
}
export function VersionFacts({
  target,
  onCopy,
  fingerprintFirst = false,
}: {
  target: Pick<Target, 'version' | 'currentCommit' | 'currentHash'>;
  onCopy: (value: string) => void;
  fingerprintFirst?: boolean;
}) {
  const commit = target.currentCommit || knownCommit(target.version, target.currentHash);
  const fingerprint = <HashValue label="JAR 指纹" value={target.currentHash} onCopy={onCopy} />;
  return (
    <div className="version-facts">
      {fingerprintFirst && fingerprint}
      {validHash(commit) && <HashValue label="Git 提交" value={commit} onCopy={onCopy} />}
      {!fingerprintFirst && fingerprint}
    </div>
  );
}
