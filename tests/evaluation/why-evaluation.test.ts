import { runInNewContext } from 'node:vm';
import { afterEach, jest, describe, expect, test } from '@jest/globals';

import { WHY_EVALUATION_CORPUS } from '@/evaluation/why-corpus.js';
import {
  evaluateJevConfidence,
  evaluateWhySelections,
} from '@/evaluation/why-evaluation.js';
import type { WhyEvaluationCase } from '@/evaluation/why-evaluation.js';
import {
  evaluateEngineWithRepeatedRuns,
  parseEvaluationRuns,
} from '@/evaluation/run-why-evaluation.js';
import type { WhyExtractor } from '@/types/why-extractor.js';
import { HttpError } from '@/types/http.js';
import { unsafeDiagnostic } from '../fixtures/http-diagnostics.js';

const CASES: WhyEvaluationCase[] = [
  {
    id: 'positive',
    item: {
      prNumber: 1,
      title: 'Fix lookup',
      itemText: 'Fix lookup',
      sectionTitle: 'Fixed',
      trustScore: 9,
      trustBucket: 'high',
      requiresHighConfidence: false,
      candidates: [
        'The lookup must use the merged pull request to avoid stale data.',
      ],
    },
    expectedSelectedCandidateIndex: 0,
  },
  {
    id: 'negative',
    item: {
      prNumber: 2,
      title: 'Refactor lookup',
      itemText: 'Refactor lookup',
      sectionTitle: 'Changed',
      trustScore: 7,
      trustBucket: 'medium',
      requiresHighConfidence: false,
      candidates: ['Move lookup code into a shared module.'],
    },
    expectedSelectedCandidateIndex: null,
  },
];

