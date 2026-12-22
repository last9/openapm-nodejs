import express, { Express, Request, Response } from 'express';
import { test, expect, describe, beforeAll, afterAll } from 'vitest';

import OpenAPM, { getMetricClient } from '../src/OpenAPM';
import { makeRequest } from './utils';

// https://github.com/last9/openapm-nodejs/issues/49
describe('Masks the params in the path a router is mounted on', () => {
  let openapm: OpenAPM;
  let app: Express;

  const ok = (_req: Request, res: Response) => {
    res.sendStatus(200);
  };

  /** Requests each URL and returns the new values of the path label. */
  const pathsFor = async (...urls: string[]) => {
    const metric = getMetricClient().register.getSingleMetric(
      'http_requests_total'
    )!;
    metric.reset();
    for (const url of urls) {
      await makeRequest(app, url);
    }
    const { values } = await metric.get();
    return values.map(({ labels }) => labels.path);
  };

  beforeAll(() => {
    openapm = new OpenAPM({ enableMetricsServer: false });
    openapm.instrument('express');

    app = express();
    app.use(express.json());

    const tokens = express.Router({ mergeParams: true });
    tokens.get('/', ok);
    tokens.get('/:tokenId', ok);

    const org = express.Router();
    org.get('/', ok);
    org.use('/tokens', tokens);
    org.use('/teams/:teamId/', tokens);
    app.use('/org/:orgId', org);

    const subApp = express();
    subApp.get('/users/:userId', ok);
    app.use('/tenants/:tenantId', subApp);

    app.use('/static', tokens);

    // Both mounts match /shop/admin. The first one passes the request on.
    app.use('/shop/:shopId', (_req, _res, next) => next());
    app.use('/shop/admin', tokens);

    app.use('/:lang(en|fr)?', express.Router().get('/about', ok));
    app.use(['/v1/:id', '/v2/:id'], tokens);
  });

  afterAll(async () => {
    await openapm.shutdown();
  });

  test('one path for every value of the param', async () => {
    expect(
      await pathsFor(
        '/org/10/tokens/1',
        '/org/11/tokens/2',
        '/org/107/tokens/3'
      )
    ).toEqual(['/org/:orgId/tokens/:tokenId']);
  });

  test('the root route of the router', async () => {
    expect(await pathsFor('/org/10', '/org/11/')).toEqual(['/org/:orgId/']);
  });

  test('a param in the path of a nested router', async () => {
    expect(await pathsFor('/org/10/teams/7/3', '/org/11/teams/8/4')).toEqual([
      '/org/:orgId/teams/:teamId/:tokenId'
    ]);
  });

  test('a value that is also part of the path', async () => {
    expect(await pathsFor('/org/org/tokens/tokens')).toEqual([
      '/org/:orgId/tokens/:tokenId'
    ]);
  });

  test('a mounted app', async () => {
    expect(await pathsFor('/tenants/a/users/1', '/tenants/b/users/2')).toEqual([
      '/tenants/:tenantId/users/:userId'
    ]);
  });

  test('a path without params stays as it is', async () => {
    expect(await pathsFor('/static/1')).toEqual(['/static/:tokenId']);
  });

  test('the mount that handled the request, when several match', async () => {
    expect(await pathsFor('/shop/admin/1')).toEqual(['/shop/admin/:tokenId']);
  });

  test('an optional param, with and without a value', async () => {
    expect(await pathsFor('/en/about', '/about')).toEqual([
      '/:lang(en|fr)?/about',
      '/about'
    ]);
  });

  test('a list of paths is left as it was', async () => {
    expect(await pathsFor('/v2/5/1')).toEqual(['/v2/5/:tokenId']);
  });
});
