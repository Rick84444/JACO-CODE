// The internal transport IDs survive upgrades so mission leases and receipts remain readable.
// Classification is based on explicit stable IDs/role, never on a display name.
export function auraToolIdentity(entry) {
  const identity = entry?.card?.identity ?? entry?.identity;
  const stableId = String(identity?.stable_id ?? entry?.stableId ?? entry?.id ?? '').toLowerCase();
  const role = entry?.card?.role?.primary ?? entry?.role?.primary ?? entry?.role;
  const type = identity?.agent_type ?? entry?.agentType ?? entry?.type;
  if (stableId === 'seer' || stableId === 'jaco-seer') return 'seer';
  if (stableId === 'nova' || stableId === 'jaco-nova' ||
      (stableId === 'aura' && ['execution', 'aura-executor'].includes(role)) ||
      (stableId.startsWith('linked-') && type === 'aura-tool' && role === 'aura-executor')) return 'nova';
  return null;
}

export function splitWorkplaceParticipants(rows) {
  const agents = [], capabilityHosts = [];
  for (const row of rows) {
    const toolId = auraToolIdentity(row);
    if (toolId) capabilityHosts.push({ ...row, toolId, owner: 'aura', kind: 'tool' });
    else agents.push(row);
  }
  return { agents, capabilityHosts };
}
