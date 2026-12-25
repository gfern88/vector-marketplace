import {defineConfig} from '@playwright/test';
const external = process.env.VECTOR_UI_URL;
const password = process.env.VECTOR_TEST_PASSWORD;
export default defineConfig({
  testDir: './Tests/integration',
  outputDir: 'build/test-results',
  workers: 1,
  testMatch: '**/*.spec.ts',
  use: {
    channel: process.env.VECTOR_CHROME_CHANNEL,
    httpCredentials: password ? {username:'preview', password} : undefined,
  },
  webServer: external ? undefined : {
    command: 'node apps/api/server.ts',
    url: 'http://127.0.0.1:3052/healthz',
    env: {PORT:'3052', HOST:'127.0.0.1', VECTOR_DATA_DIR:'build/ui-fixture'},
  }
});
