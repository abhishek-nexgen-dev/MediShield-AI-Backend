import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';

let isLoaded = false;

/**
 * Load environment variables from `.env.<NODE_ENV>` (if present) and `.env`.
 * Existing process environment variables always take precedence (`override: false`).
 *
 * @param {{ cwd?: string, force?: boolean }} [options]
 * @returns {{ loadedFiles: string[] }}
 */
export function loadEnv(options = {}) {
  const { cwd = process.cwd(), force = false } = options;

  if (isLoaded && !force) {
    return { loadedFiles: [] };
  }

  const nodeEnv = process.env.NODE_ENV?.trim();
  const candidates = [
    ...(nodeEnv ? [`.env.${nodeEnv}.local`, `.env.${nodeEnv}`] : []),
    '.env.local',
    '.env',
  ];

  const loadedFiles = [];

  for (const filename of candidates) {
    const filePath = resolve(cwd, filename);
    if (!existsSync(filePath)) {
      continue;
    }

    const result = dotenv.config({
      path: filePath,
      override: false,
      quiet: true,
    });

    if (result.error) {
      throw new Error(`Failed to load environment file "${filename}": ${result.error.message}`);
    }

    loadedFiles.push(filename);
  }

  isLoaded = true;
  return { loadedFiles };
}

loadEnv();

export default loadEnv;
