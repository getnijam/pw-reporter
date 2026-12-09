/**
 * The notice printed when the API answers HTTP 402: the organization has used up its
 * monthly test results. Built from the response body, which may carry no `details`
 * (older API) or not be JSON at all (a proxy's error page), so nothing here throws.
 */

const SELF_HOST_URL = 'https://nijam.dev/self-host';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// An ISO 8601 date, or a date and time with an explicit zone (the shape the API sends).
// Anything looser is treated as missing: `Date` reads a zone-less time as local time.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/;

interface LimitDetails {
  limit?: number;
  tests?: number;
  resetsAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Read `error.details` out of a 402 body. Every field is optional. */
function parseDetails(body: string): LimitDetails {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return {};
  }
  const error = isRecord(parsed) ? parsed.error : undefined;
  const details = isRecord(error) ? error.details : undefined;
  if (!isRecord(details)) return {};
  return {
    limit: finiteNumber(details.limit),
    tests: finiteNumber(details.tests),
    resetsAt: typeof details.resetsAt === 'string' ? details.resetsAt : undefined,
  };
}

/** `2026-12-15T00:00:00.000Z` becomes `Dec 15, 2026` (the UTC date). */
function formatResetDate(resetsAt: string | undefined): string | undefined {
  if (!resetsAt || !ISO_DATE.test(resetsAt)) return undefined;
  const date = new Date(resetsAt);
  if (Number.isNaN(date.getTime())) return undefined;
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/** Whether the API is nijam.dev's own. A self-hosted instance must not advertise it. */
function isNijamDev(apiUrl: string): boolean {
  try {
    const host = new URL(apiUrl).hostname;
    return host === 'nijam.dev' || host.endsWith('.nijam.dev');
  } catch {
    return false;
  }
}

/**
 * The lines to log (without the `[nijam]` prefix, the logger adds it) for a 402
 * response `body` from the API at `apiUrl`.
 */
export function limitNotice(body: string, apiUrl: string): string[] {
  const { limit, tests, resetsAt } = parseDetails(body);
  const usage = limit === undefined ? '' : ` (${tests ?? limit} of ${limit})`;
  const resetDate = formatResetDate(resetsAt);
  const resumes = resetDate ? ` Reporting resumes ${resetDate}.` : '';

  const lines = [
    `Monthly test limit reached for this organization${usage}.`,
    `Results past the limit were not recorded.${resumes}`,
  ];
  if (isNijamDev(apiUrl)) {
    lines.push(`Your test run is unaffected. No limit on your own instance: ${SELF_HOST_URL}`);
  }
  return lines;
}
