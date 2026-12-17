#!/usr/bin/env node
/**
 * Independent reviewer for model-written tools. It is started by cognitive-tool-loop.mjs as a separate Node
 * process under the Node permission model: the candidate can read only the task and candidate folders and cannot
 * write files, start processes or load workers. Loopback HTTP stays possible because some tasks test HTTP code.
 * The candidate never sees review.mjs; only case names and short error messages are returned to the developer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CASE_TIMEOUT_MS = 4_000;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const short = value => String(value?.message ?? value).replace(/\s+/g, ' ').slice(0, 240);

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export async function runSandboxReview(taskDir, candidateFile) {
  const reviewFile = path.join(taskDir, 'review.mjs');
  const review = await import(pathToFileURL(reviewFile));
  if (typeof review.entry !== 'string' || !Array.isArray(review.cases) || review.cases.length < 1)
    throw new Error('REVIEW_DEFINITION_INVALID');
  const report = {
    schema: 'jaco.sandbox-review/v1',
    task: path.basename(taskDir),
    codeHash: sha(fs.readFileSync(candidateFile)),
    reviewHash: sha(fs.readFileSync(reviewFile)),
    total: review.cases.length + (typeof review.source === 'function' ? 1 : 0),
    passed: 0,
    accepted: false,
    cases: [],
  };
  let mod;
  let loadError = null;
  try {
    mod = await withTimeout(import(pathToFileURL(candidateFile)), CASE_TIMEOUT_MS, 'import');
    if (typeof mod[review.entry] !== 'function' && typeof mod[review.entry] !== 'object')
      loadError = `module does not export ${review.entry}`;
  } catch (error) { loadError = `import failed: ${short(error)}`; }
  for (const testCase of review.cases) {
    if (loadError) { report.cases.push({ name: testCase.name, passed: false, error: loadError }); continue; }
    try {
      const ok = await withTimeout(Promise.resolve().then(() => testCase.run(mod)), CASE_TIMEOUT_MS, 'case');
      report.cases.push(ok === true ? { name: testCase.name, passed: true }
        : { name: testCase.name, passed: false, error: typeof ok === 'string' ? ok.slice(0, 240) : 'assertion failed' });
    } catch (error) { report.cases.push({ name: testCase.name, passed: false, error: short(error) }); }
  }
  if (typeof review.source === 'function') {
    // Optional rule on the candidate's source text, e.g. "do not use the built-in engine you are reimplementing".
    let verdict;
    try { verdict = review.source(fs.readFileSync(candidateFile, 'utf8')); } catch (error) { verdict = short(error); }
    report.cases.push(verdict === true ? { name: 'source rules', passed: true }
      : { name: 'source rules', passed: false, error: typeof verdict === 'string' ? verdict.slice(0, 240) : 'source rule failed' });
  }
  report.passed = report.cases.filter(c => c.passed).length;
  report.accepted = report.passed === report.total;
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [taskDir, candidateFile] = process.argv.slice(2);
  runSandboxReview(path.resolve(taskDir), path.resolve(candidateFile))
    .then(report => { process.stdout.write(JSON.stringify(report) + '\n'); process.exit(report.accepted ? 0 : 2); })
    .catch(error => { process.stderr.write(short(error) + '\n'); process.exit(3); });
}
