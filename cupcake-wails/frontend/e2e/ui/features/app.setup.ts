import { expect, test as setup } from '@playwright/test';

import { MISSING_ENV, MISSING_ENV_REASON, startFeaturesApp } from '../../helpers/features-app';
import * as mcp from '../../helpers/mcp-client';

setup.skip(MISSING_ENV, MISSING_ENV_REASON);

setup('start the app with a fresh backend and sign in as the admin', async () => {
  setup.setTimeout(15 * 60 * 1000);
  await startFeaturesApp();
  expect(await mcp.evaluate("return !!localStorage.getItem('ccvAccessToken');", 'main')).toBe(true);
});
