import { expect, test } from '@playwright/test';

test('TC-STR-015 leaves the exhausted reconnect status visible until operator action', async ({
  page,
}) => {
  await page.goto('./');
  await expect(page.locator('#metric-accepted')).toHaveText('85');
  await page.getByRole('tab', { name: 'Configuration' }).click();
  await page.clock.install();
  await page.evaluate(() => {
    class UnavailableSocket extends EventTarget {
      readonly readyState = 3;
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new CloseEvent('close', { code: 1006 })));
      }
      close() {}
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: UnavailableSocket });
  });
  await page.locator('#stream-connect').click();
  await page.clock.runFor(65_000);
  await expect(page.locator('#stream-state')).toHaveText('Reconnect limit reached');
  await page.clock.runFor(3_000);
  await expect(page.locator('#stream-state')).toHaveText('Reconnect limit reached');
  await page.locator('#stream-disconnect').click();
  await expect(page.locator('#stream-state')).toHaveText('Disconnected');
});
