#!/usr/bin/env node

import { readComposeFile } from './reader.js';
import { parseServices } from './parser.js';
import { compileMermaid } from './compiler.js';
import { analyzeArchitecture } from './analyzer.js';

function parseCliArgs(argv) {
  const filePaths = [];
  let activeProfile = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '-f' || arg === '--file') {
      const nextValue = argv[index + 1];
      if (nextValue && !nextValue.startsWith('-')) {
        filePaths.push(nextValue);
        index += 1;
      }
      continue;
    }

    if (arg.startsWith('--file=')) {
      const [, value] = arg.split('=');
      if (value) {
        filePaths.push(value);
      }
      continue;
    }

    if (arg === '--profile') {
      const nextValue = argv[index + 1];
      if (nextValue && !nextValue.startsWith('-')) {
        activeProfile = nextValue;
        index += 1;
      }
      continue;
    }

    if (arg.startsWith('--profile=')) {
      const [, value] = arg.split('=');
      if (value) {
        activeProfile = value;
      }
      continue;
    }

    if (!arg.startsWith('-')) {
      filePaths.push(arg);
    }
  }

  return {
    filePaths: filePaths.length > 0 ? filePaths : ['docker-compose.yml'],
    activeProfile,
  };
}

function formatWarning(warning) {
  const severity = String(warning.severity || 'warning').toUpperCase();
  const type = warning.type || 'architecture';
  const service = warning.service ? ` [${warning.service}]` : '';

  return `- [${severity}] ${type}${service}: ${warning.message}`;
}

async function main() {
  const cliArgs = parseCliArgs(process.argv.slice(2));

  try {
    const composeData = await readComposeFile(cliArgs.filePaths);
    const serviceNodes = parseServices(composeData, { activeProfile: cliArgs.activeProfile });
    const warnings = analyzeArchitecture(serviceNodes);
    const mermaidDiagram = compileMermaid(serviceNodes, warnings);

    console.log(mermaidDiagram);

    if (warnings.length > 0) {
      console.log('');
      console.log('⚠️ ARCHITECTURAL INSIGHTS:');
      for (const warning of warnings) {
        console.log(formatWarning(warning));
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  }
}

main();
