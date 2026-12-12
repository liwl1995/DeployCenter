import { useCallback, useEffect, useRef, useState } from 'react';
import { dockerError } from './DockerDialogs';
import { inventoryPending, mergeDockerInventory } from './docker-inventory-state';
import { dockerLogServerKey, type DockerSnapshot, type DockerTab } from './docker-management';
import type { Server } from './model';
import type { DesktopAPI } from './platform';

type InventoryRequest = { id: string; target: string; serverKey: string | undefined; supplied: string; queued: Set<DockerTab> };

export function useDockerInventory(api: DesktopAPI, server: Server | undefined, priority: DockerTab,
  onCredentialSaved: (id: string) => void) {
  const [result, setResult] = useState<Record<string, DockerSnapshot>>({});
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const secrets = useRef(new Map<string, string>());
  const identities = useRef(new Map<string, string>());
  const request = useRef<InventoryRequest | undefined>(undefined);
  const activeTab = useRef(priority);
  activeTab.current = priority;
  const currentId = server?.id;
  const serverKey = server && dockerLogServerKey(server);
  const selection = useRef({ id: currentId, key: serverKey });
  selection.current = { id: currentId, key: serverKey };
  const auth = server?.auth;
  const credentialMode = server?.credentialMode;
  const cancel = useCallback(() => {
    const current = request.current;
    request.current = undefined;
    if (current) void api.dockerCancelInventory(current.id).catch(() => {});
  }, [api]);
  const apply = useCallback(({ target, supplied }: InventoryRequest, snapshot: DockerSnapshot, final: boolean) => {
    if (supplied) secrets.current.set(target, supplied);
    setResult((previous) => ({ ...previous, [target]: mergeDockerInventory(previous[target], snapshot, final) }));
  }, []);
  const load = useCallback(async function refresh(target: string, supplied = '', tabs?: DockerTab[]) {
    if (target !== selection.current.id) return;
    const serverKey = selection.current.key;
    if (request.current?.target === target && request.current.serverKey === serverKey && request.current.supplied === supplied) {
      // 同一批手动刷新合并。任务刚修改的清单在当前读取后重新核验。
      for (const tab of tabs ?? []) request.current.queued.add(tab);
      return;
    }
    cancel();
    const current: InventoryRequest = { id: crypto.randomUUID(), target, serverKey, supplied, queued: new Set() };
    const stillCurrent = () => request.current === current && selection.current.id === target && selection.current.key === serverKey;
    request.current = current;
    setError('');
    setRefreshing(true);
    setResult((previous) => previous[target]
      ? { ...previous, [target]: inventoryPending(previous[target], tabs) }
      : previous);
    try {
      const response = await api.dockerRead(target, supplied, { kind: 'list', requestId: current.id, priority: activeTab.current, tabs });
      if (response.kind !== 'list') throw new Error('服务器未返回 Docker 清单，请重试。');
      if (response.credentialSaved) onCredentialSaved(target);
      if (stillCurrent()) {
        apply(current, response.snapshot, true);
        if (response.credentialSaved) secrets.current.delete(target);
      }
    } catch (reason) {
      if (stillCurrent()) setError(dockerError(reason));
    } finally {
      if (stillCurrent()) {
        request.current = undefined;
        setRefreshing(false);
        if (current.queued.size) void refresh(target, secrets.current.get(target), [...current.queued]);
      }
    }
  }, [api, apply, cancel, onCredentialSaved]);
  useEffect(() => api.onEvent((event) => {
    const current = request.current;
    if (event.kind === 'docker-inventory' && current?.id === event.requestId &&
      current.target === selection.current.id && current.serverKey === selection.current.key) apply(current, event.snapshot, false);
  }), [api, apply]);
  useEffect(() => {
    setError('');
    setRefreshing(false);
    if (currentId && serverKey) {
      const previous = identities.current.get(currentId);
      if (previous && previous !== serverKey) {
        secrets.current.delete(currentId);
        setResult((cache) => Object.fromEntries(Object.entries(cache).filter(([id]) => id !== currentId)));
      }
      identities.current.set(currentId, serverKey);
      if (auth !== 'password' || credentialMode === 'windows' || secrets.current.has(currentId))
        void load(currentId, secrets.current.get(currentId));
    }
    return cancel;
  }, [currentId, serverKey, auth, credentialMode, load, cancel]);
  useEffect(() => () => { secrets.current.clear(); }, []);

  const snapshot = currentId && identities.current.get(currentId) === serverKey ? result[currentId] : undefined;
  const requiresPassword = auth === 'password' && credentialMode === 'ask' && !!currentId &&
    (identities.current.get(currentId) !== serverKey || !secrets.current.has(currentId));
  return { snapshot, error, refreshing, secrets, requiresPassword, load };
}
