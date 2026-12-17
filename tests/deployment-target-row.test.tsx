import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentTargetRow } from '../src/DeploymentTargetRow';
import { newTargetTemplate } from '../src/defaults';

afterEach(cleanup);

it.each([
  ['未检测', '—', '未部署', 'neutral'],
  ['未检查', '未记录', '未部署', 'neutral'],
  ['未配置健康检查', '2026-12-17', '健康未验证', 'neutral'],
  ['上次检查通过', '2026-12-17', '检查通过', 'good'],
  ['上次健康检查失败', '2026-12-17', '检查失败', 'bad'],
  ['部署失败，运行状态待核实', '2026-12-17', '状态待核实', 'warn'],
])('部署目标按记录展示%s', (healthState, lastDeploy, label, tone) => {
  const target = { ...newTargetTemplate('service', 'server'), healthState, lastDeploy };
  const { container } = render(
    <DeploymentTargetRow target={target} checked={false} open={false} backup={target.backup}
      overridden={false} onChecked={vi.fn()} onOpen={vi.fn()} onBackup={vi.fn()}
      onRestore={vi.fn()} onCopy={vi.fn()} />,
  );
  const status = container.querySelector('.target-health .' + tone);
  expect(status?.textContent).toBe(label);
  expect(status?.querySelector('svg')).toBeTruthy();
  expect(container.querySelector('time')?.textContent === '—').toBe(label === '未部署');
});
