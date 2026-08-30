import fs from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';

export class ComposeFileError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ComposeFileError';
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function deepMerge(baseValue, overrideValue) {
  if (Array.isArray(baseValue) && Array.isArray(overrideValue)) {
    return [...new Set([...baseValue, ...overrideValue])];
  }

  if (isPlainObject(baseValue) && isPlainObject(overrideValue)) {
    const merged = { ...baseValue };

    for (const [key, value] of Object.entries(overrideValue)) {
      merged[key] = key in merged ? deepMerge(merged[key], value) : value;
    }

    return merged;
  }

  if (overrideValue === undefined) {
    return baseValue;
  }

  return overrideValue;
}

export async function readComposeFile(filePaths = ['docker-compose.yml']) {
  const explicitFiles = Array.isArray(filePaths) ? filePaths : [filePaths];
  const requestedFiles = explicitFiles.length > 0 ? explicitFiles : ['docker-compose.yml'];
  const resolvedFiles = requestedFiles
    .flatMap((entry) => (entry === undefined || entry === null || entry === '' ? [] : [String(entry)]))
    .filter(Boolean);

  if (resolvedFiles.length === 0) {
    throw new ComposeFileError('No compose file paths were provided.');
  }

  let mergedConfig = {};

  for (const filePath of resolvedFiles) {
    const resolvedPath = path.resolve(process.cwd(), filePath);

    try {
      const fileContents = await fs.readFile(resolvedPath, 'utf8');

      if (!fileContents.trim()) {
        continue;
      }

      let parsedYaml;
      try {
        parsedYaml = parse(fileContents);
      } catch (error) {
        throw new ComposeFileError(`Invalid YAML syntax in ${resolvedPath}: ${error.message}`);
      }

      if (!isPlainObject(parsedYaml)) {
        throw new ComposeFileError(`The compose file does not contain a valid YAML object: ${resolvedPath}`);
      }

      mergedConfig = deepMerge(mergedConfig, parsedYaml);
    } catch (error) {
      if (error instanceof ComposeFileError) {
        throw error;
      }

      if (error && error.code === 'ENOENT') {
        throw new ComposeFileError(`File not found: ${resolvedPath}`);
      }

      throw new ComposeFileError(`Unable to read compose file: ${resolvedPath}. ${error.message}`);
    }
  }

  if (!mergedConfig.services || typeof mergedConfig.services !== 'object' || Array.isArray(mergedConfig.services)) {
    throw new ComposeFileError('Missing required "services" block in the compose configuration.');
  }

  return mergedConfig;
}
