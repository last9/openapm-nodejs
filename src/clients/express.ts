import * as os from 'os';
import type * as Express from 'express';
import { isWrapped, wrap } from '../shimmer';
import type OpenAPM from '../OpenAPM';
import { Server } from 'http';
import { AsyncLocalStorage } from 'async_hooks';
import type { HTTPRequestStore } from '../async-local-storage.http';

interface Layer {
  /** The part of the URL that the layer matched. */
  path?: string;
}

/** The path that each layer was mounted on, as in `app.use(path, router)`. */
const mountPaths = new WeakMap<Layer, string>();

/** For each request, the values `req.baseUrl` has had and the same path with its params masked. */
const maskedBaseUrls = new WeakMap<object, Map<string, string>>();

const withoutTrailingSlash = (path: string) => path.replace(/\/+$/, '');

/**
 * `req.baseUrl` with its params masked: `/org/:orgId` instead of `/org/10`. Express only keeps
 * the URL that was requested, so this is known for the apps instrumented with
 * `instrumentExpress`. For the others it is `req.baseUrl`.
 */
export const getMaskedBaseUrl = (req: Express.Request) =>
  maskedBaseUrls.get(req)?.get(req.baseUrl) ?? req.baseUrl;

/** Called when a request reaches a layer, before Express adds the layer's path to `req.baseUrl`. */
const trackBaseUrl = (req: Express.Request, layer: Layer) => {
  const mountPath = mountPaths.get(layer);
  const matched = withoutTrailingSlash(layer.path ?? '');
  // An optional param can match nothing, and then `req.baseUrl` doesn't change.
  if (typeof mountPath === 'undefined' || matched === '') {
    return;
  }
  const masked = getMaskedBaseUrl(req) + withoutTrailingSlash(mountPath);
  if (!maskedBaseUrls.has(req)) {
    maskedBaseUrls.set(req, new Map());
  }
  maskedBaseUrls.get(req)!.set(req.baseUrl + matched, masked);
};

export const instrumentExpress = (
  express: typeof Express,
  redMiddleware: Express.RequestHandler,
  openapm: OpenAPM
) => {
  let redMiddlewareAdded = false;

  const routerProto = express.Router as unknown as Express.Router['prototype'];

  wrap(routerProto, 'use', (original) => {
    return function wrappedUse(
      this: typeof original,
      ...args: Parameters<typeof original>
    ) {
      if (!redMiddlewareAdded) {
        original.apply(this, [redMiddleware]);
        redMiddlewareAdded = true;
      }
      const layersBefore = this.stack.length;
      const result = original.apply(this, args);
      // A list of paths or a RegExp has no single path to show, so those are left as they are.
      if (typeof args[0] === 'string') {
        for (const layer of this.stack.slice(layersBefore)) {
          mountPaths.set(layer, args[0]);
        }
      }
      return result;
    };
  });

  // Express calls this for every layer that a request matches
  wrap(routerProto, 'process_params', (original) => {
    return function wrappedProcessParams(
      this: typeof original,
      layer: Layer,
      called: unknown,
      req: Express.Request,
      ...rest: unknown[]
    ) {
      trackBaseUrl(req, layer);
      return original.call(this, layer, called, req, ...rest);
    };
  });

  if (!isWrapped(express.application, 'listen')) {
    wrap(
      express.application,
      'listen',
      function (
        original: (typeof Express)['application']['listen']['prototype']
      ) {
        return function (
          this: typeof original,
          ...args: Parameters<typeof original>
        ) {
          openapm.emit('application_started', {
            timestamp: new Date().toISOString(),
            event_name: `${openapm.program}_app`,
            event_state: 'start',
            entity_type: 'app',
            workspace: os.hostname(),
            namespace: openapm.environment,
            data_source_name: openapm.levitateConfig?.dataSourceName ?? ''
          });
          const server = original.apply(this, args) as Server;
          return server;
        };
      }
    );
  }
};
