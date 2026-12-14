import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Lite and Windows Setup must ship the same stdio server contract.
export async function bundleEditorMcp(runtimeDir, distDir) {
  const esbuild = createRequire(path.join(runtimeDir, 'package.json'))('esbuild');
  await esbuild.build({
    entryPoints: [path.join(runtimeDir, 'tools', 'jaco-editor-mcp.mjs')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: path.join(distDir, 'jaco-editor.mjs'),
    logLevel: 'error',
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runtimeDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  await bundleEditorMcp(runtimeDir, path.join(runtimeDir, 'dist'));
}
