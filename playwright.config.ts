import { defineConfig } from '@playwright/test';
import fs from 'node:fs';

const chromeExecutable =
  process.env.PLAYWRIGHT_CHROME_PATH ||
  (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);

const config = {
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: 'list' as const,
  use: {
    baseURL: process.env.BASE_URL || 'http://127.0.0.1:5173',
    trace: 'on-first-retry' as const,
    launchOptions: {
      ...(chromeExecutable ? { executablePath: chromeExecutable } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    },
  },
  ...(!process.env.BASE_URL
    ? {
        webServer: {
          command: 'pnpm --filter @arcana/web run dev --port 5173',
          port: 5173,
          reuseExistingServer: !process.env.CI,
        },
      }
    : {}),
  projects: [
    {
      name: 'desktop',
      use: {
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'phone',
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
      },
    },
  ],
};

export default defineConfig(config);
