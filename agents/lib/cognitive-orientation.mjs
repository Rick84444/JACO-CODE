// Runtime-owned orientation: model context, never execution authority.
const str = (v, n=500) => typeof v === 'string' ? v.trim().slice(0,n) : '';
export function cognitiveOrientation(mission, strategicContext) {
  const parent=mission?.metadata?.parent || {};
  const board=strategicContext?.board;
  const move=strategicContext?.selectedMove;
  const id=str(parent.intuition_id || parent.intuitionId || board?.goalId,160);
  const statement=str(parent.intuition_statement || parent.intuitionStatement,1500);
  return {
    intuitionId:id||null,
    originalIntent:statement||null,
    goal:str(board?.objective || mission?.goal,1500),
    position:{graphId:str(parent.graphId || board?.missionId,160)||null,
      nodeId:str(parent.nodeKey || move?.stepId,160)||null,
      subgoal:str(mission?.goal,1000)},
    status:str(strategicContext?.graphStatus,100)||null,
    steeringRevision:mission?.steering?.revision ?? null,
    fresh:strategicContext?.fresh===true,
    authority:'context_only',
  };
}
