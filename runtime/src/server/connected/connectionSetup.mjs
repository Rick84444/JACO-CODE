import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createEditorServer } from '../../../tools/jaco-editor-mcp.mjs';
import { providerEnvFiles, importProviderEnv } from '../../../../agents/lib/provider-env-import.mjs';

export { clientConfig, installClient } from './clientConnect.mjs';
import { clientConfig, installClient } from './clientConnect.mjs';

export function mountConnectionSetup(app, guard, { env = process.env, project = process.cwd(), home = os.homedir(), fetchImpl = fetch, onProviderImport = () => {} } = {}) {
  const install = env.JACO_RELEASE_ROOT || process.cwd();
  const entry = path.join(install, 'dist', 'jaco-editor.mjs');
  const workplaceUrl = env.JACO_WORKPLACE_URL || 'http://127.0.0.1:2995';
  const runtimeUrl = 'http://127.0.0.1:' + (env.PORT || 3000);
  let checking = false;
  app.get('/api/aura/workbench/setup', guard, async (_req, res) => {
    let workplace = false;
    try { const r = await fetchImpl(workplaceUrl + '/health', { signal: AbortSignal.timeout(2000) }); const d = await r.json(); workplace = r.ok && d.product === 'JACO Workplace'; } catch { /* reported below */ }
    res.json({ success: true, project, runtimeUrl, envFiles: providerEnvFiles(project), mcpIncluded: fs.existsSync(entry), workplace,
      cloud: { configured: Boolean(env.JACO_IDE_PUBLIC_HOST), url: env.JACO_IDE_PUBLIC_HOST ? 'https://' + env.JACO_IDE_PUBLIC_HOST + '/ide-login' : null },
      next: !fs.existsSync(entry) ? 'The installation is missing JACO Editor MCP. Download the updated Lite package.' : !workplace ? 'Start JACO with START.cmd so the connection service starts automatically.' : 'Choose a client, save the connection and check the tools.' });
  });
  app.post('/api/aura/workbench/setup/import-env', guard, (req, res) => {
    try { const result = importProviderEnv({ project, file: req.body?.file, confirmed: req.body?.confirmed }); onProviderImport(); res.json({ success: true, ...result }); }
    catch (e) { res.status(409).json({ success: false, error: /^ENV_/.test(e.message) ? e.message : 'ENV_IMPORT_FAILED' }); }
  });
  app.post('/api/aura/workbench/setup/client', guard, (req, res) => {
    try {
      if (!fs.existsSync(entry)) throw Error('MCP_NOT_INCLUDED');
      const config = clientConfig(req.body?.client, { project, home, entry, runtimeUrl, workplaceUrl });
      res.json({ success: true, ...installClient(config) });
    } catch (e) { res.status(409).json({ success: false, error: e.message }); }
  });
  app.post('/api/aura/workbench/setup/check', guard, async (_req, res) => {
    if (checking) return res.status(409).json({ success: false, error: 'CHECK_IN_PROGRESS' });
    checking = true;
    const server = createEditorServer({ env: { ...env, JACO_RUNTIME_URL: runtimeUrl, JACO_WORKPLACE_URL: workplaceUrl } });
    try {
      const init = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'JACO connection check' } } });
      if (init.result?.isError || !init.result?.serverInfo) throw Error(init.result?.content?.[0]?.text || 'MCP_INITIALIZE_FAILED');
      const result = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'project', arguments: {} } });
      if (result.result?.isError) throw Error(result.result.content[0].text);
      res.json({ success: true, state: 'TOOL_VERIFIED', tool: 'project', project: JSON.parse(result.result.content[0].text), at: new Date().toISOString(),
        note: 'JACO Editor and Workplace respond. This test does not prove that an external client has loaded its configuration.' });
    } catch (e) { res.status(503).json({ success: false, error: e.message }); }
    finally { await server.close(); checking = false; }
  });
}
