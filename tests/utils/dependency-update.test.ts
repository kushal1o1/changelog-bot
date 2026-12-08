import { describe, expect, test } from '@jest/globals';
import { isDependencyUpdateTitle } from '@/utils/dependency-update.js';

describe('isDependencyUpdateTitle', () => {
  describe('conventional dependency scopes', () => {
    test.each([
      'chore(deps): Update dependency prettier to v3.8.0 #113',
      'chore(deps-dev): bump @types/node from 18 to 20',
      'chore(deps-prod): upgrade react',
      'CHORE(DEPS): update lodash',
      'chore(Deps-Dev): update vite',
      'chore(DEPS-PROD): update express',
      'chore(dependencies): update packages',
      'CHORE(DEPENDENCY): update lodash',
      'chore(dependency)!: drop lodash 3 support',
      'chore(api, dependency): update lodash',
    ])('detects dependency scope in "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(true);
    });
  });
  describe('dependency update bots', () => {
    test.each([
      'Dependabot: update packages',
      'Renovate: update packages',
      'DEPENDABOT: refresh packages',
      'renovate: update lodash',
      'chore: update packages by depsbot',
      'chore: update packages by depbot',
    ])('detects dependency bot in "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(true);
    });
  });

  describe('dependency keywords and update actions', () => {
    test.each([
      'deps: update lockfile',
      'chore: update dependencies',
      'chore: bump dependencies',
      'chore: upgrade dependencies',
      'chore: pin dependencies',
      'chore: refresh deps',
      'chore: regenerate dependencies lockfile',
    ])('detects dependency update action in "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(true);
    });
  });

  describe('singular dependency keyword with version hints', () => {
    test.each([
      'chore: bump dependency lodash from 4 to 5',
      'chore: update dependency lodash to v5',
      'chore: upgrade dependency react to 19.0.0',
      'chore: update dependency vite to v6.1.2',
    ])('detects dependency version hint in "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(true);
    });
  });

  describe('standard dependency bump titles', () => {
    test.each([
      'Bump vite from 5.0.0 to 5.1.0',
      'Bump @types/node from 18 to 20',
      'Bump @babel/core from 7.20.0 to 7.21.0',
      'Bump lodash from v4.0.0 to v4.1.0',
      'BUMP react FROM 18 TO 19',
    ])('detects standard dependency bump in "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(true);
    });
  });

  describe('non-dependency updates', () => {
    test.each([
      'chore: update dependency resolver',
      'docs: update README',
      'feat: update dashboard',
      'fix: upgrade authentication logic',
      'chore: update dependency graph',
      'chore: inspect dependencies',
      'chore: update lockfile',
      'Bump vite',
      'feat: add dependency resolver',
      'chore: update dependency lodash',
    ])('ignores non-dependency title "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(false);
    });
  });

  describe('empty and whitespace-only titles', () => {
    test.each(['', ' ', '   ', '\t', '\n'])(
      'ignores empty or whitespace title "%s"',
      (title) => {
        expect(isDependencyUpdateTitle(title)).toBe(false);
      },
    );
  });

  describe('changelog bullet prefixes', () => {
    test.each([
      ['- chore(deps): update lodash', true],
      ['- chore(dependency): update lodash', true],
      ['- Bump @types/node from 18 to 20', true],
      ['- docs: update README', false],
      ['- chore: update dependency resolver', false],
    ])('classifies changelog bullet "%s" as %s', (title, expected) => {
      expect(isDependencyUpdateTitle(title)).toBe(expected);
    });
  });
  test('recognizes the singular dependency scope without a version hint', () => {
    // A dependency scope marks the title on its own. The singular word in
    // the title body still needs a version hint.
    expect(isDependencyUpdateTitle('chore(dependency): update lodash')).toBe(
      true,
    );
    expect(isDependencyUpdateTitle('chore: update dependency lodash')).toBe(
      false,
    );
  });

  describe('dependency scope boundary', () => {
    test.each([
      'chore(dep): update lodash',
      'chore(dependent): update lodash',
      'chore(dependence): update lodash',
      'chore(dependencie): update lodash',
      'chore(dependencys): update lodash',
      'chore(independency): update lodash',
      'chore(dependencyx): update lodash',
      'chore(api): update lodash',
    ])('ignores near-miss or unrelated scope in "%s"', (title) => {
      expect(isDependencyUpdateTitle(title)).toBe(false);
    });

    test.each([
      'chore(dependency-graph): update lodash',
      'chore(dependencies-graph): update lodash',
      'chore(deps-tree): update lodash',
    ])('matches hyphenated dependency scope "%s"', (title) => {
      // The plural and deps already match a hyphenated scope through the
      // word boundary, and the singular follows the same rule. Stricter
      // scope matching can be its own change.
      expect(isDependencyUpdateTitle(title)).toBe(true);
    });
  });
});
