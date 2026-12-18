import type { Database, Task } from './model';
import type { PrepareRequest } from './platform';

export type ReleaseRequest = Pick<PrepareRequest, 'serviceId' | 'targetIds' | 'build' | 'jarPath' | 'overrides' | 'failurePolicy' | 'note' | 'observationOverrides'>;
export const releaseNoteLimit = 2000;
export const releaseReviewDuration = 15 * 60000;
export type ReleaseJar = { path: string; size: number; sha256?: string };
export type ReleaseDraftRow = Omit<ReleaseRequest, 'failurePolicy'> & { targetPolicy?: ReleaseRequest['failurePolicy']; jar?: ReleaseJar };
export type ReleaseDraft = ReleaseDraftRow[];
export type ReleaseComposition = { rows: ReleaseDraft; policy: ReleaseRequest['failurePolicy'] | null };
export type ReleaseTemplate = { id: string; name: string; composition: ReleaseComposition };
export type ReleaseWorkspace = { draft?: ReleaseComposition; templates: ReleaseTemplate[] };

export function selectedOverrides<T>(ids: readonly string[], records?: Record<string, T>): Record<string, T> {
  return Object.fromEntries(ids.flatMap((id) => records && Object.hasOwn(records, id) ? [[id, records[id]]] : []));
}

/** 只保留非正式目标，失效引用留给编排页提示。模板移除所有单次覆盖。 */
export function reusableComposition(value: ReleaseComposition, db: Database, template = false): ReleaseComposition {
  const production = new Set(db.targets.filter((target) => target.production).map((target) => target.id));
  return { policy: value.policy, rows: value.rows.map((row) => {
    const targetIds = row.targetIds.filter((id) => !production.has(id));
    return { serviceId: row.serviceId, build: row.build, targetIds, targetPolicy: row.targetPolicy,
      overrides: template ? {} : selectedOverrides(targetIds, row.overrides),
      ...(template ? {} : {
        observationOverrides: selectedOverrides(targetIds, row.observationOverrides),
        note: row.note, jar: row.jar?.path && row.build === 'existing' ? row.jar : undefined,
      }),
    };
  }) };
}

export function nextReleaseDraft(draft: ReleaseDraft, db: Database): ReleaseDraft {
  return reusableComposition({ rows: draft, policy: null }, db, true).rows
    .map(({ targetPolicy: _targetPolicy, ...row }) => row);
}

type RowState = 'queued' | 'starting' | 'running' | 'success' | 'partial' | 'failed' | 'cancelled' | 'unknown' | 'skipped';
export type ReleaseRow = {
  request: ReleaseRequest;
  name: string;
  targets: string[];
  state: RowState;
  taskId?: string;
  elapsed?: number;
  detail?: string;
  failureTarget?: string;
  jar?: ReleaseJar;
  unverifiedTargets?: number;
};
export type ReleaseRun = {
  id?: string;
  startedAt?: number;
  finishedAt?: number;
  pauses?: { time: number; reason: string }[];
  state: 'running' | 'cancelling' | 'paused' | 'done';
  rows: ReleaseRow[];
  message: string;
  failurePolicy: PrepareRequest['failurePolicy'];
  cancelRequested?: true;
};
export type ReleasePreview = { request: ReleaseRequest; task: Task };
export type ReleaseProblem = { serviceId: string; reason: string };
export type ReleaseReview = { token: string; previews: ReleasePreview[]; problems?: ReleaseProblem[]; expiresAt?: number };
export type ReleaseHistorySummary = {
  id: string;
  startedAt?: number;
  finishedAt: number;
  message: string;
  failurePolicy: ReleaseRun['failurePolicy'];
  pauses?: ReleaseRun['pauses'];
  rows: Pick<ReleaseRow, 'name' | 'targets' | 'state' | 'taskId' | 'elapsed' | 'detail' | 'failureTarget' | 'unverifiedTargets'>[];
};
