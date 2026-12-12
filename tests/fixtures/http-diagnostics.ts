/** Synthetic content an upstream error may echo into its response. */
export const diagnosticLeakMarkers = [
  'synthetic-bearer-secret',
  'synthetic-url-password',
  'synthetic-query-secret',
  'synthetic-private-prompt',
  '::add-mask::',
  '::error::',
] as const;

/** Untrusted diagnostic with credentials, prompt text, and workflow commands. */
export const unsafeDiagnostic = [
  'Authorization: Bearer synthetic-bearer-secret',
  'https://user:synthetic-url-password@example.com/?key=synthetic-query-secret',
  'Prompt: synthetic-private-prompt',
  '\r\n::add-mask::fake\n::error::fake\u001b[0m',
].join('\n');
