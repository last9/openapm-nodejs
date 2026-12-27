import * as os from 'os';
import type * as Express from 'express';
import { isWrapped, wrap } from '../shimmer';
import type OpenAPM from '../OpenAPM';
import { Server } from 'http';
import { AsyncLocalStorage } from 'async_hooks';
import type { HTTPRequestStore } from '../async-local-storage.http';

// `lazyrouter()` and the `_router` it creates are Express internals, not
// part of the public `Application`/`Router` typings.
type ApplicationWithLazyRouter = Express.Application & {
  lazyrouter: () => void;
  _router?: Express.Router;
};

export const instrumentExpress = (
  express: typeof Express,
  redMiddleware: Express.RequestHandler,
  openapm: OpenAPM
) => {
  const application = express.application as ApplicationWithLazyRouter;

  // Attach the RED middleware to each app's own router the moment Express
  // creates it (`lazyrouter()` runs on an app's first route/middleware
  // registration, via `.use()`, `.get()`, `.post()`, etc.). Wrapping
  // `Router.prototype.use` instead would race with any sub-router that gets
  // its own middleware before being mounted on the app: whichever router's
  // `.use()` happened to run first, process-wide, would get the RED
  // middleware, leaving the app's own routes unrecorded.
  if (!isWrapped(application, 'lazyrouter')) {
    wrap(application, 'lazyrouter', (original) => {
      return function wrappedLazyrouter(this: ApplicationWithLazyRouter) {
        const hadRouter = !!this._router;
        original.apply(this);
        if (!hadRouter) {
          this._router!.use(redMiddleware);
        }
      };
    });
  }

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
