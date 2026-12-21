import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const TESTS_DIR = path.join(ROOT_DIR, 'tests');
const ALLOWED_GROUPS = new Set(['main', 'renderer', 'shared']);
const TEST_FILE_RE = /\.test\.tsx?$/;

function collectTestFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, out);
    } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
      out.push(path.relative(ROOT_DIR, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

describe('test inventory & config alignment (#29, #30)', () => {
  it('places every test file inside tests/{main,renderer,shared} and aligns vitest/tsconfig discovery', () => {
    const diskTests = collectTestFiles(TESTS_DIR);
    expect(diskTests.length).toBeGreaterThanOrEqual(23);

    for (const rel of diskTests) {
      const segments = rel.split('/');
      expect(segments[0]).toBe('tests');
      expect(ALLOWED_GROUPS.has(segments[1])).toBe(true);
    }

    const nodeCfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'tsconfig.node.json'), 'utf8')) as {
      include: string[];
      exclude?: string[];
    };
    const webCfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'tsconfig.web.json'), 'utf8')) as {
      include: string[];
      exclude?: string[];
    };
    expect(nodeCfg.include).toContain('vitest.config.mts');
    expect(nodeCfg.include).toContain('tests/main/**/*');
    expect(nodeCfg.include).toContain('tests/shared/**/*');
    expect(nodeCfg.include).not.toContain('tests/renderer/**/*');
    expect(nodeCfg.exclude).toBeUndefined();
    expect(webCfg.include).toContain('tests/renderer/**/*');
    expect(webCfg.include).not.toContain('tests/main/**/*');

    const vitestCfgText = fs.readFileSync(path.join(ROOT_DIR, 'vitest.config.mts'), 'utf8');
    expect(vitestCfgText).toContain('tests/**/*.test.{ts,tsx}');
    expect(vitestCfgText).not.toContain('__dirname');

    const vitestBin = path.join(ROOT_DIR, 'node_modules', 'vitest', 'vitest.mjs');
    const rawList = execFileSync(
      process.execPath,
      [vitestBin, 'list', '--configLoader', 'native', '--filesOnly'],
      { cwd: ROOT_DIR, encoding: 'utf8' }
    );
    const listedTests = rawList
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/\\/g, '/'))
      .filter((line) => line.length > 0 && TEST_FILE_RE.test(line))
      .map((line) => (path.isAbsolute(line) ? path.relative(ROOT_DIR, line).replace(/\\/g, '/') : line))
      .sort();

    expect(listedTests).toEqual(diskTests);
  });
});
