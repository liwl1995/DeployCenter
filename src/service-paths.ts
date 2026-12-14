import type { Service } from './model';

export const servicePathFields = ['root', 'workDir', 'jarDir', 'jarName'] as const;
export type ServicePathField = typeof servicePathFields[number];
export type ServicePaths = Pick<Service, ServicePathField>;
export type ServicePathIssue = { status: 'warning' | 'error'; message: string; path: string };
export type ServicePathIssues = Partial<Record<ServicePathField, ServicePathIssue>>;

export const servicePathDependents: Record<ServicePathField, readonly ServicePathField[]> = {
  root: servicePathFields, workDir: ['workDir'], jarDir: ['jarDir', 'jarName'], jarName: ['jarDir', 'jarName'],
};
