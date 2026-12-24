import integrationArtifact from '../../models/temporal_fault_model_v2.json';
import integrationParity from '../../models/temporal_inference_parity_v2.json';
import { describe, expect, it } from 'vitest';
import { analyzeTemporalScenario } from '../../src/investigation/analyze';
import {
  parseTemporalFaultModelArtifact,
  scoreTemporalFaultModel,
} from '../../src/ml/temporalModel';
import type { TemporalSample } from '../../src/ml/temporalTypes';
import { generateTemporalScenario } from '../../src/temporal/generator';

describe('actual-mission temporal integration model', () => {
  it('loads the honest versioned browser artifact and its passed integration gate', () => {
    const artifact = parseTemporalFaultModelArtifact(integrationArtifact);
    expect(artifact.modelVersion).toBe('2.0.0');
    expect(artifact.modelType).toBe('causal-multiscale-feature-nearest-prototype');
    expect(artifact.qualityGate.passed).toBe(true);
    expect(artifact.evaluation.selectedWindowMetrics?.f1).toBeCloseTo(0.986128625473, 12);
    expect(artifact.evaluation.selectedWindowMetrics?.falsePositiveRate).toBe(0.05);
    expect(artifact.evaluation.classificationMacroF1).toBeCloseTo(0.98546835443, 12);
    expect(artifact.qualityGate.minimumPerFaultClassificationRecall).toBe(0.65);
    expect(artifact.qualityGate.observedMinimumPerFaultClassificationRecall).toBe(0.825);
    expect(artifact.evaluation.abstentionRate).toBeCloseTo(0.009090909091, 12);
    expect(artifact.evaluation.answeredObservations).toBe(436);
    expect(artifact.classPrototypes?.['cross-sensor-decoupling'].length).toBeGreaterThan(1);
    expect(artifact.classPrototypeIds?.['cross-sensor-decoupling']).toHaveLength(
      artifact.classPrototypes?.['cross-sensor-decoupling'].length ?? 0,
    );
    expect(
      (artifact.evaluation.falsePositiveRateEvidence as { exactOneSidedUpper95: number })
        .exactOneSidedUpper95,
    ).toBeGreaterThan(0.05);
  });

  it.each([
    { metric: 'f1', boundary: 0.85, failing: 0.849 },
    { metric: 'falsePositiveRate', boundary: 0.05, failing: 0.051 },
    { metric: 'classificationMacroF1', boundary: 0.65, failing: 0.649 },
    { metric: 'observedMinimumPerFaultClassificationRecall', boundary: 0.65, failing: 0.64 },
  ] as const)(
    'TC-TML-020 enforces $metric despite a stored pass flag',
    ({ metric, boundary, failing }) => {
      const anomaly = integrationParity.cases.find((item) => item.expected.anomalous);
      if (!anomaly) throw new Error('Expected an anomalous parity window');

      const scoreAt = (value: number) => {
        const artifact = structuredClone(integrationArtifact);
        if (metric === 'observedMinimumPerFaultClassificationRecall') {
          artifact.qualityGate[metric] = value;
        } else if (metric === 'classificationMacroF1') {
          artifact.evaluation[metric] = value;
        } else {
          artifact.evaluation.selectedWindowMetrics[metric] = value;
        }
        return scoreTemporalFaultModel(artifact, anomaly.window as readonly TemporalSample[], true);
      };

      expect(scoreAt(boundary)).toMatchObject({
        qualityGatePassed: true,
        activation: { active: true, eligibility: 'eligible' },
        anomalous: true,
      });
      expect(scoreAt(failing)).toMatchObject({
        qualityGatePassed: false,
        activation: {
          active: false,
          eligibility: 'ineligible',
          inactiveReason: 'quality-gate-failed',
        },
        predictedLabel: 'unknown',
        abstained: true,
        anomalous: false,
      });
    },
  );

  it('matches Python for each raw held-out TypeScript mission parity window', () => {
    for (const parityCase of integrationParity.cases) {
      const score = scoreTemporalFaultModel(
        integrationArtifact,
        parityCase.window as readonly TemporalSample[],
        true,
      );
      expect(score.predictedLabel).toBe(parityCase.expected.predictedLabel);
      expect(score.nearestLabel).toBe(parityCase.expected.nearestLabel);
      expect(score.abstained).toBe(parityCase.expected.abstained);
      expect(score.anomalous).toBe(parityCase.expected.anomalous);
      expect(Math.abs(score.relativeScore - parityCase.expected.relativeScore)).toBeLessThanOrEqual(
        integrationParity.absoluteTolerance,
      );
      expect(Math.abs(score.distance - parityCase.expected.distance)).toBeLessThanOrEqual(
        integrationParity.absoluteTolerance,
      );
    }
  });

  it('TC-TML-021 limits a vibration spike to the 40 windows containing that sample', () => {
    const baseline = generateTemporalScenario({
      seed: 3101,
      scenarioId: 'nominal',
      sampleCount: 100,
    });
    const changed = structuredClone(baseline);
    // Vibration enters the model directly, without carrying state through the fusion filter.
    const spike = 50;
    changed.samples[spike]!.measurements.vibration = 0.5;

    const scores = (scenario: typeof baseline) =>
      analyzeTemporalScenario(scenario, { modelEnabled: true }).points.map(
        (point) => point.model.score,
      );
    const original = scores(baseline);
    const replay = scores(changed);
    for (const run of [original, replay]) {
      expect(run).toHaveLength(baseline.samples.length);
      expect(run.slice(39).every((score) => Number.isFinite(score?.distance))).toBe(true);
    }
    const affected = replay.flatMap((score, index) =>
      score?.distance !== original[index]?.distance ? [index] : [],
    );

    expect(affected).toEqual(Array.from({ length: 40 }, (_, offset) => spike + offset));
    expect(replay.slice(0, spike)).toEqual(original.slice(0, spike));
    expect(replay.slice(spike + 40)).toEqual(original.slice(spike + 40));
  });

  it('answers real Investigation windows and detects the default oscillation mission', () => {
    const investigation = analyzeTemporalScenario(
      generateTemporalScenario({ seed: 3101, scenarioId: 'oscillation', sampleCount: 180 }),
      { modelEnabled: true },
    );
    const scores = investigation.points.flatMap((point) =>
      point.model.score === null ? [] : [point.model.score],
    );
    const answered = scores.filter((score) => !score.abstained);
    expect(scores).toHaveLength(141);
    expect(answered.length).toBeGreaterThan(0);
    expect(answered.length).toBeLessThanOrEqual(scores.length);
    expect(answered.some((score) => score.anomalous)).toBe(true);
    expect(answered.every((score) => score.modelVersion === '2.0.0')).toBe(true);
  });
});
