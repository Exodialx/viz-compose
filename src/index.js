#!/usr/bin/env node

import { readComposeFile } from './reader.js';
import { parseServices } from './parser.js';
import { compileMermaid } from './compiler.js';
import { analyzeArchitecture } from './analyzer.js';

function applyInlineEnvVars(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    let rawValue = null;

    if (arg === '--env' || arg === '-e') {
      rawValue = argv[index + 1];
      if (rawValue) {
        index += 1;
      }
    } else if (arg.startsWith('--env=')) {
      rawValue = arg.slice('--env='.length);
    } else if (arg.startsWith('-e=')) {
      rawValue = arg.slice('-e='.length);
    } else if (arg.includes('=') && !arg.startsWith('-')) {
      rawValue = arg;
    }

    if (!rawValue) {
      continue;
    }

    const equalsIndex = rawValue.indexOf('=');
    if (equalsIndex <= 0) {
      continue;
    }

    const key = rawValue.slice(0, equalsIndex);
    const value = rawValue.slice(equalsIndex + 1);
    process.env[key] = value;
  }
}

function parseCliArgs(argv) {
  const filePaths = [];
  let activeProfile = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--env' || arg === '-e') {
      index += 1;
      continue;
    }

    if (arg.startsWith('--env=') || arg.startsWith('-e=')) {
      continue;
    }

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
  const cliArgsInput = process.argv.slice(2);
  applyInlineEnvVars(cliArgsInput);
  const cliArgs = parseCliArgs(cliArgsInput);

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
