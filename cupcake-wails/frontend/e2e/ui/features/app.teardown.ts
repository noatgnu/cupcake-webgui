import { expect, test as teardown } from '@playwright/test';

import { stopFeaturesApp } from '../../helpers/features-app';

teardown('quit the app and leave nothing it started running', async () => {
  teardown.setTimeout(3 * 60 * 1000);
  const { quit, leftovers } = await stopFeaturesApp();
  expect(quit, 'the app did not quit within 90 seconds').toBe(true);
  expect(leftovers, 'processes the app started were still running').toEqual([]);
});
