import { expect, it } from 'vitest';
import { composeDiff } from '../src/compose-diff';

it('显示增删位置并跳过未修改的 YAML 行', () => {
  expect(composeDiff('services:\n  app:\n    image: a\n    restart: always\n', 'services:\n  app:\n    image: b\n    restart: always\n    init: true\n'))
    .toEqual({ coarse: false, lines: [
      { kind: 'removed', line: 3, text: '    image: a' },
      { kind: 'added', line: 3, text: '    image: b' },
      { kind: 'added', line: 5, text: '    init: true' },
    ] });
});

it('保持行尾换行的变更，并把 CRLF 视为同一行分隔形式', () => {
  expect(composeDiff('services:\r\n  app: {}\r\n', 'services:\n  app: {}\n').lines).toEqual([]);
  expect(composeDiff('services: {}\n', 'services: {}').lines).toEqual([{ kind: 'removed', line: 2, text: '' }]);
});

it('大范围改写展示完整前后区间且保留行号', () => {
  const before = 'services:\n' + Array(1100).fill('  old: {}').join('\n');
  const after = 'services:\n' + Array(1100).fill('  new: {}').join('\n');
  const result = composeDiff(before, after);
  expect(result.coarse).toBe(true);
  expect(result.lines).toHaveLength(2200);
  expect(result.lines.at(-1)).toEqual({ kind: 'added', line: 1101, text: '  new: {}' });
});
