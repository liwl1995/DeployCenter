import { Button } from './design/ui/button';
import { Modal } from './ui';
import releases from './generated/changelog.json';

export function ChangelogDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      title="更新日志"
      onClose={onClose}
      footer={<Button variant="neutral" size="compact" onClick={onClose}>关闭</Button>}
    >
      <div className="changelog-releases" tabIndex={0} role="region" aria-label="各版本改动">
        {releases.map(({ version, changes }) => (
          <section className="changelog-release" key={version}>
            <h3>{version}</h3>
            <ul role="list">
              {changes.map(({ category, description }) => (
                <li key={description}>
                  <span className="changelog-category">{category}</span>
                  <span>{description}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}
