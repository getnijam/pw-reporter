import { defineConfig } from '@playwright/test';

// Unit tests for the reporter itself, run with the Playwright Test runner that is
// already a dev dependency. They only exercise src/ in Node: no browser is launched.
export default defineConfig({
  testDir: './test',
  reporter: 'list',
});
