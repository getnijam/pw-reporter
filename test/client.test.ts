import { expect, test } from '@playwright/test';
import { NijamClient } from '../src/client.js';
import { limitNotice } from '../src/limit.js';

// What the API answers at the monthly test limit (HTTP 402).
const LIMIT_BODY = JSON.stringify({
  error: {
    code: 'USAGE_LIMIT_REACHED',
    message: 'Monthly test limit reached for this organization.',
    details: { limit: 100, tests: 112, resetsAt: '2026-12-15T00:00:00.000Z' },
  },
});
// Older API versions: same status, no `details`.
const NO_DETAILS_BODY = JSON.stringify({
  error: { code: 'USAGE_LIMIT_REACHED', message: 'Monthly test limit reached.' },
});

const REACHED = 'Monthly test limit reached for this organization';
const NOT_RECORDED = 'Results past the limit were not recorded.';
const SELF_HOST =
  'Your test run is unaffected. No limit on your own instance: https://nijam.dev/self-host';

interface Call {
  method: string;
  url: string;
}

const realFetch = globalThis.fetch;
const realWarn = console.warn;

let calls: Call[];
let logged: string[];
let respond: () => Response;

function limitResponse(body: string = LIMIT_BODY): Response {
  return new Response(body, { status: 402 });
}

test.beforeEach(() => {
  calls = [];
  logged = [];
  respond = () => new Response('{"ok":true}', { status: 200 });
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input) });
    return respond();
  }) as typeof fetch;
  console.warn = (...args: unknown[]) => {
    logged.push(args.join(' '));
  };
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

test('on nijam.dev a 402 logs all three lines, each prefixed once', async () => {
  respond = limitResponse;
  const client = new NijamClient('key');

  await client.sendExecutions('run-1', []);

  expect(logged).toEqual([
    `[nijam] ${REACHED} (112 of 100).`,
    `[nijam] ${NOT_RECORDED} Reporting resumes Dec 15, 2026.`,
    `[nijam] ${SELF_HOST}`,
  ]);
});

test('on another host the nijam.dev line is left out', async () => {
  respond = limitResponse;
  const client = new NijamClient('key', 'https://nijam.example.com');

  await client.sendExecutions('run-1', []);

  expect(logged).toEqual([
    `[nijam] ${REACHED} (112 of 100).`,
    `[nijam] ${NOT_RECORDED} Reporting resumes Dec 15, 2026.`,
  ]);
});

test('a 402 with no details falls back to the short lines', async () => {
  respond = () => limitResponse(NO_DETAILS_BODY);
  const client = new NijamClient('key');

  await client.sendExecutions('run-1', []);

  expect(logged).toEqual([`[nijam] ${REACHED}.`, `[nijam] ${NOT_RECORDED}`, `[nijam] ${SELF_HOST}`]);
});

test('a 402 with a non-JSON body falls back to the short lines', async () => {
  respond = () => limitResponse('<html><body>402 Payment Required</body></html>');
  const client = new NijamClient('key', 'http://localhost:8787');

  await client.sendExecutions('run-1', []);

  expect(logged).toEqual([`[nijam] ${REACHED}.`, `[nijam] ${NOT_RECORDED}`]);
});

test('after the first 402 results are skipped silently, the run is still finalized', async () => {
  respond = limitResponse;
  const client = new NijamClient('key');
  expect(client.limitReached).toBe(false);

  await client.sendExecutions('run-1', []);
  expect(client.limitReached).toBe(true);
  expect(calls).toHaveLength(1);
  expect(logged).toHaveLength(3);

  await client.sendExecutions('run-1', []);
  await client.uploadSource('run-1', 'a.spec.ts', 'test()');
  await client.plan('run-1', { plannedTotal: 1, plannedFiles: ['a.spec.ts'] });
  // The file does not exist: a skipped upload must not even open it.
  await client.uploadArtifact('run-1', 'exec-1', 'trace', '/nonexistent/trace.zip', 'application/zip');
  expect(calls).toHaveLength(1);
  expect(logged).toHaveLength(3);

  respond = () => new Response('{"ok":true}', { status: 200 });
  await client.finalizeRun('run-1', {
    status: 'passed',
    finishedAt: '2026-12-09T10:00:00.000Z',
    stats: { total: 1, passed: 1, failed: 0, skipped: 0, flaky: 0 },
  });
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual({ method: 'PATCH', url: 'https://api.nijam.dev/v1/runs/run-1' });
  expect(logged).toHaveLength(3);
});

