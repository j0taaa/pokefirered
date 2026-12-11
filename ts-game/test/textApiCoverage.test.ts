import { describe, expect, test } from 'vitest';
import {
  getCoverageStatus,
  REQUIRED_TEXT_API_CATEGORIES,
  TEXT_API_COVERAGE_MATRIX,
  type RequiredTextApiCategory
} from '../src/api/coverageMatrix';

describe('Text API semantic coverage matrix', () => {
  test('all required categories have option providers and test files', () => {
    const categories = new Map(TEXT_API_COVERAGE_MATRIX.map((entry) => [entry.category, entry]));

    for (const category of REQUIRED_TEXT_API_CATEGORIES) {
      const entry = categories.get(category);
      expect(entry, `missing coverage row for ${category}`).toBeDefined();
      expect(entry?.provider, `missing provider for ${category}`).toEqual(expect.any(String));
      expect(entry?.provider.length, `empty provider for ${category}`).toBeGreaterThan(0);
      expect(entry?.testFile, `missing test file for ${category}`).toMatch(/^test\/.*\.test\.ts$/u);
      expect(entry?.evidence.length, `missing evidence for ${category}`).toBeGreaterThan(0);
    }
  });

  test('required categories have no unsupported API surfaces remaining', () => {
    const required = new Set<RequiredTextApiCategory>(REQUIRED_TEXT_API_CATEGORIES);
    const unsupported = TEXT_API_COVERAGE_MATRIX.filter((entry) =>
      required.has(entry.category as RequiredTextApiCategory)
      && (entry.status === 'missing' || entry.status === 'partial')
    );

    expect(unsupported.map((entry) => entry.category)).toEqual([]);
    expect(unsupported.every((entry) => entry.evidence.some((line) => /Needs|no semantic endpoint|not yet/iu.test(line)))).toBe(true);
  });

  test('coverage report exposes complete required playability coverage', () => {
    const report = getCoverageStatus();

    expect(report.exportedMapCount).toBeGreaterThan(0);
    expect(report.requiredCategories).toBe(REQUIRED_TEXT_API_CATEGORIES.length);
    expect(report.totalCategories).toBeGreaterThanOrEqual(report.requiredCategories);
    expect(report.missingRequiredCategories).toBe(0);
    expect(report.partialRequiredCategories).toBe(0);
    expect(report.coveredRequiredCategories).toBe(report.requiredCategories);
    expect(report.coveredRequiredCategories + report.partialRequiredCategories + report.missingRequiredCategories).toBe(report.requiredCategories);
  });
});
