#!/usr/bin/env node

import { runCli } from './index.js';
import { mapErrorToExitCode } from '@/lib/errors.js';
import { isError } from '@/utils/is.js';

// WHY: Splitting the executable wrapper keeps the shebang intact without polluting the reusable CLI module.
runCli().catch((error) => {
  console.error(isError(error) ? error.message : error);
  // Let stderr flush when the caller captures it through a pipe.
  process.exitCode = mapErrorToExitCode(error);
});
