import { expect, test } from '@playwright/test';

test('TC-UI-018 keeps profile units, missing channels and observed zero distinct through replay and export', async ({
  page,
}) => {
  await page.goto('./');
  const document = {
    schemaVersion: 'telemetry.v1',
    profile: { id: 'generic-fixed-wing', version: '1.0.0' },
    sources: [
      {
        sourceId: 'fixed',
        units: {
          airspeed: 'kts',
          speed: 'kts',
          fuel: '%',
          altitude: 'ft',
          verticalRate: 'ft/min',
          vibration: 'g',
        },
      },
    ],
    samples: [
      {
        measurements: {
          airspeed: 700,
          speed: 31,
          fuel: 74,
          altitude: 900,
          verticalRate: 10,
          vibration: 0.2,
        },
        units: { airspeed: 'km/h' },
      },
      { measurements: { speed: 99, fuel: 73, altitude: 902, verticalRate: 9, vibration: 0.2 } },
      {
        measurements: {
          airspeed: 0,
          speed: 173,
          fuel: 72,
          altitude: 905,
          verticalRate: 11,
          vibration: 0.2,
        },
      },
    ].map((row, i) => ({
      sourceId: 'fixed',
      sequence: i,
      timestamp: `2026-06-01T00:00:0${i}Z`,
      ...row,
    })),
  };
  await page.locator('#telemetry-file').setInputFiles({
    name: 'fixed.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(document)),
  });
  await expect(page.locator('#metric-accepted')).toHaveText('3');
  await expect(page.locator('#chart-speed-value')).toContainText('700 km/h');
  await expect(page.locator('#reading-speed-note')).toContainText('requires kts');
  await expect(page.locator('#meter-speed')).toBeHidden();
  await page.locator('#tab-configuration').click();
  await expect(page.locator('#model-score')).toHaveText('Unavailable · requires airspeed in kts');
  await expect(page.locator('#model-contributions')).toBeEmpty();
  await page.locator('#tab-monitor').click();
  const slider = page.locator('#replay-slider');
  await slider.press('ArrowRight');
  await expect(page.locator('#reading-speed')).toHaveText('Missing');
  await expect(page.locator('#meter-speed')).toBeHidden();
  await slider.press('ArrowRight');
  await expect(page.locator('#chart-speed-value')).toHaveText('0 kt');
  await expect(page.locator('#meter-speed')).toHaveAttribute('aria-valuetext', '0 kt');
  await expect(page.locator('#meter-speed')).toBeVisible();
  await page.locator('#tab-configuration').click();
  await expect(page.locator('#model-score')).toHaveText(/^-?\d+\.\d{2} \/ \d+\.\d{2} \| preview$/);
  const next = page.waitForEvent('download');
  await page.locator('#export-run').click();
  const stream = await (await next).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const report = JSON.parse(Buffer.concat(chunks).toString());
  expect(report.analysis.measurementPolicy).toBe('profile-exact-unit.v1');
  expect(report.analysis.findings.map((f: { ruleId: string }) => f.ruleId)).toEqual([
    'profile.unit.mismatch',
    'data.value.missing',
  ]);
  expect(report.run.samples).toBeUndefined();
});
test('TC-UI-018 uses the current source declaration for pointwise stream readings', async ({
  page,
}) => {
  await page.goto('./');
  await page.getByRole('tab', { name: 'Configuration' }).click();
  await page.evaluate(() => {
    class FixtureSocket extends EventTarget {
      readonly readyState = 1;
      deliver = (event: Event) =>
        this.dispatchEvent(
          new MessageEvent('message', { data: (event as CustomEvent<string>).detail }),
        );
      constructor() {
        super();
        window.addEventListener('fixture-monitor-packet', this.deliver);
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }
      close() {
        window.removeEventListener('fixture-monitor-packet', this.deliver);
      }
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: FixtureSocket });
  });
  await page.locator('#stream-connect').click();
  const units = {
    airspeed: 'kts',
    altitude: 'ft',
    verticalRate: 'ft/min',
    fuel: '%',
    vibration: 'g',
  };
  const measurements = { airspeed: 120, altitude: 5000, verticalRate: 0, fuel: 70, vibration: 0.1 };
  let sequence = 0;
  const send = (sourceId: string, body: Record<string, unknown>) =>
    page.evaluate(
      (packet) => {
        window.dispatchEvent(new CustomEvent('fixture-monitor-packet', { detail: packet }));
      },

      JSON.stringify({
        protocolVersion: '1.0.0',
        timestamp: '2026-06-01T00:00:00Z',
        sourceId,
        sequence: sequence++,
        ...body,
      }),
    );
  const sample = { type: 'telemetry', measurements, qualityFlags: ['valid'] };
  const hello = {
    type: 'hello',
    profileId: 'generic-fixed-wing',
    schemaVersion: 'telemetry.synthetic.v1',
    capabilities: [],
    units,
  };
  const score = page.locator('#model-score');
  await send('good', hello);
  await send('good', sample);
  await expect(score).toHaveText(/^-?\d+\.\d{2} \/ \d+\.\d{2} \| preview$/);
  await send('other', sample);
  await expect(score).toHaveText('N/A for this profile');
  await send('other', { ...hello, units: { ...units, vibration: 'mg' } });
  await send('other', sample);
  await expect(score).toHaveText('Unavailable · requires vibration in g');
  await expect(page.locator('#model-contributions')).toBeEmpty();
  await send('good', sample);
  await expect(score).toHaveText(/^-?\d+\.\d{2} \/ \d+\.\d{2} \| preview$/);
  await send('good', { type: 'end', finalSequence: sequence, reason: 'complete' });
  await send('good', sample);
  await expect(score).toHaveText('N/A for this profile');
});
