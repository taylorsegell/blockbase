#!/usr/bin/env node

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { destinationSchema } from './agent-adaptation.js';
import { startStdioServer } from './server.js';

export * from './server.js';

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const [scope, catalogRoot, catalogSelectionFile, destinationsFile] = process.argv.slice(2);
  const options = scope === '--catalog-read-only' ? { catalogReadOnly: true, catalogRoot, catalogSelectionFile, ...(destinationsFile && { adaptationDestinations: destinationSchema.array().parse(JSON.parse(readFileSync(destinationsFile, 'utf8'))) }) } : {};
  startStdioServer(options).catch((error: unknown) => {
    process.stderr.write(`MCP server failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
