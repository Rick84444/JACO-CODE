const TOOLS = new Set(['read', 'search', 'write', 'edit', 'run', 'exec', 'status', 'processes', 'kill-process', 'screen-see', 'screen-act']);
const ACTION_ID = /^action-[0-9]{12,16}-[a-f0-9]{8}$/;
const messages = Object.freeze({
  PENDING: 'Workspace request is pending; no result yet.',
  PENDING_APPROVAL: 'Historical workspace proposal awaits operator approval.',
  MANDATE_REQUIRED: 'Outside the mandate approved in chat; stopped, nothing written.',
  ACCEPTED: 'Workspace request accepted; no result yet.',
  RUNNING: 'Workspace action is running; no result yet.',
  REJECTED: 'Workspace request was rejected.',
  FAILED: 'Workspace action reported failure.',
  DONE: 'Workspace action reports completion; independent verification is not available here.',
  WAITING_FOR_TURN: 'Another assistant has the screen; nothing was done.',
  NEEDS_APPROVAL: 'Desktop control waits for the operator; nothing was done.',
  RELEASED: 'The assistant gave the screen back.',
  OBSERVED: 'Workspace returned a local read observation.',
  UNKNOWN: 'Workspace outcome is unknown.',
  REFUSED: 'Workspace request was refused.',
});

function auditEvent(tool, result, refused) {
  const operation = TOOLS.has(tool) ? tool : 'unknown';
  let status = 'UNKNOWN';
  if (refused) {
    status = 'REFUSED';
  } else if (operation !== 'unknown') {
    const reported = result?.status;
    if (typeof reported === 'string' && Object.hasOwn(messages, reported) &&
        reported !== 'OBSERVED' && reported !== 'REFUSED') {
      status = reported;
    } else if (reported === undefined && ((operation === 'read' &&
        (result?.type === 'file' || (result?.type === 'directory' && Array.isArray(result.entries)))) ||
        (operation === 'search' && Array.isArray(result?.matches)) ||
        (operation === 'screen-see' && Array.isArray(result?.elements)))) {
      status = 'OBSERVED';
    }
  }

  // This is a workstream audit event, not an independent tool-effect receipt.
  // Never include request data, raw runtime errors or untrusted result content.
  const id = result?.actionId;
  return {
    actor: 'JACO Link assistant',
    type: refused ? 'workspace.refused' : 'workspace.' + operation,
    message: messages[status],
    verified: false,
    receipt: { tool: operation, status, ...(typeof id === 'string' && ACTION_ID.test(id) ? { actionId: id } : {}) },
  };
}

/** @template Req, Result @param {string} tool @param {(event:any)=>void} record @param {(req:Req)=>Result|Promise<Result>} run */
export function withLinkWorkspaceAudit(tool, record, run) {
  return async req => {
    let result;
    try {
      result = await run(req);
    } catch (error) {
      record(auditEvent(tool, null, true));
      throw error;
    }
    record(auditEvent(tool, result, false));
    return result;
  };
}
