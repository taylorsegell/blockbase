#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { startAgentHost } from './agent-host.js';

try {
  const config = process.argv[2];
  if (!config || process.argv.length !== 3) throw new Error('Usage: blockbase-agent-host <config.json>');
  const host = await startAgentHost(JSON.parse(await readFile(config, 'utf8')));
  process.stdout.write(JSON.stringify({ url: host.url, token: host.token }) + '\n');
  const shutdown = () => {
    void host.close().catch(() => { process.exitCode = 1; });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch {
  process.stderr.write('Unable to start the Blockbase agent host. Check the configuration file and port.\n');
  process.exitCode = 1;
}