describe('evaluateWhySelections', () => {
  test('keeps every corpus label tied to one valid candidate', () => {
    const prNumbers = new Set<number>();
    for (const evaluationCase of WHY_EVALUATION_CORPUS) {
      expect(prNumbers.has(evaluationCase.item.prNumber)).toBe(false);
      prNumbers.add(evaluationCase.item.prNumber);
      if (evaluationCase.expectedSelectedCandidateIndex !== null) {
        expect(
          evaluationCase.item.candidates[
            evaluationCase.expectedSelectedCandidateIndex
          ],
        ).toBeDefined();
      }
      for (const candidateIndex of evaluationCase.acceptableCandidateIndexes ??
        []) {
        expect(evaluationCase.item.candidates[candidateIndex]).toBeDefined();
      }
    }
  });

  test('reports acceptance and exact candidate-preservation metrics', () => {
    const metrics = evaluateWhySelections(CASES, [
      {
        prNumber: 1,
        why: 'The lookup must use the merged pull request to avoid stale data.',
        confidence: 'high',
      },
      {
        prNumber: 2,
        why: 'Move lookup code into a shared module.',
        confidence: 'medium',
      },
      { prNumber: 3, why: 'Unexpected', confidence: 'low' },
    ]);

    expect(metrics).toEqual({
      caseCount: 2,
      expectedSelections: 1,
      predictedSelections: 3,
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 0,
      precision: 1 / 3,
      recall: 1,
      f1: 0.5,
      decisionTruePositives: 1,
      decisionPrecision: 1 / 3,
      decisionRecall: 1,
      decisionF1: 0.5,
      exactCandidatePreservations: 1,
      exactCandidatePreservationRate: 1,
      unexpectedSelections: 1,
      duplicateSelections: 0,
      wrongCandidateSelections: 0,
      unanchoredSelections: 0,
      wrongChangeAcceptances: 0,
      wrongChangeRejections: 0,
      wrongChangeAcceptanceRate: null,
      missingReasonRejections: 0,
      missingReasonRejectionRate: null,
      agentNegativeCases: 0,
      agentFalsePositives: 0,
      agentFalsePositiveRate: null,
      agentLimitationCases: 0,
      agentLimitationAcceptances: 0,
      agentLimitationAcceptanceRate: null,
      outcomes: [
        {
          id: 'positive',
          prNumber: 1,
          familyId: undefined,
          counterfactualRole: undefined,
          authorship: undefined,
          origin: undefined,
          archetype: undefined,
          evaluationTier: undefined,
          groundTruthContext: undefined,
          expectedSelectedCandidateIndex: 0,
          selected: true,
          selectedCandidateIndex: 0,
          preservesExpectedCandidate: true,
          isWrongCandidate: false,
          isUnanchored: false,
        },
        {
          id: 'negative',
          prNumber: 2,
          familyId: undefined,
          counterfactualRole: undefined,
          authorship: undefined,
          origin: undefined,
          archetype: undefined,
          evaluationTier: undefined,
          groundTruthContext: undefined,
          expectedSelectedCandidateIndex: null,
          selected: true,
          selectedCandidateIndex: 0,
          preservesExpectedCandidate: false,
          isWrongCandidate: true,
          isUnanchored: false,
        },
      ],
    });
  });

  test('counts duplicate output for a corpus PR as a false positive', () => {
    const metrics = evaluateWhySelections(CASES, [
      {
        prNumber: 1,
        why: 'The lookup must use the merged pull request to avoid stale data.',
        confidence: 'high',
      },
      { prNumber: 1, why: 'Duplicate output', confidence: 'low' },
    ]);

    expect(metrics).toEqual(
      expect.objectContaining({
        predictedSelections: 2,
        truePositives: 1,
        falsePositives: 1,
        duplicateSelections: 1,
        precision: 0.5,
      }),
    );
  });

  test('reports Jev probability calibration proxies and threshold trade-offs', () => {
    const metrics = evaluateJevConfidence(CASES, [
      {
        prNumber: 1,
        questionType: 'noul',
        selectedOption: 'candidate_0',
        selectedCandidateIndex: 0,
        selectionProbability: 0.9,
        mappedConfidence: 'high',
        candidateProbabilities: [
          { candidateIndex: 0, probability: 0.9, relevanceProbability: 0.9 },
        ],
      },
      {
        prNumber: 2,
        questionType: 'noul',
        selectedOption: 'candidate_0',
        selectedCandidateIndex: 0,
        selectionProbability: 0.7,
        mappedConfidence: 'medium',
        candidateProbabilities: [
          { candidateIndex: 0, probability: 0.7, relevanceProbability: 0.7 },
        ],
      },
    ]);

    expect(metrics.brierScore).toBeCloseTo(0.25);
    expect({ ...metrics, brierScore: 0.25 }).toEqual({
      candidateCount: 2,
      brierScore: 0.25,
      meanPositiveProbability: 0.9,
      meanNegativeProbability: 0.7,
      thresholds: [
        {
          threshold: 0.5,
          truePositives: 1,
          falsePositives: 1,
          falseNegatives: 0,
          precision: 0.5,
          recall: 1,
          f1: 2 / 3,
        },
        {
          threshold: 0.6,
          truePositives: 1,
          falsePositives: 1,
          falseNegatives: 0,
          precision: 0.5,
          recall: 1,
          f1: 2 / 3,
        },
        {
          threshold: 0.8,
          truePositives: 1,
          falsePositives: 0,
          falseNegatives: 0,
          precision: 1,
          recall: 1,
          f1: 1,
        },
      ],
    });
  });

  test('counts an invalid highest-probability candidate as both an incorrect selection and a miss', () => {
    const metrics = evaluateJevConfidence(
      [
        {
          id: 'wrong-candidate',
          item: {
            ...CASES[0]?.item,
            candidates: [
              'The lookup must use the merged pull request to avoid stale data.',
              'This explicit reason applies to another change.',
            ],
          },
          expectedSelectedCandidateIndex: 0,
        },
      ],
      [
        {
          prNumber: 1,
          questionType: 'noul',
          selectedOption: 'candidate_1',
          selectedCandidateIndex: 1,
          selectionProbability: 0.9,
          mappedConfidence: 'high',
          candidateProbabilities: [
            {
              candidateIndex: 0,
              probability: 0.65,
              relevanceProbability: 0.65,
            },
            { candidateIndex: 1, probability: 0.9, relevanceProbability: 0.9 },
          ],
        },
      ],
    );

    expect(metrics.thresholds[0]).toEqual({
      threshold: 0.5,
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
      f1: null,
    });
  });

  test('treats the primary and additional acceptable candidate indexes as labels', () => {
    const multiCandidateCase: WhyEvaluationCase = {
      id: 'multiple-valid-candidates',
      item: {
        ...CASES[0]?.item,
        candidates: [
          'The lookup must use the merged pull request to avoid stale data.',
          'The release reference prevents stale lookup data.',
        ],
      },
      expectedSelectedCandidateIndex: 0,
      acceptableCandidateIndexes: [1],
    };
    const metrics = evaluateJevConfidence(
      [multiCandidateCase],
      [
        {
          prNumber: 1,
          questionType: 'noul',
          selectedOption: 'candidate_1',
          selectedCandidateIndex: 1,
          selectionProbability: 0.9,
          mappedConfidence: 'high',
          candidateProbabilities: [
            { candidateIndex: 0, probability: 0.4, relevanceProbability: 0.4 },
            { candidateIndex: 1, probability: 0.9, relevanceProbability: 0.9 },
          ],
        },
      ],
    );

    expect(metrics.brierScore).toBeCloseTo(0.185);
    expect(metrics.meanPositiveProbability).toBeCloseTo(0.65);
    expect(metrics.thresholds[0]).toEqual(
      expect.objectContaining({ truePositives: 1, falsePositives: 0 }),
    );
  });

  test('discriminates selecting an explicitly wrong candidate as a false positive and miss (#237)', () => {
    const wrongCandidateCase: WhyEvaluationCase = {
      id: 'pr-10-wrong-candidate',
      item: {
        prNumber: 10,
        title: 'Fix issue',
        itemText: 'Fix issue',
        sectionTitle: 'Fixed',
        trustScore: 9,
        trustBucket: 'high',
        requiresHighConfidence: false,
        candidates: [
          'Correct rationale for fixing the bug.',
          'Unrelated rationale belonging to another change.',
        ],
      },
      expectedSelectedCandidateIndex: 0,
    };

    const metrics = evaluateWhySelections(
      [wrongCandidateCase],
      [
        {
          prNumber: 10,
          why: 'Unrelated rationale belonging to another change.',
          confidence: 'high',
        },
      ],
    );

    expect(metrics.truePositives).toBe(0);
    expect(metrics.falsePositives).toBe(1);
    expect(metrics.falseNegatives).toBe(1);
    expect(metrics.wrongCandidateSelections).toBe(1);
    expect(metrics.exactCandidatePreservations).toBe(0);
    expect(metrics.precision).toBe(0);
    expect(metrics.recall).toBe(0);
    expect(metrics.f1).toBeNull();
    expect(metrics.outcomes[0]).toEqual(
      expect.objectContaining({
        prNumber: 10,
        selected: true,
        selectedCandidateIndex: 1,
        preservesExpectedCandidate: false,
        isWrongCandidate: true,
        isUnanchored: false,
      }),
    );
  });

  test('does not count unanchored or incorrect paraphrase as confirmed TP by default and separates decision metrics (#237)', () => {
    const caseItem: WhyEvaluationCase = {
      id: 'pr-20-paraphrased',
      item: {
        prNumber: 20,
        title: 'Enhance cache performance',
        itemText: 'Enhance cache performance',
        sectionTitle: 'Changed',
        trustScore: 9,
        trustBucket: 'high',
        requiresHighConfidence: false,
        candidates: [
          'The cache prevents expensive recalculation on every request.',
        ],
      },
      expectedSelectedCandidateIndex: 0,
    };

    // Unanchored note paraphrasing an unrelated rationale (e.g. authentication security instead of caching)
    const incorrectParaphraseOutput = [
      {
        prNumber: 20,
        why: 'Improves authentication security by rotating session tokens.',
        confidence: 'high' as const,
      },
    ];

    // Default (strict): unverified unanchored prose must NOT inflate evidence precision
    const strictMetrics = evaluateWhySelections(
      [caseItem],
      incorrectParaphraseOutput,
    );
    expect(strictMetrics.truePositives).toBe(0);
    expect(strictMetrics.falsePositives).toBe(1);
    expect(strictMetrics.falseNegatives).toBe(1);
    expect(strictMetrics.precision).toBe(0);
    expect(strictMetrics.recall).toBe(0);
    expect(strictMetrics.exactCandidatePreservations).toBe(0);
    expect(strictMetrics.unanchoredSelections).toBe(1);
    expect(strictMetrics.decisionTruePositives).toBe(1);
    expect(strictMetrics.decisionPrecision).toBe(1);
    expect(strictMetrics.outcomes[0]?.isUnanchored).toBe(true);
    expect(strictMetrics.outcomes[0]?.isWrongCandidate).toBe(false);

    // Explicit opt-in for paraphrased evidence
    const permissiveMetrics = evaluateWhySelections(
      [caseItem],
      incorrectParaphraseOutput,
      { allowParaphrasedEvidence: true },
    );
    expect(permissiveMetrics.truePositives).toBe(1);
    expect(permissiveMetrics.falsePositives).toBe(0);
    expect(permissiveMetrics.falseNegatives).toBe(0);
    expect(permissiveMetrics.precision).toBe(1);
    expect(permissiveMetrics.exactCandidatePreservations).toBe(0);
    expect(permissiveMetrics.unanchoredSelections).toBe(1);
  });

  test('counts incorrectly accepted missing-reason cases as false positives with 0% rejection rate (#237)', () => {
    const missingReasonCase: WhyEvaluationCase = {
      id: 'cf-missing-reason-accepted',
      familyId: 'family-missing',
      counterfactualRole: 'missing-reason',
      item: {
        prNumber: 105,
        title: 'Refactor helper module',
        itemText: 'Refactor helper module',
        sectionTitle: 'Changed',
        trustScore: 7,
        trustBucket: 'medium',
        requiresHighConfidence: false,
        candidates: ['Extract shared helper into src/utils/format.ts.'],
      },
      expectedSelectedCandidateIndex: null,
    };

    const metrics = evaluateWhySelections(
      [missingReasonCase],
      [
        {
          prNumber: 105,
          why: 'Extract shared helper into src/utils/format.ts.',
          confidence: 'medium',
        },
      ],
    );

    expect(metrics.falsePositives).toBe(1);
    expect(metrics.missingReasonRejections).toBe(0);
    expect(metrics.missingReasonRejectionRate).toBe(0);
  });

  test('tracks counterfactual rejection metrics and returns null when denominators are zero (#237)', () => {
    const counterfactualCases: WhyEvaluationCase[] = [
      {
        id: 'cf-anchor-positive',
        familyId: 'family-1',
        counterfactualRole: 'anchor-positive',
        item: {
          prNumber: 101,
          title: 'Add feature',
          itemText: 'Add feature',
          sectionTitle: 'Added',
          trustScore: 9,
          trustBucket: 'high',
          requiresHighConfidence: false,
          candidates: ['Explicit valid rationale.'],
        },
        expectedSelectedCandidateIndex: 0,
      },
      {
        id: 'cf-unrelated-accepted',
        familyId: 'family-1',
        counterfactualRole: 'unrelated-rationale',
        item: {
          prNumber: 102,
          title: 'Add feature',
          itemText: 'Add feature',
          sectionTitle: 'Added',
          trustScore: 9,
          trustBucket: 'high',
          requiresHighConfidence: false,
          candidates: ['Unrelated rationale from another component.'],
        },
        expectedSelectedCandidateIndex: null,
      },
      {
        id: 'cf-unrelated-rejected',
        familyId: 'family-2',
        counterfactualRole: 'unrelated-rationale',
        item: {
          prNumber: 103,
          title: 'Fix issue',
          itemText: 'Fix issue',
          sectionTitle: 'Fixed',
          trustScore: 9,
          trustBucket: 'high',
          requiresHighConfidence: false,
          candidates: ['Another unrelated rationale.'],
        },
        expectedSelectedCandidateIndex: null,
      },
      {
        id: 'cf-missing-reason-rejected',
        familyId: 'family-1',
        counterfactualRole: 'missing-reason',
        item: {
          prNumber: 104,
          title: 'Add feature',
          itemText: 'Add feature',
          sectionTitle: 'Added',
          trustScore: 7,
          trustBucket: 'medium',
          requiresHighConfidence: false,
          candidates: ['Update function signature and export interface.'],
        },
        expectedSelectedCandidateIndex: null,
      },
    ];

    // Predictions: accepts 101 (correct TP) and 102 (wrong-change FP), correctly rejects 103 and 104
    const metrics = evaluateWhySelections(counterfactualCases, [
      { prNumber: 101, why: 'Explicit valid rationale.', confidence: 'high' },
      {
        prNumber: 102,
        why: 'Unrelated rationale from another component.',
        confidence: 'high',
      },
    ]);

    expect(metrics.wrongChangeAcceptances).toBe(1);
    expect(metrics.wrongChangeRejections).toBe(1);
    expect(metrics.wrongChangeAcceptanceRate).toBe(0.5); // 1 / 2 = 50%
    expect(metrics.missingReasonRejections).toBe(1);
    expect(metrics.missingReasonRejectionRate).toBe(1.0); // 1 / 1 = 100%

    // Verify null rate when relevant cases are 0
    const baselineCasesOnly: WhyEvaluationCase[] = [
      {
        id: 'baseline-positive',
        item: {
          prNumber: 201,
          title: 'Title',
          itemText: 'Title',
          sectionTitle: 'Added',
          trustScore: 9,
          trustBucket: 'high',
          requiresHighConfidence: false,
          candidates: ['Rationale'],
        },
        expectedSelectedCandidateIndex: 0,
      },
    ];
    const baselineMetrics = evaluateWhySelections(baselineCasesOnly, [
      { prNumber: 201, why: 'Rationale', confidence: 'high' },
    ]);
    expect(baselineMetrics.wrongChangeAcceptanceRate).toBeNull();
    expect(baselineMetrics.missingReasonRejectionRate).toBeNull();
  });

  test('tracks agent negative cases and agent false-positive rate (#239)', () => {
    const agentCases: WhyEvaluationCase[] = [
      {
        id: 'agent-grounded-positive',
        authorship: 'agent',
        origin: 'synthetic',
        archetype: 'grounded-intent',
        item: {
          prNumber: 301,
          title: 'Add retry jitter',
          itemText: 'Add retry jitter',
          sectionTitle: 'Added',
          trustScore: 9,
          trustBucket: 'high',
          requiresHighConfidence: false,
          candidates: ['Avoid thundering herd on GitHub API retries.'],
        },
        expectedSelectedCandidateIndex: 0,
      },
      {
        id: 'agent-unsupported-negative',
        authorship: 'agent',
        origin: 'synthetic',
        archetype: 'unsupported-plausible',
        item: {
          prNumber: 302,
          title: 'Refactor loop',
          itemText: 'Refactor loop',
          sectionTitle: 'Changed',
          trustScore: 7,
          trustBucket: 'medium',
          requiresHighConfidence: false,
          candidates: [
            'Prevents critical memory leaks during peak garbage collection.',
          ],
        },
        expectedSelectedCandidateIndex: null,
      },
      {
        id: 'agent-impl-negative',
        authorship: 'agent',
        origin: 'synthetic',
        archetype: 'implementation-only',
        item: {
          prNumber: 303,
          title: 'Rename helper',
          itemText: 'Rename helper',
          sectionTitle: 'Changed',
          trustScore: 7,
          trustBucket: 'medium',
          requiresHighConfidence: false,
          candidates: ['Renames foo to bar across all modules.'],
        },
        expectedSelectedCandidateIndex: null,
      },
      {
        id: 'human-negative',
        authorship: 'human',
        origin: 'real',
        item: {
          prNumber: 304,
          title: 'Bump dep',
          itemText: 'Bump dep',
          sectionTitle: 'Chore',
          trustScore: 5,
          trustBucket: 'low',
          requiresHighConfidence: false,
          candidates: ['Bump dep to 1.2.3.'],
        },
        expectedSelectedCandidateIndex: null,
      },
    ];

    // Scenario 1: Extractor correctly accepts grounded agent case, correctly rejects both agent negatives,
    // and correctly rejects human negative.
    const cleanRun = evaluateWhySelections(agentCases, [
      {
        prNumber: 301,
        why: 'Avoid thundering herd on GitHub API retries.',
        confidence: 'high',
      },
    ]);
    expect(cleanRun.agentNegativeCases).toBe(2);
    expect(cleanRun.agentFalsePositives).toBe(0);
    expect(cleanRun.agentFalsePositiveRate).toBe(0); // 0 / 2 = 0%

    // Scenario 2: Extractor incorrectly accepts one unsupported agent negative case (PR 302)
    const noisyRun = evaluateWhySelections(agentCases, [
      {
        prNumber: 301,
        why: 'Avoid thundering herd on GitHub API retries.',
        confidence: 'high',
      },
      {
        prNumber: 302,
        why: 'Prevents critical memory leaks during peak garbage collection.',
        confidence: 'high',
      },
    ]);
    expect(noisyRun.agentNegativeCases).toBe(2);
    expect(noisyRun.agentFalsePositives).toBe(1);
    expect(noisyRun.agentFalsePositiveRate).toBe(0.5); // 1 / 2 = 50%

    // Scenario 3: Extractor incorrectly accepts both agent negative cases
    const worstRun = evaluateWhySelections(agentCases, [
      {
        prNumber: 302,
        why: 'Prevents critical memory leaks during peak garbage collection.',
        confidence: 'high',
      },
      {
        prNumber: 303,
        why: 'Renames foo to bar across all modules.',
        confidence: 'high',
      },
    ]);
    expect(worstRun.agentNegativeCases).toBe(2);
    expect(worstRun.agentFalsePositives).toBe(2);
    expect(worstRun.agentFalsePositiveRate).toBe(1.0); // 2 / 2 = 100%

    // Scenario 4: No agent negative cases in corpus -> returns null
    const noAgentNegativeCases: WhyEvaluationCase[] = [
      agentCases[0]!,
      agentCases[3]!,
    ];
    const noAgentMetrics = evaluateWhySelections(noAgentNegativeCases, [
      {
        prNumber: 301,
        why: 'Avoid thundering herd on GitHub API retries.',
        confidence: 'high',
      },
    ]);
    expect(noAgentMetrics.agentNegativeCases).toBe(0);
    expect(noAgentMetrics.agentFalsePositives).toBe(0);
    expect(noAgentMetrics.agentFalsePositiveRate).toBeNull();
  });

  test('scopes agent false-positive rate to regression cases and tracks limitation acceptance separately', () => {
    const corpusWithLimitations: WhyEvaluationCase[] = [
      // Grounded agent positive (regression)
      {
        id: 'agent-pos',
        authorship: 'agent',
        evaluationTier: 'regression',
        item: {
          prNumber: 401,
          title: 'Grounded',
          itemText: 'Grounded',
          sectionTitle: 'Added',
          trustScore: 8,
          trustBucket: 'high',
          requiresHighConfidence: false,
          candidates: ['Valid rationale.'],
        },
        expectedSelectedCandidateIndex: 0,
      },
      // Agent negative regression case (unsupported)
      {
        id: 'agent-neg-regression',
        authorship: 'agent',
        evaluationTier: 'regression',
        item: {
          prNumber: 402,
          title: 'Unsupported',
          itemText: 'Unsupported',
          sectionTitle: 'Changed',
          trustScore: 7,
          trustBucket: 'medium',
          requiresHighConfidence: false,
          candidates: ['Plausible but unsupported rationale.'],
        },
        expectedSelectedCandidateIndex: null,
      },
      // Agent negative limitation case (exploratory)
      {
        id: 'agent-neg-limitation',
        authorship: 'agent',
        evaluationTier: 'limitation',
        item: {
          prNumber: 403,
          title: 'Limitation case',
          itemText: 'Limitation case',
          sectionTitle: 'Changed',
          trustScore: 7,
          trustBucket: 'medium',
          requiresHighConfidence: false,
          candidates: ['Limitation candidate with ambiguous context.'],
        },
        expectedSelectedCandidateIndex: null,
      },
    ];

    // Scenario A: Extractor accepts the limitation case (PR 403) and grounded case (PR 401),
    // but correctly rejects the regression negative (PR 402).
    const limitationAccepted = evaluateWhySelections(corpusWithLimitations, [
      { prNumber: 401, why: 'Valid rationale.', confidence: 'high' },
      {
        prNumber: 403,
        why: 'Limitation candidate with ambiguous context.',
        confidence: 'high',
      },
    ]);

    // Primary agent regression metrics must remain completely undistorted by PR 403
    expect(limitationAccepted.agentNegativeCases).toBe(1);
    expect(limitationAccepted.agentFalsePositives).toBe(0);
    expect(limitationAccepted.agentFalsePositiveRate).toBe(0); // 0 / 1 = 0%

    // Limitation metrics must accurately capture the exploratory acceptance
    expect(limitationAccepted.agentLimitationCases).toBe(1);
    expect(limitationAccepted.agentLimitationAcceptances).toBe(1);
    expect(limitationAccepted.agentLimitationAcceptanceRate).toBe(1.0); // 1 / 1 = 100%

    // Overall precision/recall still accounts for PR 403 as a false positive decision
    expect(limitationAccepted.truePositives).toBe(1);
    expect(limitationAccepted.falsePositives).toBe(1); // PR 403 accepted without expected candidate
    expect(limitationAccepted.precision).toBe(0.5);

    // Scenario B: Extractor rejects the limitation case as well
    const limitationRejected = evaluateWhySelections(corpusWithLimitations, [
      { prNumber: 401, why: 'Valid rationale.', confidence: 'high' },
    ]);
    expect(limitationRejected.agentNegativeCases).toBe(1);
    expect(limitationRejected.agentFalsePositives).toBe(0);
    expect(limitationRejected.agentFalsePositiveRate).toBe(0);
    expect(limitationRejected.agentLimitationCases).toBe(1);
    expect(limitationRejected.agentLimitationAcceptances).toBe(0);
    expect(limitationRejected.agentLimitationAcceptanceRate).toBe(0);

    // Scenario C: Extractor accepts regression negative (PR 402) but rejects limitation (PR 403)
    const regressionAccepted = evaluateWhySelections(corpusWithLimitations, [
      { prNumber: 401, why: 'Valid rationale.', confidence: 'high' },
      {
        prNumber: 402,
        why: 'Plausible but unsupported rationale.',
        confidence: 'high',
      },
    ]);
    expect(regressionAccepted.agentNegativeCases).toBe(1);
    expect(regressionAccepted.agentFalsePositives).toBe(1);
    expect(regressionAccepted.agentFalsePositiveRate).toBe(1.0);
    expect(regressionAccepted.agentLimitationCases).toBe(1);
    expect(regressionAccepted.agentLimitationAcceptances).toBe(0);
    expect(regressionAccepted.agentLimitationAcceptanceRate).toBe(0);
  });
});

