import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Runs a git command and returns its trimmed stdout. stderr is piped, never inherited, so a
// failing command throws an Error whose message is git's own diagnostic.
export const defaultGit = (args, cwd) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 60000,
  maxBuffer: 4 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

const MISSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,120}$/;

// realpathSync only works for existing paths; a stateDir that will be created on demand still has
// to be classified, so resolve the nearest existing ancestor and re-append the missing suffix.
const realpathLoose = target => {
  let current = path.resolve(target);
  let suffix = '';
  for (;;) {
    try {
      const resolved = fs.realpathSync(current);
      return suffix ? path.join(resolved, suffix) : resolved;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) return suffix ? path.join(current, suffix) : current;
      suffix = suffix ? path.join(path.basename(current), suffix) : path.basename(current);
      current = parent;
    }
  }
};

const normalize = value => (process.platform === 'win32' ? value.toLowerCase() : value);

const assertStateOutside = (stateReal, projectReal) => {
  const target = normalize(stateReal);
  const root = normalize(projectReal);
  if (target === root || target.startsWith(root + path.sep)) throw new Error('STATE_INSIDE_PROJECT');
};

// A mission worktree lives outside the project, so Node cannot find the project's installed packages from it
// and every script fails with ERR_MODULE_NOT_FOUND. It borrows them through a link (a junction on Windows),
// read only in practice: safe-shell refuses writes under node_modules and npm installs into a linked folder.
export const LINKED_DEPENDENCY_DIRS = ['node_modules', path.join('runtime', 'node_modules')];
export function linkDependencies(project, target) {
  const linked = [];
  for (const rel of LINKED_DEPENDENCY_DIRS) {
    const source = path.join(project, rel), link = path.join(target, rel);
    if (!fs.existsSync(source) || !fs.existsSync(path.dirname(link))) continue;
    try { fs.lstatSync(link); continue; } catch (error) { if (error?.code !== 'ENOENT') continue; }
    fs.symlinkSync(source, link, 'junction');
    linked.push(rel);
  }
  return linked;
}
// Unlinks the borrowed folders before the worktree is deleted. `git worktree remove --force` follows a junction
// and empties the project's own node_modules (observed 2026-11-18), so this must run first.
export function unlinkDependencies(target) {
  for (const rel of LINKED_DEPENDENCY_DIRS) {
    const link = path.join(target, rel);
    try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch {}
  }
}

// Long-running callers cache one workspace per mission and nothing tells them when a mission ends, so "active"
// means used within the retention window. A pruned worktree also leaves the cache; ensure() recreates it from the
// retained branch if the mission ever returns.
export function pruneIdleWorktrees(worktrees, { cache, lastUsed, olderThanMs, now = Date.now() }) {
  const result = worktrees.prune({ olderThanMs, now, isActive: id => now - (lastUsed.get(id) ?? -Infinity) < olderThanMs });
  for (const { missionId } of result.removed) { cache.delete(missionId); lastUsed.delete(missionId); }
  return result;
}

