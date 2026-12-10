import { useEffect, useState, type ReactNode } from 'react';

/** 试算只在输入停顿后读取，忽略已被新草稿替换的结果。 */
export function useRetentionEstimate<T>(read: (() => Promise<T>) | undefined) {
  const [result, setResult] = useState<{ read: typeof read; value?: T; failed?: boolean }>();
  useEffect(() => {
    if (!read) return;
    let current = true;
    const timer = setTimeout(() => {
      void read().then(
        (value) => { if (current) setResult({ read, value }); },
        () => { if (current) setResult({ read, failed: true }); },
      );
    }, 350);
    return () => { current = false; clearTimeout(timer); };
  }, [read]);
  return result?.read === read ? result : undefined;
}

export function RetentionFooter({ estimate, dirty, applied, actions }: {
  estimate: string;
  dirty: boolean;
  applied?: ReactNode;
  actions: ReactNode;
}) {
  return <footer className="retention-footer">
    <div>
      <p className="note" role="status">{estimate}</p>
      {applied && <p className="note retention-applied">{applied}</p>}
    </div>
    <div className="row wrap">
      {dirty && <span className="retention-dirty">有未应用的更改</span>}
      {actions}
    </div>
  </footer>;
}

export const retentionAppliedTime = (time: number) => new Date(time).toLocaleString('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
