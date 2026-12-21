import { expect, it } from 'vitest';

import { downsampleInvestigationSeries } from '../../src/ui/investigationCharts';

it('aligns sparse fault indices with source positions and preserves the missing detection value', () => {
  const sampleIndices = [100, 105, 120, 130, 180, 210, 230, 400];
  const timestamps = sampleIndices.map((index) => new Date(index * 1000).toISOString());
  const sampled = downsampleInvestigationSeries(
    {
      sampleIndices,
      timestamps,
      observedAltitude: [1, 2, 3, 4, null, 6, 7, 8],
      predictedAltitude: sampleIndices.map((index) => index + 1),
      lowerUncertainty: sampleIndices.map((index) => index - 2),
      upperUncertainty: sampleIndices.map((index) => index + 2),
      observedAirspeed: sampleIndices.map(() => 120),
      observedFuel: sampleIndices.map(() => 80),
      residualValues: [1, 2, 3, 4, null, 6, 7, 8],
      phaseSegments: [],
      faultMarkers: [
        {
          faultId: 'dropout',
          label: 'Dropout',
          onsetIndex: 120,
          detectionIndex: 180,
          endIndex: 210,
        },
      ],
    },
    5,
  );

  expect(sampled.sampleIndices).toEqual([100, 120, 180, 210, 400]);
  expect(sampled.timestamps).toEqual([0, 2, 4, 5, 7].map((i) => timestamps[i]));
  expect(sampled.observedAltitude).toEqual([1, 3, null, 6, 8]);
  expect(sampled.predictedAltitude).toEqual([101, 121, 181, 211, 401]);
  expect(sampled.residualValues[2]).toBeNull();
});
