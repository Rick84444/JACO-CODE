import path from 'node:path';
import { detectProjectTestCommand } from '../../agents/lib/project-test-command.mjs';

// Project mode: a goal the operator starts while a project is open in the IDE is work on that
// project. Nova runs each node in its own git worktree of the project (agents/lib/mission-worktree.mjs),
// so the contract may cover the whole tree and commit there, but never push or merge.
export const PROJECT_TASKS = ['repo-list', 'repo-read', 'repo-write', 'repo-edit', 'repo-test', 'repo-service', 'git-status', 'git-diff', 'git-commit', 'web-fetch', 'mcp-call'];
// Read-only means the project is not changed. Reading the web and read-only connectors still count as reading;
// an operator who wants them off says "no network", handled below.
const PROJECT_READ_TASKS = ['repo-list', 'repo-read', 'git-status', 'git-diff', 'web-fetch', 'mcp-call'];

// Explicit operator restrictions are executable policy, not prompt advice. This
// is deliberately narrow: only clear negative language removes capabilities;
// ambiguous goals retain the normal project contract and are bounded elsewhere.
// Visual production is not a source-code worktree. A goal about integrating Blender
// into the runtime remains a coding mission rather than a directory mission.
export function isVisualProjectGoal(statement) {
  const text = String(statement || '');
  return /\bblender\b|\.blend\b/i.test(text)
    && /modell|model|render|visuell|visual|animat/i.test(text)
    && !/\b(?:runtime|integration|integrering|mcp|connector|plugin|testkod)\b/i.test(text);
}

export function projectGoalCapabilities(statement) {
  const text = String(statement || '');
  // A prohibition makes the goal read-only only when it covers the project as a whole ("do not edit files", "ändra inte
  // något"). A narrower one ("skriv inte över en färdig fil", "do not change the idea") is advice inside a goal that writes:
  // treating it as read-only took away every write tool from a build mission, which then completed without writing (2026-11-06).
  const OBJECT_EN = '(?: (?:anything|files|the files|any files?|the project|the code|the repository))?';
  const OBJECT_SV = '(?: (?:något|några filer|filer|filerna|projektet|koden|i projektet))?';
  const END = '(?=\\s*(?:[.,;!]|$| or | eller ))';
  const readOnly = new RegExp(`\\b(?:read[ -]?only|change nothing|no (?:edits?|changes?|writes?))\\b|\\bdo not (?:edit|change|modify|write)${OBJECT_EN}${END}|(?:^|[^\\p{L}])(?:ändra|modifiera|skriv) inte${OBJECT_SV}${END}|(?:^|[^\\p{L}])(?:inga (?:ändringar|skrivningar)|ändra ingenting)(?![\\p{L}])`, 'iu').test(text);
  const noNetwork = /\bno (?:network|internet)\b|\b(?:do not|don't|without)\b[^.\n]*\b(?:network|internet)\b|\b(?:inget|ingen|utan) (?:nätverk|internet)\b/i.test(text);
  const visual = isVisualProjectGoal(text);
  const tasks = readOnly ? [...PROJECT_READ_TASKS] : [...PROJECT_TASKS];
  if (visual) {
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (tasks[i].startsWith('git-') || ['repo-service','repo-test'].includes(tasks[i])) tasks.splice(i, 1);
    }
    tasks.push('desktop-windows','desktop-observe','screenshot','skill-load');
    if (!readOnly) tasks.push('shell','mcp-write','desktop-action','desktop-invoke','mouse-click','mouse-move','mouse-scroll','key-press','type-text');
  }
  // A browser observation remains an Aura mission even when an IDE project is
  // open. Project binding scopes repository access; it must not erase the CDP
  // capability the operator explicitly requested.
  const browserObservation = /\b(?:cdp|browser|web page|webpage|webbläsar|webbsida)\b/i.test(text)
    && /\b(?:observe|inspect|survey|capture|screenshot|read|visa|granska|inspektera|skärmbild)\b/i.test(text);
  if (browserObservation) tasks.push('browser-survey-site');
  // restricted: the operator narrowed the scope in words. Otherwise SEER does not pick tools at all:
  // planning is one of Aura's abilities and the mission gets whatever Aura has switched on.
  return { readOnly, restricted: readOnly || noNetwork || visual, tasks: [...new Set(noNetwork ? tasks.filter(task => !['web-fetch', 'mcp-call', 'mcp-write'].includes(task)) : tasks)] };
}

export function normalizeProjectRoot(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.includes('\0') || value.length > 500 || !path.isAbsolute(value)) throw new Error('PROJECT_ROOT_INVALID');
  return path.resolve(value);
}

