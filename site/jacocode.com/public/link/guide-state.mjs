// Which step the person is on, from what the account really reports. A step is done only when the account shows it,
// except the installation, which only the person can see: installed is what they said.
export const STEPS = ['signin', 'install', 'approve', 'chat'];
export function guideState({ signedIn, hosts, pending = 0, chats = 0, installed = false }) {
  const online = (hosts || []).filter(h => h?.online === true).length;
  const done = { signin: signedIn, install: signedIn && (Boolean(hosts?.length) || pending > 0 || installed), approve: signedIn && online > 0, chat: signedIn && chats > 0 };
  return { done, online, offline: (hosts || []).length - online, now: STEPS.find(step => !done[step]) || null };
}
