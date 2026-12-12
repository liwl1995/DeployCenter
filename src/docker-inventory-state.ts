import { dockerTabs, type DockerSnapshot, type DockerTab } from './docker-management';

export function mergeDockerInventory(previous: DockerSnapshot | undefined, incoming: DockerSnapshot, final: boolean): DockerSnapshot {
  if (!incoming.inventory) return {
    ...incoming,
    inventory: Object.fromEntries(dockerTabs.map(({ value }) => [value, { state: 'ready', updated: Date.now() }])),
  };
  const resources = { ...previous?.resources, ...incoming.resources };
  const inventory = { ...previous?.inventory, ...incoming.inventory };
  for (const { value: tab } of dockerTabs) {
    const state = incoming.inventory[tab];
    if (!state || state.state === 'error' || state.state === 'pending') {
      resources[tab] = previous?.resources[tab] ?? [];
      const last = previous?.inventory?.[tab];
      if (state && last && 'updated' in last) inventory[tab] = { ...state, updated: last.updated };
    }
  }
  const composeRead = incoming.inventory.compose;
  const keepRegistration = !final || composeRead?.state !== 'ready';
  return {
    ...incoming, resources, inventory,
    compose: incoming.compose || (composeRead?.state === 'ready' ? '' : previous?.compose ?? ''),
    registrationRebind: keepRegistration ? previous?.registrationRebind : incoming.registrationRebind,
    registrationRebindWarning: keepRegistration ? previous?.registrationRebindWarning : incoming.registrationRebindWarning,
  };
}

export function inventoryPending(snapshot: DockerSnapshot, tabs: DockerTab[] = dockerTabs.map(({ value }) => value)): DockerSnapshot {
  const inventory = { ...snapshot.inventory };
  // 保留上次成功时间，读取失败时能说明缓存的来源。
  for (const tab of tabs) {
    const old = inventory[tab];
    inventory[tab] = { state: 'pending', updated: old?.updated };
  }
  return { ...snapshot, inventory };
}