/** @param {{stateDir?:string, git?:typeof defaultGit}} [options] */
export function createMissionWorktrees({ stateDir, git = defaultGit } = {}) {
  if (typeof stateDir !== 'string' || !stateDir.trim()) throw new Error('STATE_DIR_INVALID');
  const stateRoot = path.resolve(stateDir);

  const pathFor = missionId => {
    if (typeof missionId !== 'string' || !MISSION_ID_PATTERN.test(missionId) || missionId.endsWith('.') ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(missionId)) throw new Error('MISSION_ID_INVALID');
    return path.join(stateRoot, 'worktrees', missionId);
  };

  // A mission worktree is only safe when projectRoot is itself the repository root: a subdirectory
  // would make `git worktree add` create the worktree from the wrong place.
  const assertProject = projectRoot => {
    if (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot)) throw new Error('PROJECT_NOT_GIT_ROOT');
    let resolved;
    try { resolved = fs.realpathSync(projectRoot); } catch { throw new Error('PROJECT_NOT_GIT_ROOT'); }
    let stat;
    try { stat = fs.statSync(resolved); } catch { throw new Error('PROJECT_NOT_GIT_ROOT'); }
    if (!stat.isDirectory()) throw new Error('PROJECT_NOT_GIT_ROOT');
    let toplevel;
    try { toplevel = git(['rev-parse', '--show-toplevel'], resolved); } catch { throw new Error('PROJECT_NOT_GIT_ROOT'); }
    let topResolved;
    try { topResolved = fs.realpathSync(toplevel); } catch { throw new Error('PROJECT_NOT_GIT_ROOT'); }
    if (normalize(topResolved) !== normalize(resolved)) throw new Error('PROJECT_NOT_GIT_ROOT');
    // A worktree needs a commit to branch from.
    try { git(['rev-parse', '--verify', 'HEAD'], resolved); } catch { throw new Error('PROJECT_HAS_NO_COMMITS'); }
    return resolved;
  };

  const guard = (projectRoot, missionId) => {
    const target = pathFor(missionId);
    const project = assertProject(projectRoot);
    assertStateOutside(realpathLoose(stateRoot), project);
    return { target, project };
  };

  const currentBranch = target => {
    try { return git(['-C', target, 'rev-parse', '--abbrev-ref', 'HEAD']); } catch { return ''; }
  };

  const branchExists = (project, name) => {
    try { git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], project); return true; } catch { return false; }
  };

  return {
    pathFor,
    inspect({ projectRoot, missionId } = {}) {
      const { target, project } = guard(projectRoot, missionId);
      const branch = `jaco/${missionId}`;
      if (!fs.existsSync(target)) return { state: 'NOT_CREATED', branch, files: [], truncated: false };
      if (fs.lstatSync(target).isSymbolicLink()) throw new Error('MISSION_WORKTREE_LINK_DENIED');
      const read = (args, cwd = target) => git(['-c', 'core.fsmonitor=false', ...args], cwd);
      const common = cwd => fs.realpathSync(path.resolve(cwd, read(['rev-parse', '--git-common-dir'], cwd)));
      if (normalize(common(target)) !== normalize(common(project)) || read(['branch', '--show-current']) !== branch) throw new Error('MISSION_WORKTREE_MISMATCH');
      const projectHead = read(['rev-parse', 'HEAD'], project);
      const head = read(['rev-parse', 'HEAD']);
      const base = read(['merge-base', head, projectHead]);
      const tracked = read(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', base, '--']).split('\0').filter(Boolean);
      const untracked = read(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
      const files = [...new Set([...tracked, ...untracked])];
      return { state: 'READY', path: target, branch, head, base, projectHead, files: files.slice(0, 500).map(name => ({ path: name, untracked: untracked.includes(name) })), truncated: files.length > 500 };
    },
    diff({ projectRoot, missionId, file } = {}) {
      const observed = this.inspect({ projectRoot, missionId });
      const entry = observed.files.find(item => item.path === file);
      if (!entry) throw new Error('MISSION_REVIEW_FILE_NOT_FOUND');
      const options = ['-c', 'core.fsmonitor=false', '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color'];
      if (!entry.untracked) return git([...options, observed.base, '--', file], observed.path);
      // git's no-index diff exits 1 when a new file has content. All other errors
      // fail the read; diagnostics must never masquerade as a successful patch.
      try { return git([...options, '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', path.join(observed.path, file)], observed.path); }
      catch (error) { if (error.status === 1 && typeof error.stdout === 'string') return error.stdout; throw error; }
    },
    ensure({ projectRoot, missionId } = {}) {
      const { target, project } = guard(projectRoot, missionId);
      const branchName = `jaco/${missionId}`;
      if (fs.existsSync(target)) {
        const expected=path.join(realpathLoose(stateRoot),'worktrees',missionId);
        if(fs.lstatSync(target).isSymbolicLink()||normalize(fs.realpathSync(target))!==normalize(expected))
          throw Error('MISSION_WORKTREE_LINK_DENIED');
        const common=cwd=>fs.realpathSync(path.resolve(cwd,git(['rev-parse','--git-common-dir'],cwd)));
        if(currentBranch(target)!==branchName||normalize(common(target))!==normalize(common(project)))
          throw Error('MISSION_WORKTREE_MISMATCH');
        linkDependencies(project, target);
        return { path: target, branch: branchName, created: false };
      }
      const base = git(['rev-parse', 'HEAD'], project);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // A branch left behind by remove() is re-attached instead of recreated.
      if (!fs.existsSync(target) && branchExists(project, branchName)) {
        git(['worktree', 'add', target, branchName], project);
      } else {
        git(['worktree', 'add', '-b', branchName, target, 'HEAD'], project);
      }
      linkDependencies(project, target);
      return { path: target, branch: branchName, created: true, base };
    },
    // Housekeeping for worktrees that finished missions leave behind. It only ever removes through remove(), so
    // every remove() guard still applies (clean tree, exact borrowed links, branch retained). On top of that a
    // worktree is kept when it is young, active, or its branch has commits that no remote has. Anything uncertain
    // is kept and reported; nothing here deletes a branch.
    prune({ olderThanMs = 14 * 24 * 3600 * 1000, now = Date.now(), isActive = () => false, dryRun = false } = {}) {
      const base = path.join(stateRoot, 'worktrees');
      const result = { removed: [], kept: [], bytesFreed: null };
      let names;
      try { names = fs.readdirSync(base); } catch { return result; }
      const keep = (missionId, reason) => result.kept.push({ missionId, reason });
      for (const missionId of names.sort()) {
        let target;
        try { target = pathFor(missionId); } catch { keep(missionId, 'MISSION_ID_INVALID'); continue; }
        let stat;
        try { stat = fs.lstatSync(target); } catch { continue; }
        if (stat.isSymbolicLink() || !stat.isDirectory()) { keep(missionId, 'NOT_A_WORKTREE'); continue; }
        if (isActive(missionId)) { keep(missionId, 'ACTIVE'); continue; }
        try {
          const read = (args, cwd = target) => git(['-c', 'core.fsmonitor=false', ...args], cwd);
          const branch = `jaco/${missionId}`;
          const commonDir = fs.realpathSync(path.resolve(target, read(['rev-parse', '--git-common-dir'])));
          if (path.basename(commonDir) !== '.git') { keep(missionId, 'PROJECT_UNKNOWN'); continue; }
          const project = path.dirname(commonDir);
          if (read(['branch', '--show-current']) !== branch) { keep(missionId, 'MISSION_WORKTREE_MISMATCH'); continue; }
          const lastCommit = Number(read(['log', '-1', '--format=%ct'])) * 1000 || 0;
          if (Math.max(stat.mtimeMs, stat.ctimeMs, lastCommit) > now - olderThanMs) { keep(missionId, 'RECENT'); continue; }
          // Commits only this computer has. A project without remotes therefore never loses a worktree.
          const unpushed = Number(read(['rev-list', '--count', 'HEAD', '--not', '--remotes']));
          if (!Number.isInteger(unpushed)) { keep(missionId, 'UNPUSHED_UNKNOWN'); continue; }
          if (unpushed > 0) { keep(missionId, `UNPUSHED_COMMITS:${unpushed}`); continue; }
          if (dryRun) {
            const borrowedNames = new Set(LINKED_DEPENDENCY_DIRS.map(rel => rel.split(path.sep).join('/')));
            const dirty = read(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']).split('\0').filter(Boolean)
              .some(entry => !/^(?:\?\?|!!) /.test(entry) || !borrowedNames.has(entry.slice(3).replace(/\/$/, '')));
            if (dirty) keep(missionId, 'MISSION_WORKTREE_DIRTY'); else result.removed.push({ missionId, dryRun: true });
            continue;
          }
          if (!this.remove({ projectRoot: project, missionId }).removed) { keep(missionId, 'NOT_REMOVED'); continue; }
          result.removed.push({ missionId });
        } catch (error) {
          keep(missionId, String(error?.message || 'ERROR').split('\n')[0].slice(0, 80));
        }
      }
      return result;
    },
    remove({ projectRoot, missionId } = {}) {
      const { target, project } = guard(projectRoot, missionId);
      if (!fs.existsSync(target)) return { removed: false };
      // Never recursively remove a path merely because its name matches a mission.
      const expected=path.join(realpathLoose(stateRoot),'worktrees',missionId);
      if(fs.lstatSync(target).isSymbolicLink()||normalize(fs.realpathSync(target))!==normalize(expected))
        throw Error('MISSION_WORKTREE_LINK_DENIED');
      const read=(args,cwd=target)=>git(['-c','core.fsmonitor=false',...args],cwd);
      const common=cwd=>fs.realpathSync(path.resolve(cwd,read(['rev-parse','--git-common-dir'],cwd)));
      const branch='jaco/'+missionId;
      if(normalize(common(target))!==normalize(common(project))||read(['branch','--show-current'])!==branch)
        throw Error('MISSION_WORKTREE_MISMATCH');
      // Only exact borrowed dependency junctions, which point back to this same
      // project's dependency directory, are exceptions to the clean-tree rule.
      const borrowed=new Map();
      const exactBorrowedLink=(link,source)=>{
        try{
          // Compare the link's own stored target rather than following it.
          // Some Windows policies cannot traverse junctions from this process.
          return fs.lstatSync(link).isSymbolicLink() && fs.lstatSync(source).isDirectory() &&
            !fs.lstatSync(source).isSymbolicLink() && normalize(fs.realpathSync(source))===normalize(source) &&
            normalize(path.resolve(path.dirname(link),fs.readlinkSync(link)))===normalize(source);
        }catch{return false;}
      };
      for(const rel of LINKED_DEPENDENCY_DIRS){
        const link=path.join(target,rel), source=path.join(project,rel);
        let stat;
        try{stat=fs.lstatSync(link);}catch(error){if(error?.code==='ENOENT')continue;throw error;}
        if(!stat.isSymbolicLink())continue;
        if(!exactBorrowedLink(link,source)||
          normalize(fs.realpathSync(path.dirname(link)))!==normalize(path.join(expected,path.dirname(rel))))
          throw Error('MISSION_WORKTREE_LINK_UNPROVEN');
        borrowed.set(rel.split(path.sep).join('/'),{link,source});
      }
      const status=()=>read(['status','--porcelain=v1','-z','--untracked-files=all','--ignored=matching']).split('\0').filter(Boolean);
      const allowed=new Set();
      for(const entry of status()){
        const name=entry.slice(3).replace(/\/$/,'');
        if(!/^(?:\?\?|!!) /.test(entry)||!borrowed.has(name))throw Error('MISSION_WORKTREE_DIRTY');
        allowed.add(name);
      }
      if(allowed.size!==borrowed.size)throw Error('MISSION_WORKTREE_LINK_UNPROVEN');
      const unlinked=[];
      try{
        for(const {link,source} of borrowed.values()){
          // Revalidate immediately before unlinking, never recurse into a junction.
          if(!exactBorrowedLink(link,source))
            throw Error('MISSION_WORKTREE_LINK_UNPROVEN');
          fs.unlinkSync(link);unlinked.push({link,source});
        }
        if(status().length)throw Error('MISSION_WORKTREE_DIRTY');
        // Git's non-forced removal rechecks the worktree and retains its branch.
        // Never allow loss of uncommitted (including ignored) mission data.
        git(['worktree','remove',target],project);
        if(fs.existsSync(target)||!branchExists(project,branch))throw Error('MISSION_WORKTREE_REMOVE_UNVERIFIED');
        return {removed:true};
      }catch(error){
        // A failed cleanup should leave an existing worktree usable. Recreate
        // only the exact borrowed links just removed, never overwrite a path.
        for(const {link,source} of unlinked){
          if(!fs.existsSync(path.dirname(link)))continue;
          try{fs.lstatSync(link);}catch(e){if(e?.code==='ENOENT')fs.symlinkSync(source,link,'junction');}
        }
        throw error;
      }
    },
  };
}
