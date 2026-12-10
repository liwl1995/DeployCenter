import { expect, it } from 'vitest';
import { desktopPreferenceDefaults, rememberWorkspacePage, startupWorkspacePage } from '../src/desktop-preferences';

it('默认从部署页启动，也可固定打开发布计划', () => {
  expect(startupWorkspacePage()).toBe('deploy');
  expect(startupWorkspacePage({ ...desktopPreferenceDefaults, startupPage: 'schedules' })).toBe('schedules');
});

it('上次停留只保存工作区，任务详情保存明确的来源页', () => {
  expect(rememberWorkspacePage('task', 'schedules')).toBe('schedules');
  expect(rememberWorkspacePage('task', 'history')).toBe('history');
  expect(rememberWorkspacePage('task', 'release-manifest')).toBe('release-manifest');
  expect(rememberWorkspacePage('task')).toBe('deploy');
  expect(rememberWorkspacePage('settings')).toBe('deploy');
  expect(startupWorkspacePage({ ...desktopPreferenceDefaults, startupPage: 'last',
    lastWorkspacePage: rememberWorkspacePage('task', 'history') })).toBe('history');
});

it('固定启动页和上次停留均遵循侧栏显示开关', () => {
  expect(startupWorkspacePage({ ...desktopPreferenceDefaults, startupPage: 'release-manifest',
    showReleaseManifest: false })).toBe('deploy');
  expect(startupWorkspacePage({ ...desktopPreferenceDefaults, startupPage: 'last',
    lastWorkspacePage: 'images', showImageTools: false })).toBe('deploy');
});
