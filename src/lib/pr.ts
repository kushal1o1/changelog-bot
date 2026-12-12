import { Octokit } from 'octokit';
import { execFileSync } from 'node:child_process';
import {
  DEFAULT_CHANGELOG_FILE,
  EXEC_OPTS,
  GIT_REMOTE,
} from '@/constants/git.js';
import type { CreatePRParams } from '@/types/pr.js';
import { HttpError } from '@/types/http.js';
import { classifyGithubError } from '@/utils/github-error.js';
import { buildHttpError } from '@/utils/http.js';
import { isRecord } from '@/utils/is.js';

type GitArgs = readonly [string, ...string[]];
const INVALID_BRANCH_PUNCTUATION = ' ~^:?*[';

function runGit(args: GitArgs): void {
  execFileSync('git', args, EXEC_OPTS);
}

const fetchForGithubWrite: typeof fetch = async (input, init) => {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    const failure = new HttpError('GitHub API write', 'network');
    // Octokit uses this error name to avoid retrying a canceled request.
    if (error instanceof Error && error.name === 'AbortError') {
      failure.name = 'AbortError';
    }
    throw failure;
  }
  if (response.ok) return response;

  // Octokit reads every error body and uses specific rate-limit markers for
  // throttling. Pass it only fixed messages and validated retry headers.
  const failure = await buildHttpError(response, 'GitHub API write', {
    githubRateLimits: true,
    // Octokit checks for an explicit secondary limit before the primary headers.
    inspectSecondaryRateLimit: true,
  });
  if (response.status < 200) throw failure;
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const primaryLimitReached =
    failure.category === 'rate-limited' &&
    response.headers.get('x-ratelimit-remaining') === '0';
  if (primaryLimitReached) {
    headers.set('x-ratelimit-remaining', '0');
    const reset = response.headers.get('x-ratelimit-reset');
    if (reset && /^\d{1,10}$/.test(reset)) {
      headers.set('x-ratelimit-reset', reset);
    }
  }
  const retryAfterHeader = response.headers.get('retry-after');
  const retryAfterSeconds = Number(retryAfterHeader);
  if (
    retryAfterHeader &&
    failure.category === 'rate-limited' &&
    retryAfterSeconds >= 0 &&
    retryAfterSeconds <= Number.MAX_SAFE_INTEGER
  ) {
    headers.set('retry-after', String(retryAfterSeconds));
  }
  const message = failure.secondaryRateLimit
    ? 'GitHub API secondary rate limit exceeded'
    : failure.message;
  // Keep derived hints available to diagnostics without changing Octokit's delay.
  const body =
    response.status === 304
      ? null
      : JSON.stringify({
          message,
          retryAfter:
            failure.category === 'rate-limited'
              ? failure.retryAfter
              : undefined,
        });
  return new Response(body, { status: response.status, headers });
};

function githubWriteError(operation: string, error: unknown): HttpError {
  // Octokit wraps fetch failures in a synthetic 500. Use the typed cause to
  // distinguish a network failure from a response that actually returned 500.
  const failure = classifyGithubError(
    isRecord(error) && error.cause instanceof HttpError ? error.cause : error,
  );
  switch (failure.status) {
    case 'rate-limited':
      return new HttpError(
        operation,
        'rate-limited',
        failure.statusCode,
        failure.retryAfter,
      );
    case 'unauthenticated':
      return new HttpError(operation, 'authentication', failure.statusCode);
    default:
      return new HttpError(
        operation,
        failure.statusCode === undefined ? 'network' : 'http',
        failure.statusCode,
      );
  }
}

function hasInvalidBranchChars(branchName: string): boolean {
  for (const character of branchName) {
    const charCode = character.charCodeAt(0);
    if (charCode <= 0x1f || charCode === 0x7f) {
      return true;
    }
    if (INVALID_BRANCH_PUNCTUATION.includes(character)) {
      return true;
    }
  }
  return false;
}

function assertSafeBranchName(branchName: string): void {
  if (!branchName) {
    throw new Error('Invalid branch name: branch name must not be empty.');
  }
  if (branchName.startsWith('-')) {
    throw new Error(
      'Invalid branch name: branch name must not start with "-".',
    );
  }
  if (
    branchName.startsWith('/') ||
    branchName.endsWith('/') ||
    branchName.includes('//') ||
    branchName.includes('..') ||
    branchName.includes('@{') ||
    branchName.includes('\\') ||
    branchName.endsWith('.') ||
    hasInvalidBranchChars(branchName)
  ) {
    throw new Error(`Invalid branch name: "${branchName}" is not a valid ref.`);
  }

  const branchSegments = branchName.split('/');
  if (
    branchSegments.some(
      (segment) =>
        !segment ||
        segment.startsWith('.') ||
        segment.endsWith('.lock') ||
        segment.endsWith('.'),
    )
  ) {
    throw new Error(`Invalid branch name: "${branchName}" is not a valid ref.`);
  }
}

function assertSafeChangelogPath(changelogPath: string): void {
  if (!changelogPath) {
    throw new Error('Invalid changelog path: path must not be empty.');
  }
  if (changelogPath.includes('\0')) {
    throw new Error('Invalid changelog path: null byte is not allowed.');
  }
}

/**
 * Create a pull request that commits the changelog and pushes a new branch.
 * WHY: Use simple git CLI steps for predictability and to respect local hooks,
 * then create the PR via Octokit and optionally apply labels.
 * @param params PR creation inputs including repo info, branch, title, and body.
 * @returns The created pull request number.
 */
export async function createPR(params: CreatePRParams) {
  const {
    owner,
    repo,
    baseBranch,
    branchName,
    title,
    body,
    labels,
    token,
    changelogEntry,
  } = params;
  const octokit = new Octokit({
    auth: token,
    request: { fetch: fetchForGithubWrite },
  });
  const changelogPath = changelogEntry || DEFAULT_CHANGELOG_FILE;

  // WHY: These values originate from CLI/config inputs. Rejecting unsafe branch
  // refs here and terminating `git add` option parsing below prevents values
  // like `--force` or `--all` from being interpreted as git flags.
  assertSafeBranchName(branchName);
  assertSafeChangelogPath(changelogPath);

  // WHY: Use argv arrays instead of shell strings so paths and titles with
  // whitespace or quotes are passed to Git without manual escaping. The `--`
  // terminator keeps Git from treating changelog paths like `--all` as options.
  const commands: GitArgs[] = [
    ['checkout', '-b', branchName],
    ['add', '--', changelogPath],
    ['commit', '-m', title],
    ['push', GIT_REMOTE, branchName],
  ];
  for (const commandArgs of commands) runGit(commandArgs);

  const pullRequest = await octokit.rest.pulls
    .create({
      owner,
      repo,
      base: baseBranch,
      head: branchName,
      title,
      body,
    })
    .catch((error: unknown) => {
      throw githubWriteError('GitHub pull request creation', error);
    });

  if (labels?.length) {
    // WHY: Labels are managed via the issues API; PRs are issues under the hood.
    // Missing `issues: write` should not make changelog PR creation fail.
    try {
      await octokit.rest.issues.addLabels({
        owner,
        repo,
        issue_number: pullRequest.data.number,
        labels,
      });
    } catch (error) {
      console.warn(
        `Warning: ${githubWriteError('GitHub PR labeling', error).message}`,
      );
    }
  }
  return pullRequest.data.number;
}
