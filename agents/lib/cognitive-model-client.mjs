/**
 * Text-only model access for the Cognitive Lab tool loop. The model gets no tools: it only returns text, and the
 * loop decides what to do with it. Three transports, chosen explicitly or from the environment:
 * - claude-cli: the local `claude` command in print mode, with tools, MCP servers and settings switched off.
 * - anthropic: the Messages API with ANTHROPIC_API_KEY (ANTHROPIC_BASE_URL optional).
 * - openai-compatible: OPENAI_BASE_URL + /chat/completions (OPENAI_API_KEY optional, e.g. a local Ollama).
 * - codex-cli: OpenAI Codex CLI (`codex exec`), signed in with a ChatGPT subscription or an API key; read-only sandbox.
 * - gemini-cli: Google Gemini CLI (`gemini -p`), signed in with a Google account or a key; plan (read-only) mode.
 * The two subscription CLIs run in an empty temporary folder and get the system text prepended to the prompt.
 * Cost is reported only when the transport reports it (claude-cli); it is never estimated.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const CALL_TIMEOUT_MS = 240_000;

function runClaudeCli({ system, prompt, model, command = 'claude', env = process.env }) {
  const args = ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--no-session-persistence', '--system-prompt', system];
  if (model) args.push('--model', model);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('MODEL_CALL_TIMEOUT')); }, CALL_TIMEOUT_MS);
    child.stdout.on('data', d => { stdout += d; if (stdout.length > 4_000_000) child.kill('SIGKILL'); });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      let out;
      try { out = JSON.parse(stdout); } catch { return reject(new Error(`MODEL_CLI_BAD_OUTPUT:${code}:${stderr.slice(0, 200)}`)); }
      if (out.is_error || typeof out.result !== 'string') return reject(new Error(`MODEL_CLI_ERROR:${String(out.result ?? out.subtype).slice(0, 200)}`));
      const used = Object.keys(out.modelUsage ?? {});
      resolve({ text: out.result, costUsd: typeof out.total_cost_usd === 'number' ? out.total_cost_usd : null,
        model: used.length === 1 ? used[0] : (model ?? 'default'), usage: out.usage ?? null });
    });
    child.stdin.end(prompt);
  });
}

function runCli(command, args, { input, env, cwd }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('MODEL_CALL_TIMEOUT')); }, CALL_TIMEOUT_MS);
    child.stdout.on('data', d => { stdout += d; if (stdout.length > 4_000_000) child.kill('SIGKILL'); });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}
const combined = (system, prompt) => `${system}\n\n${prompt}`;

async function runCodexCli({ system, prompt, model, command = 'codex', env }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-codex-'));
  try {
    const last = path.join(dir, 'last-message.txt');
    const args = ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-C', dir, '-o', last];
    if (model) args.push('-m', model);
    args.push('-');
    const out = await runCli(command, args, { input: combined(system, prompt), env, cwd: dir });
    if (out.code !== 0 || !fs.existsSync(last)) throw new Error(`MODEL_CODEX_ERROR:${out.code}:${(out.stderr || out.stdout).slice(-300)}`);
    return { text: fs.readFileSync(last, 'utf8'), costUsd: null, model: model ?? 'codex-default', usage: null };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function runGeminiCli({ system, prompt, model, command = 'gemini', env }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-gemini-'));
  try {
    const args = ['-p', ' ', '--approval-mode', 'plan', '-o', 'json'];
    if (model) args.push('-m', model);
    const out = await runCli(command, args, { input: combined(system, prompt), env, cwd: dir });
    let parsed;
    try { parsed = JSON.parse(out.stdout.slice(out.stdout.indexOf('{'))); } catch { throw new Error(`MODEL_GEMINI_BAD_OUTPUT:${out.code}:${out.stderr.slice(-300)}`); }
    if (out.code !== 0 || parsed.error || typeof parsed.response !== 'string') throw new Error(`MODEL_GEMINI_ERROR:${JSON.stringify(parsed.error ?? out.code).slice(0, 300)}`);
    const models = Object.keys(parsed.stats?.models ?? {});
    return { text: parsed.response, costUsd: null, model: models.length === 1 ? models[0] : (model ?? 'gemini-default'), usage: parsed.stats ?? null };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function postJson(url, headers, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const text = await response.text();
  if (!response.ok) throw new Error(`MODEL_HTTP_${response.status}:${text.slice(0, 200)}`);
  return JSON.parse(text);
}

export function createModelClient({ provider, model, env = process.env, command } = {}) {
  const chosen = provider ?? (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_BASE_URL ? 'openai-compatible' : 'claude-cli');
  if (chosen === 'claude-cli') {
    const cmd = command ?? 'claude';
    return { provider: chosen, model: model ?? null,
      complete: ({ system, prompt }) => runClaudeCli({ system, prompt, model, command: cmd, env }) };
  }
  if (chosen === 'codex-cli') return { provider: chosen, model: model ?? null,
    complete: ({ system, prompt }) => runCodexCli({ system, prompt, model, command: command ?? 'codex', env }) };
  if (chosen === 'gemini-cli') return { provider: chosen, model: model ?? null,
    complete: ({ system, prompt }) => runGeminiCli({ system, prompt, model, command: command ?? 'gemini', env }) };
  if (chosen === 'anthropic') {
    if (!env.ANTHROPIC_API_KEY) throw new Error('MODEL_ANTHROPIC_KEY_MISSING');
    if (!model) throw new Error('MODEL_NAME_REQUIRED');
    const base = (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
    return { provider: chosen, model, async complete({ system, prompt }) {
      const out = await postJson(`${base}/v1/messages`, { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        { model, max_tokens: 8000, system, messages: [{ role: 'user', content: prompt }] });
      return { text: (out.content ?? []).filter(b => b.type === 'text').map(b => b.text).join(''), costUsd: null, model: out.model ?? model, usage: out.usage ?? null };
    } };
  }
  if (chosen === 'openai-compatible') {
    if (!env.OPENAI_BASE_URL) throw new Error('MODEL_OPENAI_BASE_URL_MISSING');
    if (!model) throw new Error('MODEL_NAME_REQUIRED');
    const base = env.OPENAI_BASE_URL.replace(/\/$/, '');
    return { provider: chosen, model, async complete({ system, prompt }) {
      const out = await postJson(`${base}/chat/completions`, env.OPENAI_API_KEY ? { authorization: `Bearer ${env.OPENAI_API_KEY}` } : {},
        { model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] });
      return { text: out.choices?.[0]?.message?.content ?? '', costUsd: null, model: out.model ?? model, usage: out.usage ?? null };
    } };
  }
  throw new Error('MODEL_PROVIDER_UNKNOWN');
}

export function claudeCliAvailable(command = 'claude') {
  const probe = spawnSync(command, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  return probe.status === 0;
}
