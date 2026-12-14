import { Loader2, TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from './design/ui/button';
import { HoverTip } from './design/ui/hover-tip';
import { desktop } from './platform';
import { servicePathFields, type ServicePathField, type ServicePathIssue, type ServicePaths } from './service-paths';

type Status = ServicePathIssue | { status: 'pending' };
type Check = { key: string; request: number; result?: Status };
const fieldKey = (paths: ServicePaths, field: ServicePathField) => JSON.stringify([
  paths.root, field === 'jarName' ? paths.jarDir : undefined, paths[field],
]);

export function useServicePathChecks(paths: ServicePaths) {
  const sequence = useRef(0);
  const [results, setResults] = useState<Partial<Record<ServicePathField, Check>>>({});
  const current = (field: ServicePathField) => {
    const entry = results[field];
    return entry?.key === fieldKey(paths, field) ? entry : undefined;
  };
  async function check(fields: readonly ServicePathField[] = servicePathFields, snapshot = paths) {
    if (!desktop?.checkServicePaths) return;
    const selected = fields.filter((field) => snapshot[field].trim());
    if (!selected.length) return;
    const request = ++sequence.current;
    setResults((previous) => {
      const next = { ...previous };
      for (const field of selected) next[field] = {
        key: fieldKey(snapshot, field), request, result: { status: 'pending' },
      };
      return next;
    });
    const issues = await desktop.checkServicePaths({
      root: snapshot.root, workDir: snapshot.workDir, jarDir: snapshot.jarDir, jarName: snapshot.jarName,
    }).catch(() => undefined);
    setResults((previous) => {
      const next = { ...previous };
      for (const field of selected) {
        const entry = previous[field];
        if (entry?.request !== request) continue;
        if (issues) next[field] = { ...entry, result: issues[field] };
        else delete next[field];
      }
      return next;
    });
    return issues;
  }
  return { check, current };
}

export function ServicePathStatus({ label, result }: { label: string; result?: Status }) {
  if (!result) return null;
  if (result.status === 'pending') return <span className="service-path-indicator" role="status" aria-label={label + '检查中'}>
    <Loader2 size={14} className="spin" aria-hidden="true" />
  </span>;
  return <HoverTip disableHoverableContent contentClassName="service-path-tooltip" content={<>
    <strong>{result.message}</strong><code className="path">{result.path}</code>
  </>}>
    <Button type="button" variant="ghost" size="icon-compact" className="service-path-indicator"
      data-tone={result.status} aria-label={label + '：' + result.message}>
      <TriangleAlert size={14} aria-hidden="true" />
    </Button>
  </HoverTip>;
}
