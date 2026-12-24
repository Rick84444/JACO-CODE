#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { readFileSync } from 'node:fs';
import { buildJacoMcpServer } from './mcp-factory.mjs';
import { createWindowsLocalIdentityReader } from './windows-local-identity.mjs';

const release = JSON.parse(readFileSync(new URL('../../release.json', import.meta.url), 'utf8'));
const identity = createWindowsLocalIdentityReader(release);
await serveStdio(() => buildJacoMcpServer({ profile: 'windows-local-identity', core: { identity } }));
