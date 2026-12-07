import { useId, type ReactNode } from 'react';

export function SettingsGroup({ title, action, panelClassName = '', children }: {
  title: string;
  action?: ReactNode;
  panelClassName?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="settings-group" aria-labelledby={headingId}>
      <header className="settings-group-heading">
        <h2 id={headingId}>{title}</h2>
        {action}
      </header>
      <div className={'settings-panel ' + panelClassName}>{children}</div>
    </section>
  );
}
