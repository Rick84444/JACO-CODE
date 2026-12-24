#!/usr/bin/env node
// Setup unpacks every payload file one by one, and antivirus scans each of them. Remove only
// dependency files that the installed product never loads. JACO's own code is never touched.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const isSourceMap = name => name.endsWith('.map');
const isTypeScript = name => /\.[cm]?ts$/.test(name);
// The type checker runs against the installed runtime, so types stay under runtime/.
const RULES = [
  ['node_modules', name => isSourceMap(name) || isTypeScript(name)],
  ['runtime/node_modules', isSourceMap],
  ['runtime/gateway/node_modules', isSourceMap],
];

export function prunePayload(root) {
  let removedFiles = 0, removedBytes = 0;
  const walk = (dir, unused) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(file, unused);
      else if (entry.isFile() && unused(entry.name)) {
        removedBytes += fs.statSync(file).size;
        fs.rmSync(file);
        removedFiles++;
      }
    }
  };
  for (const [rel, unused] of RULES) {
    const dir = path.join(root, rel);
    if (fs.existsSync(dir)) walk(dir, unused);
  }
  return { removedFiles, removedBytes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2];
  if (!root || !fs.existsSync(path.join(root, 'runtime', 'release.json'))) {
    console.error('PAYLOAD_ROOT_REQUIRED');
    process.exit(1);
  }
  const { removedFiles, removedBytes } = prunePayload(root);
  console.log(`JACO_PAYLOAD_PRUNED files=${removedFiles} mb=${Math.round(removedBytes / 1048576)}`);
}
