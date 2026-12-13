import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Markdown in documentation may skip the code suites, not the secret or debt checks.
// Rules and architecture contracts deliberately remain on the full-test path.
export const docsOnly = paths => paths.length > 0 && paths.every(p =>
  /^(?:README\.md|docs\/[A-Za-z0-9_./-]+\.md)$/.test(p) &&
  !/^docs\/(?:architecture|specs)\//.test(p) &&
  !p.split('/').some(part => part === '..' || part === '.'));
export function verdict({ docs, scope, contract, lite, debt, secret }) {
  const skipAllowed = docs === 'true';
  const required = { scope, debt, secret };
  const failed = Object.entries(required).filter(([, result]) => result !== 'success').map(([name]) => name);
  if (!['true','false'].includes(docs)) failed.push('scope-output');
  for (const [name, result] of Object.entries({ contract, lite }))
    if (result !== 'success' && !(skipAllowed && result === 'skipped')) failed.push(name);
  return failed;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'scope') {
    const { BASE_SHA, GITHUB_OUTPUT } = process.env;
    if (!/^[0-9a-f]{40}$/i.test(BASE_SHA || '') || !GITHUB_OUTPUT) throw new Error('Missing workflow base or output');
    const changed = execFileSync('git', ['diff', '--name-status', '-z', '--no-renames', BASE_SHA, 'HEAD', '--'], {
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    }).split('\0').slice(0, -1);
    // Symlinks/submodules/type changes must never be treated as documentation-only.
    const paths = changed.filter((_, i) => i % 2 === 1);
    const safeStatuses = changed.filter((_, i) => i % 2 === 0).every(s => /^[AMD]$/.test(s));
    const safeModes = !execFileSync('git', ['diff', '--raw', '--no-renames', BASE_SHA, 'HEAD', '--'], {
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    }).split('\n').some(line => /^:(?:120000|160000) |^:\d+ (?:120000|160000) /.test(line));
    appendFileSync(GITHUB_OUTPUT, 'docs_only=' + (safeStatuses && safeModes && docsOnly(paths)) + '\n');
  } else if (process.argv[2] === 'verdict') {
    const e = process.env;
    const failed = verdict({ docs: e.DOCS_ONLY, scope: e.SCOPE_RESULT, contract: e.CONTRACT_RESULT, lite: e.LITE_RESULT, debt: e.DEBT_RESULT, secret: e.SECRET_RESULT });
    if (failed.length) { console.error('Required CI did not pass: ' + failed.join(', ')); process.exitCode = 1; }
    else console.log(e.DOCS_ONLY === 'true' ? 'Documentation change: secret and debt gates passed.' : 'All required CI gates passed.');
  } else throw new Error('Use scope or verdict');
}
