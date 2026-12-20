// A stand-in for Playwright's chromium, page and response objects: enough of
// their surface for the browser session, scripted per test.
//   routes: url -> list of { status, title?, html?, headers?, missingStyles? }, served in order
//   (missingStyles: stylesheet links on the page that failed to load)
//   personLoads: responses that a person's actions in the window produce
export function createFakeBrowser({ routes = {}, personLoads = [] } = {}) {
  const served = {};
  const mainFrame = {};
  let current = { title: "", html: "", url: "about:blank" };

  function response(spec, url) {
    current = { title: spec.title ?? "", html: spec.html ?? "<html></html>", url, missingStyles: spec.missingStyles ?? [] };
    const headers = { "content-type": "text/html", ...(spec.headers ?? {}) };
    return {
      status: () => spec.status ?? 200,
      headers: () => headers,
      headerValue: async (name) => headers[name] ?? null,
      text: async () => current.html,
      frame: () => mainFrame,
      request: () => ({ isNavigationRequest: () => true })
    };
  }

  const listeners = {};
  const page = {
    on: (event, handler) => {
      (listeners[event] ??= []).push(handler);
    },
    goto: async (url) => {
      const list = routes[url] ?? [{ status: 200 }];
      const index = Math.min(served[url] ?? 0, list.length - 1);
      served[url] = (served[url] ?? 0) + 1;
      const spec = list[index];
      // Like Chromium: a stylesheet that fails to load fires requestfailed.
      for (const sheet of spec.missingStyles ?? []) {
        for (const handler of listeners.requestfailed ?? []) {
          handler({ url: () => sheet, resourceType: () => "stylesheet" });
        }
      }
      return response(spec, url);
    },
    waitForLoadState: async () => {},
    title: async () => current.title,
    content: async () => current.html,
    url: () => current.url,
    mainFrame: () => mainFrame,
    locator: () => ({ first: () => ({ isVisible: async () => false }) }),
    setViewportSize: async () => {},
    evaluate: async () => "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.37 Safari/537.36",
    setContent: async (html) => {
      current = { title: "", html, url: "about:blank" };
    },
    close: async () => {},
    waitForResponse: async (_predicate, { timeout } = {}) => {
      const next = personLoads.shift();
      if (next == null) {
        throw new Error(`Timeout ${timeout}ms exceeded`);
      }
      return response(next, next.url ?? current.url);
    }
  };

  const context = { pages: () => [page], newPage: async () => page, close: async () => {} };
  const launches = [];
  const chromium = {
    launchPersistentContext: async (profileDir, options) => {
      launches.push(options);
      return context;
    }
  };

  return {
    page,
    launches,
    loadModules: async () => ({ chromium, AxeBuilder: class {} }),
    served
  };
}
