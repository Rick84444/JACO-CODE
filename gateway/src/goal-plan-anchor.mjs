 // A generated summary is never mission authority. A candidate must bind the entire admitted goal.
const normalize = value => typeof value === 'string' ? value.replace(/\s+/g,' ').trim() : '';
export function anchoredGoalCandidate(operatorGoal, candidate) {
  const original=normalize(operatorGoal);
  return original.length>0 && normalize(candidate?.goal)===original;
}