export function projectNodeContract({ title, objective, mainGoal, projectRoot = null, discoveredTestCommand = undefined }) {
  const what = String(objective || title || '').trim();
  if (!what) throw new Error('PROJECT_NODE_OBJECTIVE_REQUIRED');
  const statement = `${what}\n${String(mainGoal || '')}`;
  const { readOnly } = projectGoalCapabilities(statement);
  const visual = isVisualProjectGoal(statement);
  // A mission that creates something new (a demo page, a document, a prototype) in its own files has no existing code
  // to regress: the project's whole test suite is not its proof. Requiring it made such a mission impossible to finish in a
  // fresh worktree (no installed packages, and a suite that already fails), 2026-11-06.
  const buildsSomethingNew = !readOnly
    && /\b(?:build|create|make|write|generate|design|bygg|bygga|skapa|skriv|demo|prototyp|prototype)\b/i.test(what)
    && /\b(?:demo|html|product|produkt|prototype|prototyp|page|sida|document|dokument|markdown|\\.md\\b|spec|report|rapport)\b/i.test(what)
    && !/\b(?:fix|bug|debug|repair|regression|refactor|test|tests|testing|testa|felsök|rätta)\b/i.test(what);
  const testCommand = readOnly || buildsSomethingNew ? null : discoveredTestCommand === undefined ? detectProjectTestCommand(projectRoot) : discoveredTestCommand;
  const needsNewTests = !readOnly && /\b(?:test|tests|testing|fix|bug|debug|repair|regression|verify|verification|falsifier|testa|felsök)\b/i.test(what);
  return {
    schema: 'jaco.coding-contract/v1',
    ...(visual ? { workspace_mode: 'directory' } : {}),
    objective: `${what}\n\nPart of the operator goal: ${String(mainGoal || '').slice(0, 2000)}`.slice(0, 12000),
    scope: { allowed: ['**'] },
    acceptance: visual
      ? [readOnly ? 'Inspect the selected project without changing it and report verified observations.' : 'Perform the requested visual work in the selected directory; preserve source assets and verify the resulting deliverable by inspecting its actual output. Do not claim a render exists without evidence.']
      : readOnly
      ? [`${String(title || what).slice(0, 300)} is answered from verified read receipts`, 'No repository mutation is permitted']
      : [`${String(title || what).slice(0, 300)} is implemented in the project and observable through a receipt`, testCommand ? `The project's tests (${testCommand}) pass after the last change` : needsNewTests ? 'Create and pass a new workspace test after the final code change' : 'No project test command is required for this ticket; report that automated tests were not verified'],
    execution: {
      autonomous: true,
      require_human_before_destructive_action: true,
      allow_git_commit: !readOnly && !visual,
      require_git_commit: !readOnly && !visual,
      allow_git_push: false,
      allow_git_merge: false,
    },
    verification: { change_required: !visual && buildsSomethingNew, tests_required: !visual && (Boolean(testCommand) || needsNewTests), allow_workspace_tests: !readOnly && !visual, falsifier_required: false, receipt_required: true, commands: !visual && testCommand ? [testCommand] : [] },
    budget: { max_steps: 60, max_tool_calls: 120, max_failures: 5, max_duration_ms: 3_600_000 },
  };
}

export function projectGraphPolicy(projectRoot, statement = '') {
  if (!projectRoot) return {};
  const scope = projectGoalCapabilities(statement);
  return { project_root: projectRoot, executor: 'nova', ...(scope.restricted ? { allowedTasks: scope.tasks } : {}) };
}

// A project instruction is done once one of its graphs is verified; it must not be executed again.
export function projectGoalDone(graphs, goalId) {
  return Boolean(goalId) && (graphs || []).some(graph => graph?.policy?.strategic_goal_id === goalId && graph.status === 'VERIFIED');
}

// An instruction on the operator's own project is the task itself, as in any coding IDE: it is not
// re-strategised by the governor. Nova decomposes it while working, inside one contract.
export function projectGoalGraph(primaryGoal) {
  const statement = String(primaryGoal?.statement || '').trim();
  const projectRoot = normalizeProjectRoot(primaryGoal?.project_root);
  if (!statement || !projectRoot) throw new Error('PROJECT_GOAL_REQUIRED');
  const title = statement.replace(/\s+/g, ' ').slice(0, 80);
  return {
    title,
    objective: statement,
    policy: {
      ...projectGraphPolicy(projectRoot, statement),
      source: 'operator-start-prompt',
      autonomy: 'closed-loop',
      strategic_goal_id: primaryGoal.id || null,
      // Immutable operator-selected intuition belongs to the graph version.
      // Replanning changes dependencies, never silently rewrites this anchor.
      intuition_id: primaryGoal.id || null,
      intuition_statement: statement,
      reversible: true,
      external_spend: 0,
    },
    nodes: [{ key: 'implement', title, objective: statement, dependencies: [], contract: projectNodeContract({ title, objective: statement, mainGoal: statement, projectRoot }) }],
  };
}
