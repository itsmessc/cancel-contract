// An ordinary Node HTTP handler. The app owns cancellation propagation;
// CancelContract only supplies the test dependency URL.
export function createApp({ searchUrl, broken = false }) {
  return async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method !== 'GET' || path !== '/api/search') {
      res.writeHead(404).end('Not found');
      return;
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableFinished && !broken) controller.abort();
    };
    res.once('close', onClose);
    try {
      const upstream = await fetch(searchUrl, { signal: controller.signal });
      const body = await upstream.text();
      if (!res.destroyed) {
        res.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') ?? 'text/plain'
        });
        res.end(body);
      }
    } catch {
      if (!res.destroyed && !res.headersSent) res.writeHead(502).end('Upstream failed');
      else if (!res.destroyed) res.destroy();
    } finally {
      res.off('close', onClose);
    }
  };
}