test('two batches answered 402 at the same time log once', async () => {
  respond = limitResponse;
  const client = new NijamClient('key');

  await Promise.all([client.sendExecutions('run-1', []), client.sendExecutions('run-1', [])]);

  expect(calls).toHaveLength(2);
  expect(logged).toHaveLength(3);
});

test('other error statuses keep their one-line warning and do not stop reporting', async () => {
  respond = () => new Response('nope', { status: 500 });
  const client = new NijamClient('key');

  await client.sendExecutions('run-1', []);
  await client.sendExecutions('run-1', []);

  expect(client.limitReached).toBe(false);
  expect(calls).toHaveLength(2);
  expect(logged).toEqual([
    '[nijam] POST /v1/runs/run-1/executions → 500',
    '[nijam] POST /v1/runs/run-1/executions → 500',
  ]);
});

function body(details: unknown): string {
  return JSON.stringify({ error: { code: 'USAGE_LIMIT_REACHED', details } });
}

test('limitNotice: missing tests shows the limit on both sides', () => {
  const lines = limitNotice(body({ limit: 100 }), 'https://selfhosted.test');
  expect(lines).toEqual([`${REACHED} (100 of 100).`, NOT_RECORDED]);
});

test('limitNotice: missing limit drops the parentheses', () => {
  const lines = limitNotice(body({ tests: 112 }), 'https://selfhosted.test');
  expect(lines).toEqual([`${REACHED}.`, NOT_RECORDED]);
});

test('limitNotice: wrongly typed details are ignored', () => {
  const lines = limitNotice(
    body({ limit: '100', tests: null, resetsAt: 1765756800000 }),
    'https://selfhosted.test',
  );
  expect(lines).toEqual([`${REACHED}.`, NOT_RECORDED]);
});

test('limitNotice: the reset date is the UTC date, with no leading zero', () => {
  const resumes = (resetsAt: string): string | undefined =>
    limitNotice(body({ limit: 100, resetsAt }), 'https://selfhosted.test')[1];

  expect(resumes('2027-01-05T00:00:00.000Z')).toBe(`${NOT_RECORDED} Reporting resumes Jan 5, 2027.`);
  // 02:00 at +05:30 is still the 14th in UTC.
  expect(resumes('2026-12-15T02:00:00+05:30')).toBe(`${NOT_RECORDED} Reporting resumes Dec 14, 2026.`);
  expect(resumes('2026-12-15')).toBe(`${NOT_RECORDED} Reporting resumes Dec 15, 2026.`);
});

test('limitNotice: an unparseable reset date is left out', () => {
  for (const resetsAt of ['', 'soon', '2026-13-45T00:00:00.000Z', '2026-12-15T00:00:00']) {
    const lines = limitNotice(body({ limit: 100, resetsAt }), 'https://selfhosted.test');
    expect(lines[1]).toBe(NOT_RECORDED);
  }
});

test('limitNotice: only nijam.dev and its subdomains get the self-host line', () => {
  const count = (apiUrl: string): number => limitNotice(LIMIT_BODY, apiUrl).length;

  expect(count('https://api.nijam.dev')).toBe(3);
  expect(count('https://nijam.dev')).toBe(3);
  expect(count('https://API.NIJAM.DEV/')).toBe(3);
  expect(count('https://notnijam.dev')).toBe(2);
  expect(count('https://nijam.dev.example.com')).toBe(2);
  expect(count('http://localhost:8787')).toBe(2);
  expect(count('not a url')).toBe(2);
});

test('limitNotice: odd JSON bodies never throw', () => {
  for (const raw of ['', 'null', '[]', '"402"', '{"error":null}', '{"error":{"details":[]}}']) {
    expect(limitNotice(raw, 'https://selfhosted.test')).toEqual([`${REACHED}.`, NOT_RECORDED]);
  }
});
