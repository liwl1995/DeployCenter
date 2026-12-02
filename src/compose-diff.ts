type DiffLine = { kind: 'removed' | 'added'; line: number; text: string };

export function composeDiff(before: string, after: string): { lines: DiffLine[]; coarse: boolean } {
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  let first = 0, oldEnd = oldLines.length, newEnd = newLines.length;
  while (first < oldEnd && first < newEnd && oldLines[first] === newLines[first]) first++;
  while (oldEnd > first && newEnd > first && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const oldCount = oldEnd - first, newCount = newEnd - first;
  const lines: DiffLine[] = [];
  const remove = (row: number) => lines.push({ kind: 'removed', line: row + 1, text: oldLines[row] });
  const add = (row: number) => lines.push({ kind: 'added', line: row + 1, text: newLines[row] });
  if (!oldCount || !newCount || (oldCount + 1) * (newCount + 1) > 1_000_000) {
    // 大范围改写时展示整个变动区间的前后内容，避免在渲染进程分配过大的对比矩阵。
    for (let index = first; index < oldEnd; index++) remove(index);
    for (let index = first; index < newEnd; index++) add(index);
    return { lines, coarse: !!oldCount && !!newCount };
  }
  const width = newCount + 1;
  const common = new Uint32Array((oldCount + 1) * width);
  for (let old = oldCount - 1; old >= 0; old--) {
    for (let next = newCount - 1; next >= 0; next--) {
      const index = old * width + next;
      common[index] = oldLines[first + old] === newLines[first + next]
        ? common[index + width + 1] + 1 : Math.max(common[index + width], common[index + 1]);
    }
  }
  let old = 0, next = 0;
  while (old < oldCount || next < newCount) {
    if (old < oldCount && next < newCount && oldLines[first + old] === newLines[first + next]) {
      old++;
      next++;
    } else if (old < oldCount && (next === newCount || common[(old + 1) * width + next] >= common[old * width + next + 1])) {
      remove(first + old++);
    } else add(first + next++);
  }
  return { lines, coarse: false };
}
