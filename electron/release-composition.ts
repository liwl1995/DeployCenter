import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { reusableComposition, type ReleaseComposition, type ReleaseTemplate } from '../src/serial-release';
import { filterPreparedOverrides, prepareSchema } from './validate';
import type { Storage } from './storage';

const composition = z.object({
  policy: z.enum(['stop', 'continue']).nullable(),
  rows: z.array(z.preprocess(filterPreparedOverrides, prepareSchema.pick({
    serviceId: true, build: true, overrides: true, note: true, observationOverrides: true,
  }).extend({
    targetIds: z.array(z.string().min(1).max(150)).max(100),
    targetPolicy: z.enum(['stop', 'continue']).optional(),
    jar: z.object({ path: z.string().max(32760), size: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional() }).optional(),
  }))).max(500).refine((rows) => new Set(rows.map((row) => row.serviceId)).size === rows.length),
});

function checked(storage: Storage, input: unknown, template: boolean): ReleaseComposition {
  const parsed = composition.safeParse(input);
  if (!parsed.success) throw new Error('编排内容不完整，无法保存。请检查服务、备注和目标覆盖。');
  return reusableComposition(parsed.data, storage.database(), template);
}

export function saveReleaseComposition(storage: Storage, input: unknown) {
  storage.saveReleaseDraft(input == null ? undefined : checked(storage, input, false));
}

export function saveReleaseTemplate(storage: Storage, input: unknown, label: unknown, id?: string): ReleaseTemplate[] {
  const name = typeof label === 'string' ? label.trim() : '';
  if (!name || name.length > 80) throw new Error('请输入 1–80 个字符的模板名称');
  const templates = storage.releaseWorkspace().templates;
  if (id && !templates.some((item) => item.id === id)) throw new Error('模板已删除，请刷新');
  if (templates.some((item) => item.id !== id && item.name.toLocaleLowerCase() === name.toLocaleLowerCase()))
    throw new Error('已有同名模板');
  if (!id && templates.length >= 100) throw new Error('已保存 100 个模板，请先移除不用的模板');
  const draft = checked(storage, input, true);
  if (!draft.rows.length) throw new Error('请先添加服务，再保存模板');
  const template = { id: id ?? randomUUID(), name, composition: draft };
  const next = id ? templates.map((item) => item.id === id ? template : item) : [...templates, template];
  storage.saveReleaseTemplates(next);
  return next;
}
