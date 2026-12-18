export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/**
 * Same-origin JSON request. Errors are surfaced as ApiError with the
 * server's `{error}` message when present.
 */
export async function api(path, { method = 'GET', body, signal, headers } = {}) {
  let res;
  const baseHeaders =
    body !== undefined
      ? { 'Content-Type': 'application/json', Accept: 'application/json' }
      : { Accept: 'application/json' };
  try {
    res = await fetch(path, {
      method,
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: headers ? { ...baseHeaders, ...headers } : baseHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new ApiError('Can’t reach the server. Check your connection and try again.', 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = (data && typeof data.error === 'string' && data.error) || `Something went wrong (${res.status}).`;
    throw new ApiError(message, res.status);
  }
  return data;
}
