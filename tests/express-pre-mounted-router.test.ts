import express, { Express } from 'express';
import { test, expect, describe, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

import OpenAPM, { getMetricClient } from '../src/OpenAPM';
import prom from 'prom-client';

describe('REDMiddleware with a router configured before mounting', () => {
  let openapm: OpenAPM;
  let app: Express;

  const getMetrics = async () => {
    const client = getMetricClient();
    return client.register.getMetricsAsJSON();
  };

  beforeAll(async () => {
    openapm = new OpenAPM({});
    openapm.instrument('express');

    app = express();

    // A sub-router that gets its own middleware before it is ever mounted on
    // the app. This makes the sub-router's `.use()` the first one called,
    // process-wide.
    const router = express.Router();
    router.use((req, res, next) => next());
    router.get('/:id', (req, res) => res.status(200).send(req.params.id));

    app.use('/api/router', router);

    // A route registered directly on the app, outside the sub-router.
    app.get('/health', (req, res) => res.status(200).send('ok'));

    await request(app).get('/api/router/123');
    await request(app).get('/health');
  });

  afterAll(async () => {
    openapm.metricsServer?.close(() => {
      prom.register.clear();
    });
  });

  test('records requests handled directly by the app, not only by the pre-configured router', async () => {
    const parsedData = await getMetrics();
    const metric = parsedData.find((m) => m.name === 'http_requests_total');

    expect(
      metric?.values.find((m) => m.labels.path === '/health')?.value
    ).toBe(1);
  });

  test('still records requests handled by the pre-configured router', async () => {
    const parsedData = await getMetrics();
    const metric = parsedData.find((m) => m.name === 'http_requests_total');

    expect(
      metric?.values.find((m) => m.labels.path === '/api/router/:id')?.value
    ).toBe(1);
  });
});
