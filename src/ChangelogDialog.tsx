import { Button } from './design/ui/button';
import { Modal } from './ui';
import changelog from '../docs/CHANGELOG.md?raw';

// 每版的首段摘要供应用展示，详细记录留在文档中。
const releases = [...changelog.matchAll(/^## (v\d+\.\d+\.\d+)\b[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
  .map(([, version, body]) => {
    const summary = body.split(/^### 更新摘要[ \t\r]*$/m)[1]?.trimStart().split(/\r?\n[ \t]*\r?\n/)[0] ?? '';
    const changes = [...summary.matchAll(/^- \[(新增|修复|优化|调整)\] (.+)$/gm)]
      .map(([, category, description]) => ({ category, description }));
    return { version, changes };
  });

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
