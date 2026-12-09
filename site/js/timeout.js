// AbortSignal.timeout() is missing from older Safari; this does the same job.
// Call clear() once the request has finished so the timer does not outlive it.
export function startTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('The request timed out.', 'TimeoutError')), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}
