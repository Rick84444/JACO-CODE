// The latest receipts from chats (link-assistant actions), projected for the operator's
// own Gameboard. Same actions and same status derivation the chat harness reports through
// jaco_action_status, so Desktop and every chat show one receipt, not two truths.
// Projection only: file content, full paths and command output never leave the runtime.
// A missing mandateId or hash stays null and is shown as missing, never invented.
const SHA256 = /^[a-f0-9]{64}$/;

/**
 * @param {Array<any>} actions the runtime action store (pendingActions)
 * @param {(id:string)=>any} statusOf linkWorkspace.status: DONE/verified/afterHash/mandateId
 * @param {number} [limit]
 */
export function projectLinkReceipts(actions, statusOf, limit = 20) {
  if (!Array.isArray(actions)) return [];
  const cap = Math.max(1, Math.min(Number(limit) || 20, 50));
  return actions
    .filter(action => action?.source === 'link-assistant' && typeof action.id === 'string')
    .slice(-cap)
    .reverse()
    .map(action => {
      let status = null;
      try { status = statusOf(action.id); } catch { status = null; }
      return {
        actionId: action.id,
        createdAt: typeof action.createdAt === 'string' ? action.createdAt : null,
        type: typeof action.type === 'string' ? action.type : null,
        label: String(action.label || '').slice(0, 240),
        status: typeof status?.status === 'string' ? status.status : 'UNKNOWN',
        verified: status?.verified === true,
        sha256: SHA256.test(status?.afterHash || '') ? status.afterHash : null,
        mandateId: typeof status?.mandateId === 'string' ? status.mandateId
          : typeof action.mandateId === 'string' ? action.mandateId : null,
        path: typeof status?.path === 'string' ? status.path
          : typeof action.targetFilePath === 'string' ? action.targetFilePath : null,
        bytes: Number.isInteger(status?.bytes) ? status.bytes : null,
      };
    });
}