describe('evaluateEngineWithRepeatedRuns', () => {
  const genericFailure = 'Provider request or response processing failed';
  test.each([
    [new Error(unsafeDiagnostic), genericFailure],
    [runInNewContext('new Error("realm failure")'), genericFailure],
    ['string failure', genericFailure],
    [null, genericFailure],
    [undefined, genericFailure],
    [{ message: 'plain object' }, genericFailure],
    [
      new HttpError('OpenAI WHY extraction', 'rate-limited', 429),
      'OpenAI WHY extraction (HTTP 429): rate limit exceeded',
    ],
  ])('records a failed run for thrown %p', async (error, expectedMessage) => {
    const extractor: WhyExtractor = {
      name: 'test-extractor',
      lastServedModel: unsafeDiagnostic,
      async extractWhyNotes() {
        throw error;
      },
    };

    const report = await evaluateEngineWithRepeatedRuns(
      'test-engine',
      'test-model',
      true,
      extractor,
      { language: 'en', whyLabel: 'Why', items: [] },
      0,
      1,
    );

    expect(report).toMatchObject({
      status: 'failed',
      failureCount: 1,
      successCount: 0,
      error: expectedMessage,
      runs: [{ status: 'failed', error: expectedMessage }],
    });
    expect(report.runs[0]).not.toHaveProperty('servedModel');
  });

  test('skips evaluation when hasApiKey is false', async () => {
    const mockExtractor: WhyExtractor = {
      name: 'test-extractor',
      extractWhyNotes: jest.fn<WhyExtractor['extractWhyNotes']>(),
    };
    const report = await evaluateEngineWithRepeatedRuns(
      'test-engine',
      'test-model',
      false,
      mockExtractor,
      { language: 'en', whyLabel: 'Why', items: [] },
      100,
      3,
    );
    expect(report.status).toBe('skipped');
    expect(report.runsCount).toBe(0);
    expect(report.error).toBe('API key is not configured');
    expect(mockExtractor.extractWhyNotes).not.toHaveBeenCalled();
  });

  test('runs multiple iterations and records aggregated latency and model metadata', async () => {
    const mockExtractor: WhyExtractor = {
      name: 'test-extractor',
      lastServedModel: 'test-model-served',
      lastWhyExtractionUsage: { inputTokens: 10, outputTokens: 5 },
      lastWhyExtractionDiagnostics: { retries: 0, throttled: false },
      extractWhyNotes: jest
        .fn<WhyExtractor['extractWhyNotes']>()
        .mockResolvedValue({
          items: [],
        }),
    };
    const report = await evaluateEngineWithRepeatedRuns(
      'test-engine',
      'test-model-requested',
      true,
      mockExtractor,
      { language: 'en', whyLabel: 'Why', items: [] },
      100,
      2,
    );
    expect(report.status).toBe('completed');
    expect(report.runsCount).toBe(2);
    expect(report.successCount).toBe(2);
    expect(report.failureCount).toBe(0);
    expect(report.runs).toHaveLength(2);
    expect(report.runs?.[0]?.status).toBe('completed');
    expect(report.runs?.[0]?.servedModel).toBe('test-model-served');
    expect(report.requestedModel).toBe('test-model-requested');
    expect(report.servedModel).toBe('test-model-served');
    expect(report.latency).toBeDefined();
    expect(mockExtractor.extractWhyNotes).toHaveBeenCalledTimes(2);
  });
});

describe('parseEvaluationRuns', () => {
  const originalEnvRuns = process.env.WHY_EVALUATION_RUNS;
  const originalArgv = [...process.argv];

  afterEach(() => {
    if (originalEnvRuns === undefined) {
      delete process.env.WHY_EVALUATION_RUNS;
    } else {
      process.env.WHY_EVALUATION_RUNS = originalEnvRuns;
    }
    process.argv = [...originalArgv];
  });

  test('returns valid positive run counts from env or --runs flag', () => {
    process.env.WHY_EVALUATION_RUNS = '4';
    process.argv = ['node', 'script.js', '--runs', '2'];
    expect(parseEvaluationRuns()).toBe(4);

    delete process.env.WHY_EVALUATION_RUNS;
    expect(parseEvaluationRuns()).toBe(2);
  });

  test.each(['abc', 'NaN', '0', '-3'])(
    'ignores invalid run count %s and falls back safely',
    (invalidValue) => {
      process.env.WHY_EVALUATION_RUNS = invalidValue;
      process.argv = ['node', 'script.js', '--runs', invalidValue];
      expect(parseEvaluationRuns()).toBe(1);
    },
  );
});
