// Which step the person is on, from what the account really reports. A step is done only when the account shows it.
export const STEPS = ['signin', 'install', 'approve', 'chat'];
export function guideState({ signedIn, hosts, pending = 0, chats = 0 }) {
  const online = (hosts || []).filter(h => h?.online === true).length;
  const done = { signin: signedIn, install: signedIn && (Boolean(hosts?.length) || pending > 0), approve: signedIn && online > 0, chat: signedIn && chats > 0 };
  return { done, online, offline: (hosts || []).length - online, now: STEPS.find(step => !done[step]) || null };
}
