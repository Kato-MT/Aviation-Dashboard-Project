import { expect, test } from '@playwright/test';

test('TC-STR-013 displays a receive-queue drop once alongside producer drops', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#metric-accepted')).toHaveText('85');
  await page.getByRole('tab', { name: 'Configuration' }).click();
  // Deliver one synchronous burst so exactly one message overflows the
  // workbench's 512-place receive queue. The producer separately reports three.
  await page.evaluate(() => {
    class SyntheticSocket extends EventTarget {
      readonly readyState = 1;
      constructor() {
        super();
        queueMicrotask(() => {
          this.dispatchEvent(new Event('open'));
          for (let sequence = 0; sequence < 513; sequence++) {
            const data = JSON.stringify({
              protocolVersion: '1.0.0',
              type: 'heartbeat',
              sourceId: 'synthetic-queue',
              sequence,
              timestamp: '2026-01-01T00:00:00.000Z',
              status: 'degraded',
              uptimeMs: sequence,
              queueDepth: 0,
              droppedMessages: 3,
            });
            this.dispatchEvent(new MessageEvent('message', { data }));
          }
        });
      }
      close() {
        this.dispatchEvent(new Event('close'));
      }
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: SyntheticSocket });
  });
  await page.locator('#stream-connect').click();
  await expect(page.locator('#health-messages')).toHaveText('512');
  await expect(page.locator('#health-dropped')).toHaveText('4');
  await page.locator('#stream-disconnect').click();
  await page.locator('#stream-demo').click();
  await expect(page.locator('#health-dropped')).toHaveText('0');
  await page.locator('#stream-disconnect').click();
});
