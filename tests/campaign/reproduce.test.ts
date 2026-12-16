import { beforeAll, expect, it } from 'vitest';
import { caseSignalProblem, reproduceCaseSignal } from '../../src/campaign/reproduce';
import { readCampaignResultFile, serializeCampaignResult } from '../../src/campaign/serialization';
import temporalGenerator from '../../src/campaign/temporalGenerator.json';
import type { CampaignResult } from '../../src/campaign/types';
import { savedSignalFixture } from './signalFixture';

let saved: CampaignResult;
beforeAll(async () => {
  saved = (
    await readCampaignResultFile(
      new Blob([serializeCampaignResult(await savedSignalFixture(temporalGenerator.sha256))]),
    )
  ).result;
});

it('TC-CAM-019 regenerates both exact inputs independently of the saved detector identity', async () => {
  const before = JSON.stringify(saved);
  const nominal = await reproduceCaseSignal(saved, saved.replayManifest.cases[0]!);
  expect(nominal.faultTimeline).toBeNull();
  expect(nominal.samples).toHaveLength(180);
  const plan = saved.replayManifest.cases[1]!;
  const actual = await reproduceCaseSignal(saved, plan);
  expect(actual).toMatchObject({
    seed: 4971,
    startedAt: '2026-02-10T10:11:12.345Z',
    cadenceMs: 1000,
    scenarioId: 'intermittent-dropout',
    faultConfiguration: { severityScale: 1.35, durationScale: 1.25, onsetPhase: 'descent' },
    faultTimeline: { onsetIndex: 111, activeEndIndex: 146, recoveryEndIndex: 158 },
  });
  expect(actual.samples[111]).toMatchObject({
    timestamp: '2026-02-10T10:13:03.345Z',
    measurements: { gpsAltitude: null },
    quality: { gpsAltitude: 'missing' },
  });
  expect(actual.samples.filter((s) => s.measurements.gpsAltitude === null)).toHaveLength(36);
  expect(JSON.stringify(saved)).toBe(before);
  const differentDetector = structuredClone(saved);
  differentDetector.spec.metadata.temporalRuntimeSha256 = '9'.repeat(64);
  expect(await reproduceCaseSignal(differentDetector, plan)).toEqual(actual);
});
it('withholds foreign, failed, unattempted, unpinned, stale or inconsistent selections', async () => {
  const edits: [string, (r: CampaignResult) => void][] = [
    [
      'not attempted',
      (r) => {
        r.cases = [];
      },
    ],
    [
      'failed',
      (r) => {
        r.cases[0]!.status = 'failed';
      },
    ],
    [
      'recorded attempt',
      (r) => {
        r.cases[0]!.caseId = 'wrong';
      },
    ],
    [
      'no versioned',
      (r) => {
        delete r.cases[0]!.inputFingerprint;
        r.spec.metadata.comparisonEvidence = {
          caseInputSha256: { [r.cases[0]!.caseId]: 'a'.repeat(64) },
        };
      },
    ],
    [
      'generator',
      (r) => {
        r.cases[0]!.inputFingerprint!.generatorSha256 = 'a'.repeat(64);
      },
    ],
    [
      'malformed',
      (r) => {
        r.cases[0]!.inputFingerprint!.sha256 = '';
      },
    ],
    [
      'profile',
      (r) => {
        r.replayManifest.cases[0]!.profile.profileVersion = 'unknown';
      },
    ],
    [
      'sample count',
      (r) => {
        delete r.spec.metadata.sampleCount;
      },
    ],
    [
      'sample count',
      (r) => {
        r.cases[0]!.syntheticDurationMs = 180000;
      },
    ],
    [
      'replay plan',
      (r) => {
        r.spec.scenarios[0]!.phase = 'other';
      },
    ],
  ];
  for (const [reason, edit] of edits) {
    const r = structuredClone(saved);
    edit(r);
    expect(caseSignalProblem(r, r.replayManifest.cases[0]!)).toContain(reason);
    await expect(reproduceCaseSignal(r, r.replayManifest.cases[0]!)).rejects.toThrow(reason);
  }
  expect(
    caseSignalProblem(saved, { ...saved.replayManifest.cases[0]!, caseId: 'foreign' }),
  ).toContain('does not belong');
  const wrong = structuredClone(saved);
  wrong.cases[1]!.inputFingerprint!.sha256 = '0'.repeat(64);
  await expect(reproduceCaseSignal(wrong, wrong.replayManifest.cases[1]!)).rejects.toThrow(
    'differs',
  );
  const wrongTime = structuredClone(saved);
  wrongTime.spec.createdAt = '2026-02-10T10:11:12.346Z';
  await expect(reproduceCaseSignal(wrongTime, wrongTime.replayManifest.cases[1]!)).rejects.toThrow(
    'differs',
  );
  await expect(
    readCampaignResultFile(
      new Blob([JSON.stringify(saved).replace('temporal-input.v1', 'future.input')]),
    ),
  ).rejects.toThrow('inputFingerprint');
});
