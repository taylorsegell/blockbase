export const REVISION_STORE_ERROR_CODES = {
  locked: 'STORE_LOCKED',
  staleManifest: 'STORE_STALE_MANIFEST',
  recoveryFailed: 'STORE_RECOVERY_FAILED',
  batchFailed: 'STORE_BATCH_FAILED',
} as const;

export type RevisionStoreErrorCode = (typeof REVISION_STORE_ERROR_CODES)[keyof typeof REVISION_STORE_ERROR_CODES];

export class RevisionStoreError extends Error {
  readonly code: RevisionStoreErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: RevisionStoreErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'RevisionStoreError';
    this.code = code;
    this.details = details;
  }
}

export class RevisionLockError extends RevisionStoreError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(REVISION_STORE_ERROR_CODES.locked, message, details);
    this.name = 'RevisionLockError';
  }
}

export class StaleManifestError extends RevisionStoreError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(REVISION_STORE_ERROR_CODES.staleManifest, message, details);
    this.name = 'StaleManifestError';
  }
}

/** A batch update failed after its first write and was rolled back. `cause` is the first failure. */
export class ManifestBatchError extends RevisionStoreError {
  constructor(cause: unknown, restoreProblems: unknown[]) {
    super(REVISION_STORE_ERROR_CODES.batchFailed, 'The manifests could not all be updated.', {
      cause: cause instanceof Error ? cause.message : String(cause),
      restoreProblems: restoreProblems.map((problem) => (problem instanceof Error ? problem.message : String(problem))),
    });
    this.name = 'ManifestBatchError';
    this.cause = cause;
  }
}

// Short aliases make the typed errors convenient for callers without changing
// the stable error names or codes above.
export const LockError = RevisionLockError;
export const StaleRevisionError = StaleManifestError;
