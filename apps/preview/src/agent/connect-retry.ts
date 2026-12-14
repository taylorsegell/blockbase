/** Host error codes worth one immediate retry: a cold adapter can outlast the host's setup limit once. */
const RETRYABLE = new Set(['adapter_unavailable']);

export function isRetryableConnectError(error: unknown) {
  return error instanceof Error && RETRYABLE.has(error.message);
}

/** Runs `attempt`; on a retryable failure runs it exactly once more. Never loops beyond one retry. */
export async function retryOnce<T>(attempt: () => Promise<T>, retryable: (error: unknown) => boolean = isRetryableConnectError): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!retryable(error)) throw error;
    return attempt();
  }
}
