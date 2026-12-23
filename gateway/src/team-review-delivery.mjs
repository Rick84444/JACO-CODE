// Verify delivery of a written review only. A receipt says nothing about the
// reviewed product, tool execution, human acceptance or authority to act.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { needsFor } from '../../agents/lib/capability-needs.mjs';

export function reviewTask(graph) {
  const p = graph?.policy, n = graph?.nodes?.[0];
  if (graph?.status !== 'ACTIVE' || p?.source !== 'team' || p.executor !== 'manual'
    || p.autonomy !== false || p.external_spend !== false || p.outcome_unknown
    || graph.nodes?.length !== 1 || n.key !== 'review' || n.status !== 'READY'
    || n.nova_mission_id || n.attempt !== 0 || n.contract?.observation_only !== true
    || n.dependencies?.length || n.failure_reason || n.evidence_refs?.length) return null;
  if (needsFor(n.title + '\n' + n.objective).some(x => x.approval)) return null;
  const markers = graph.objective.match(/\[U-[a-f0-9]{8}\]/g);
  if (markers?.length !== 1) return null;
  const task = markers[0].slice(1,-1);
  // Only a delivery contract can be settled from the report itself.
  const legacy = n.contract.evidence === 'Numrerade steg, oklara ord och ett förenklingsförslag i teamposten.';
  if (n.contract.evidence !== undefined && !legacy) return null;
  if (!legacy && n.contract.delivery !== 'team-report/v1') return null;
  if (Object.keys(n.contract).some(k => !['observation_only','delivery','evidence'].includes(k))) return null;
  return task;
}

export function deliveryEvidence(graph, entries, file = join(homedir(),'JACO Workspace','handoff','team.db')) {
  const id = reviewTask(graph);
  if (!id || !Array.isArray(entries)) return null;
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    db.exec('BEGIN');
    const task = db.prepare("SELECT * FROM items WHERE id=? AND kind='task' AND status='DONE'").get(id);
    if (!task || task.holder || !task.proof?.trim() || task.proof.trim().length < 15) return null;
    const body = JSON.parse(task.body);
    if (body.goalId && body.goalId !== graph.id) return null;
    if (graph.nodes[0].contract.evidence !== undefined &&
      !(/\b1\.\s.+\b2\.\s/s.test(task.proof) && /oklara (?:ord|begrepp)\b/i.test(task.proof) && /förslag:/i.test(task.proof))) return null;
    const matches = entries.filter(e => e?.goalId === graph.id && e.kind === 'result' &&
      e.source === 'assistant' && e.text === task.proof && /^m-[a-f0-9]{10}$/.test(e.id));
    if (matches.length !== 1) return null;
    const result = matches[0], chat = result.chat?.toLowerCase(), at = Date.parse(result.at);
    if (!chat || task.target !== '|' + chat + '|' || !Number.isFinite(at)
      || !(at >= graph.created_at * 1000 && at >= task.at && at <= task.updated)) return null;
    const passes = db.prepare('SELECT id FROM passes WHERE chat=? AND started<=? AND ended>=?').all(chat,at,task.updated);
    if (passes.length !== 1) return null;
    const messages = db.prepare("SELECT id,target,body FROM items WHERE kind='message' AND sender=? AND at BETWEEN ? AND ? ORDER BY at,id")
      .all(chat,at,task.updated).filter(m => m.target.includes('|' + task.sender + '|') && JSON.parse(m.body).text === task.proof);
    // The team service also sends the task owner an identical completion
    // notice. Keep the earliest matching delivery as the stable reference.
    if (!messages.length) return null;
    return ['team-task:'+id,'team-pass:'+passes[0].id,'team-message:'+messages[0].id,
      'memory:'+result.id,'sha256:'+createHash('sha256').update(task.proof).digest('hex')];
  } finally { db.close(); }
}

export async function reviewResults(graphId, runtime = process.env.JACO_RUNTIME_URL || 'http://127.0.0.1:3000') {
  const url = new URL('/api/aura/workbench/link/memory/read',runtime);
  if (url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return [];
  const response = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(2000),
    headers:{'content-type':'application/json'},body:JSON.stringify({goalId:graphId,kind:'result',limit:50})});
  if (!response.ok) return [];
  const data = await response.json();
  return data.success && data.total <= 50 ? data.entries : [];
}
