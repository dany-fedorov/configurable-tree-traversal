import {
  AsyncDagTraversalBuilder,
  DagTraversalBuilder,
  DagTraversalStallError,
  type VertexDataAndChildHintTypes,
  type DagMilestoneConstraint,
  type DagMilestoneCycleWitness,
  type DagTraversalStallDiagnostics,
} from '../src';

type G = VertexDataAndChildHintTypes<string, string>;
function edge(
  waitingMilestone: unknown,
  fromPhase: 'workCompletion' | 'subgraphCompletion',
  prerequisite: unknown,
  toPhase: 'workCompletion' | 'subgraphCompletion',
  reason: DagMilestoneConstraint['reason'],
) {
  return {
    waitingMilestone: { vertexId: waitingMilestone, milestone: fromPhase },
    prerequisiteMilestone: { vertexId: prerequisite, milestone: toPhase },
    reason,
  };
}
function expectWitnessHops(diagnostics: DagTraversalStallDiagnostics) {
  for (const { milestones, reasons } of diagnostics.milestoneCycleWitnesses) {
    expect(milestones[0]).toEqual(milestones[milestones.length - 1]);
    expect(reasons).toHaveLength(milestones.length - 1);
    for (const [index, reason] of reasons.entries()) {
      expect(diagnostics.originalMilestoneConstraints).toContainEqual({
        waitingMilestone: milestones[index],
        prerequisiteMilestone: milestones[index + 1],
        reason,
      });
    }
  }
}

async function failure(operation: () => unknown) {
  try {
    await operation();
  } catch (error) {
    if (error instanceof DagTraversalStallError) return error;
    throw error;
  }
  throw new Error('expected a public DAG stall');
}

for (const Constructor of [DagTraversalBuilder, AsyncDagTraversalBuilder]) {
  for (const operation of [
    'runUntilSuspendedOrTerminal',
    'discoverValidateAndFreezeTopology',
  ] as const) {
    for (const seeded of [false, true]) {
      test(`${Constructor.name} ${operation} preserves original milestone reasons with seeds=${seeded}`, async () => {
        for (const completion of [false, true]) {
          const runner = new Constructor<G>({
            discoveryTiming: 'completeBeforeAnyVisitor',
            ...(seeded
              ? { acceptedCompletedWorkVertexIds: new Set(['root', 'child']) }
              : {}),
            dagDiscoverySource: {
              resolveRootVertex: () => ({
                kind: 'vertexResolved' as const,
                resolvedVertexInput: {
                  vertexId: 'root',
                  workWaitsForWorkOf: completion ? [] : ['child'],
                  vertexContentInput: {
                    $vertexData: 'root',
                    $childDiscoveryHints: ['child'],
                  },
                },
              }),
              resolveChildVertexFromHint: () => ({
                kind: 'vertexResolved' as const,
                resolvedVertexInput: {
                  vertexId: 'child',
                  ...(completion
                    ? { workWaitsForSubgraphCompletionOf: ['root'] }
                    : { workWaitsForWorkOf: ['root'] }),
                  vertexContentInput: {
                    $vertexData: 'child',
                    $childDiscoveryHints: [],
                  },
                },
              }),
            },
          }).createIndependentRunnerFromCurrentOptions();
          const error = await failure(() => runner[operation]());
          const expected = [
            ...(completion
              ? []
              : [
                  edge(
                    'root',
                    'workCompletion',
                    'child',
                    'workCompletion',
                    'workDependency',
                  ),
                ]),
            edge(
              'root',
              'subgraphCompletion',
              'root',
              'workCompletion',
              'ownWork',
            ),
            edge(
              'root',
              'subgraphCompletion',
              'child',
              'subgraphCompletion',
              'structuralChild',
            ),
            edge(
              'child',
              'workCompletion',
              'root',
              completion ? 'subgraphCompletion' : 'workCompletion',
              completion ? 'subgraphCompletionDependency' : 'workDependency',
            ),
            edge(
              'child',
              'subgraphCompletion',
              'child',
              'workCompletion',
              'ownWork',
            ),
          ];
          expect(error.diagnostics).toMatchObject({
            milestoneCycleVertexIdComponents: [['root', 'child']],
            milestoneCycleWitnesses: [
              completion
                ? {
                    milestones: [
                      { vertexId: 'root', milestone: 'subgraphCompletion' },
                      { vertexId: 'child', milestone: 'subgraphCompletion' },
                      { vertexId: 'child', milestone: 'workCompletion' },
                      { vertexId: 'root', milestone: 'subgraphCompletion' },
                    ],
                    reasons: [
                      'structuralChild',
                      'ownWork',
                      'subgraphCompletionDependency',
                    ],
                  }
                : {
                    milestones: [
                      { vertexId: 'root', milestone: 'workCompletion' },
                      { vertexId: 'child', milestone: 'workCompletion' },
                      { vertexId: 'root', milestone: 'workCompletion' },
                    ],
                    reasons: ['workDependency', 'workDependency'],
                  },
            ],
            originalMilestoneConstraints: expected,
          });
          expectWitnessHops(error.diagnostics);
          const first =
            runner.captureProgressSnapshot()
              .invalidDependencyTopologyDiagnostics!;
          const second =
            runner.captureProgressSnapshot()
              .invalidDependencyTopologyDiagnostics!;
          expect(first).toMatchObject({
            originalMilestoneConstraints: expected,
            milestoneCycleWitnesses: error.diagnostics.milestoneCycleWitnesses,
          });
          expect(second).toEqual(first);
        }
      });
    }
  }

  test(`${Constructor.name} retains missing endpoints, self loops and disconnected SCC declaration order`, async () => {
    const runner = new Constructor<G>({
      discoveryTiming: 'completeBeforeAnyVisitor',
      dagDiscoverySource: {
        resolveRootVertex: () => ({
          kind: 'vertexResolved' as const,
          resolvedVertexInput: {
            vertexId: 'root',
            workWaitsForWorkOf: ['missing-work'],
            workWaitsForSubgraphCompletionOf: ['missing-completion'],
            vertexContentInput: {
              $vertexData: 'root',
              $childDiscoveryHints: ['a', 'b', 'c'],
            },
          },
        }),
        resolveChildVertexFromHint: (id) => ({
          kind: 'vertexResolved' as const,
          resolvedVertexInput: {
            vertexId: id,
            workWaitsForWorkOf:
              id === 'a' ? ['b', 'b'] : id === 'b' ? ['a'] : [],
            workWaitsForSubgraphCompletionOf: id === 'c' ? ['c'] : [],
            vertexContentInput: { $vertexData: id, $childDiscoveryHints: [] },
          },
        }),
      },
    }).createIndependentRunnerFromCurrentOptions();
    const error = await failure(() => runner.runUntilSuspendedOrTerminal());
    expect(error.diagnostics).toMatchObject({
      unresolvedPrerequisiteVertexIds: ['missing-work', 'missing-completion'],
      milestoneCycleVertexIdComponents: [['a', 'b'], ['c']],
      originalMilestoneConstraints: [
        edge(
          'root',
          'workCompletion',
          'missing-work',
          'workCompletion',
          'workDependency',
        ),
        edge(
          'root',
          'workCompletion',
          'missing-completion',
          'subgraphCompletion',
          'subgraphCompletionDependency',
        ),
        edge('root', 'subgraphCompletion', 'root', 'workCompletion', 'ownWork'),
        edge(
          'root',
          'subgraphCompletion',
          'a',
          'subgraphCompletion',
          'structuralChild',
        ),
        edge(
          'root',
          'subgraphCompletion',
          'b',
          'subgraphCompletion',
          'structuralChild',
        ),
        edge(
          'root',
          'subgraphCompletion',
          'c',
          'subgraphCompletion',
          'structuralChild',
        ),
        edge('a', 'workCompletion', 'b', 'workCompletion', 'workDependency'),
        edge('a', 'subgraphCompletion', 'a', 'workCompletion', 'ownWork'),
        edge('b', 'workCompletion', 'a', 'workCompletion', 'workDependency'),
        edge('b', 'subgraphCompletion', 'b', 'workCompletion', 'ownWork'),
        edge(
          'c',
          'workCompletion',
          'c',
          'subgraphCompletion',
          'subgraphCompletionDependency',
        ),
        edge('c', 'subgraphCompletion', 'c', 'workCompletion', 'ownWork'),
      ],
    });
  });

  test(`${Constructor.name} excludes synthetic holder edges from errors and summaries`, async () => {
    const runner = new Constructor<G>({
      sourceRootIsHiddenEntryHolder: true,
      dagDiscoverySource: {
        resolveRootVertex: () => ({
          kind: 'vertexResolved' as const,
          resolvedVertexInput: {
            vertexContentInput: {
              $vertexData: 'holder',
              $childDiscoveryHints: ['a', 'b'],
            },
          },
        }),
        resolveChildVertexFromHint: (id) => ({
          kind: 'vertexResolved' as const,
          resolvedVertexInput: {
            vertexId: id,
            workWaitsForWorkOf: [id === 'a' ? 'b' : 'a'],
            vertexContentInput: { $vertexData: id, $childDiscoveryHints: [] },
          },
        }),
      },
    }).createIndependentRunnerFromCurrentOptions();
    const error = await failure(() =>
      runner.discoverValidateAndFreezeTopology(),
    );
    const originalMilestoneConstraints = [
      edge('a', 'workCompletion', 'b', 'workCompletion', 'workDependency'),
      edge('a', 'subgraphCompletion', 'a', 'workCompletion', 'ownWork'),
      edge('b', 'workCompletion', 'a', 'workCompletion', 'workDependency'),
      edge('b', 'subgraphCompletion', 'b', 'workCompletion', 'ownWork'),
    ];
    expect(error.diagnostics).toMatchObject({
      originalMilestoneConstraints,
      milestoneCycleWitnesses: [
        {
          milestones: ['a', 'b', 'a'].map((vertexId) => ({
            vertexId,
            milestone: 'workCompletion',
          })),
          reasons: ['workDependency', 'workDependency'],
        },
      ],
    });
    expectWitnessHops(error.diagnostics);
    expect(
      runner.captureProgressSnapshot().invalidDependencyTopologyDiagnostics,
    ).toMatchObject({ originalMilestoneConstraints });
    expect(
      runner.captureProgressSnapshot().invalidDependencyTopologyDiagnostics,
    ).toMatchObject({ originalMilestoneConstraints });
  });
}

test('manual historical diagnostics default to empty constraint and witness lists', () => {
  const error = new DagTraversalStallError({
    blockedVertexPrerequisiteReports: [],
    unresolvedPrerequisiteVertexIds: [],
    milestoneCycleVertexIdComponents: [],
    nonCyclePrerequisiteBlockedVertexIds: [],
    incompleteVertexIdsWithoutUnmetPrerequisites: [],
  });
  expect(error.diagnostics).toMatchObject({
    originalMilestoneConstraints: [],
    milestoneCycleWitnesses: [],
  });
});

for (const Constructor of [DagTraversalBuilder, AsyncDagTraversalBuilder]) {
  test(`${Constructor.name} detaches every edge wrapper while preserving opaque SameValueZero IDs`, async () => {
    const root = {
      value: 1,
      toString: () => {
        throw new Error('opaque ID');
      },
      toJSON: () => {
        throw new Error('opaque ID');
      },
    };
    const twin = { value: 1 };
    const symbol = Symbol('child');
    const ids = [twin, symbol, undefined, NaN, -0];
    const runner = new Constructor<
      VertexDataAndChildHintTypes<unknown, unknown>
    >({
      discoveryTiming: 'completeBeforeAnyVisitor',
      dagDiscoverySource: {
        resolveRootVertex: () => ({
          kind: 'vertexResolved' as const,
          resolvedVertexInput: {
            vertexId: root,
            workWaitsForWorkOf: [root],
            vertexContentInput: { $vertexData: '', $childDiscoveryHints: ids },
          },
        }),
        resolveChildVertexFromHint: (id) => ({
          kind: 'vertexResolved' as const,
          resolvedVertexInput: {
            vertexId: id,
            workWaitsForWorkOf: [id, id],
            vertexContentInput: { $vertexData: '', $childDiscoveryHints: [] },
          },
        }),
      },
    }).createIndependentRunnerFromCurrentOptions();
    const error = await failure(() => runner.runUntilSuspendedOrTerminal());
    const expected = [
      edge(root, 'workCompletion', root, 'workCompletion', 'workDependency'),
      edge(root, 'subgraphCompletion', root, 'workCompletion', 'ownWork'),
      ...ids.map((id) =>
        edge(
          root,
          'subgraphCompletion',
          id,
          'subgraphCompletion',
          'structuralChild',
        ),
      ),
      ...ids.flatMap((id) => [
        edge(id, 'workCompletion', id, 'workCompletion', 'workDependency'),
        edge(id, 'subgraphCompletion', id, 'workCompletion', 'ownWork'),
      ]),
    ];
    expect(error.diagnostics).toMatchObject({
      originalMilestoneConstraints: expected,
      milestoneCycleVertexIdComponents: [
        [root],
        [twin],
        [symbol],
        [undefined],
        [NaN],
        [0],
      ],
    });
    const first =
      runner.captureProgressSnapshot().invalidDependencyTopologyDiagnostics!;
    const second =
      runner.captureProgressSnapshot().invalidDependencyTopologyDiagnostics!;
    expectWitnessHops(error.diagnostics);
    const expectedWitnesses = [root, ...ids].map(
      (vertexId) => ({
        milestones: [
          { vertexId, milestone: 'workCompletion' },
          { vertexId, milestone: 'workCompletion' },
        ],
        reasons: ['workDependency'],
      }),
    );
    expect(error.diagnostics.milestoneCycleWitnesses).toEqual(
      expectedWitnesses,
    );
    expect(first.milestoneCycleWitnesses).toEqual(expectedWitnesses);
    for (const [witnesses, index] of [
      [error.diagnostics.milestoneCycleWitnesses, 0],
      [first.milestoneCycleWitnesses, 1],
    ] as const) {
      const witness = witnesses[index]!;
      expect(witness.milestones[0]!.vertexId).toBe(index === 0 ? root : twin);
      expect(witness.milestones[0]).not.toBe(witness.milestones[1]);
      witness.milestones[0]!.vertexId = 'changed witness';
      witness.reasons.pop();
      witnesses.pop();
    }
    expect(second.milestoneCycleWitnesses).toEqual(expectedWitnesses);
    const errorEdges = error.diagnostics.originalMilestoneConstraints;
    const firstEdges = first.originalMilestoneConstraints;
    const secondEdges = second.originalMilestoneConstraints;
    expect(firstEdges).toEqual(expected);
    expect(firstEdges).not.toBe(secondEdges);
    firstEdges.forEach((item, index) => {
      expect(item).not.toBe(secondEdges[index]);
      expect(item.waitingMilestone).not.toBe(
        secondEdges[index]!.waitingMilestone,
      );
      expect(item.prerequisiteMilestone).not.toBe(
        secondEdges[index]!.prerequisiteMilestone,
      );
      expect(item.waitingMilestone).not.toBe(item.prerequisiteMilestone);
    });
    expect(firstEdges[0]!.waitingMilestone.vertexId).toBe(root);
    expect(firstEdges[0]!.prerequisiteMilestone.vertexId).toBe(root);
    expect(firstEdges[2]!.prerequisiteMilestone.vertexId).toBe(twin);
    errorEdges[0]!.waitingMilestone.vertexId = 'changed error';
    errorEdges[0]!.prerequisiteMilestone.milestone = 'subgraphCompletion';
    errorEdges.length = 0;
    firstEdges[0]!.waitingMilestone.vertexId = 'changed summary';
    firstEdges[0]!.prerequisiteMilestone.milestone = 'subgraphCompletion';
    firstEdges.push(
      edge(
        'injected',
        'workCompletion',
        'injected',
        'workCompletion',
        'workDependency',
      ),
    );
    expect(secondEdges).toEqual(expected);
    expect(
      runner.captureProgressSnapshot().invalidDependencyTopologyDiagnostics,
    ).toMatchObject({
      originalMilestoneConstraints: expected,
      milestoneCycleWitnesses: expectedWitnesses,
    });
    expect(Object.isFrozen(root)).toBe(false);
    expect(Object.isFrozen(twin)).toBe(false);
    root.value = 2;
    expect(secondEdges[0]!.waitingMilestone.vertexId).toBe(root);
  });
}

test('manual labelled diagnostics copy arrays, edges and both milestone records', () => {
  const vertexId = {};
  const milestoneCycleWitnesses: DagMilestoneCycleWitness[] = [
    {
      milestones: [
        { vertexId, milestone: 'workCompletion' },
        { vertexId, milestone: 'workCompletion' },
      ],
      reasons: ['workDependency'],
    },
  ];
  const input = {
    blockedVertexPrerequisiteReports: [],
    unresolvedPrerequisiteVertexIds: [],
    milestoneCycleVertexIdComponents: [],
    nonCyclePrerequisiteBlockedVertexIds: [],
    incompleteVertexIdsWithoutUnmetPrerequisites: [],
    milestoneCycleWitnesses,
    originalMilestoneConstraints: [
      edge(
        vertexId,
        'workCompletion',
        vertexId,
        'workCompletion',
        'workDependency',
      ),
    ],
  };
  const error = new DagTraversalStallError(input);
  expect(error.diagnostics).toMatchObject({
    originalMilestoneConstraints: input.originalMilestoneConstraints,
  });
  const inputWitness = milestoneCycleWitnesses[0]!;
  inputWitness.milestones[0]!.milestone = 'subgraphCompletion';
  inputWitness.milestones.pop();
  inputWitness.reasons.pop();
  milestoneCycleWitnesses.pop();
  expect(error.diagnostics.milestoneCycleWitnesses).toEqual([
    {
      milestones: [
        { vertexId, milestone: 'workCompletion' },
        { vertexId, milestone: 'workCompletion' },
      ],
      reasons: ['workDependency'],
    },
  ]);
  expect(
    error.diagnostics.milestoneCycleWitnesses[0]!.milestones[0]!.vertexId,
  ).toBe(vertexId);
  const edges = error.diagnostics.originalMilestoneConstraints;
  expect(edges).not.toBe(input.originalMilestoneConstraints);
  expect(edges[0]).not.toBe(input.originalMilestoneConstraints[0]);
  expect(edges[0]!.waitingMilestone).not.toBe(
    input.originalMilestoneConstraints[0]!.waitingMilestone,
  );
  expect(edges[0]!.prerequisiteMilestone).not.toBe(
    input.originalMilestoneConstraints[0]!.prerequisiteMilestone,
  );
  input.originalMilestoneConstraints[0]!.waitingMilestone.vertexId = 'changed';
  input.originalMilestoneConstraints[0]!.prerequisiteMilestone.milestone =
    'subgraphCompletion';
  input.originalMilestoneConstraints.length = 0;
  expect(edges).toEqual([
    edge(
      vertexId,
      'workCompletion',
      vertexId,
      'workCompletion',
      'workDependency',
    ),
  ]);
  expect(edges[0]!.waitingMilestone.vertexId).toBe(vertexId);
  expect(Object.isFrozen(vertexId)).toBe(false);
});

test('public preparation diagnoses a 10k-node dependency chain without recursion', async () => {
  type Numeric = VertexDataAndChildHintTypes<number, number>;
  const runner = new DagTraversalBuilder<Numeric, Numeric, number>({
    dagDiscoverySource: {
      resolveRootVertex: () => ({
        kind: 'vertexResolved' as const,
        resolvedVertexInput: {
          vertexId: 0,
          workWaitsForWorkOf: [1],
          vertexContentInput: { $vertexData: 0, $childDiscoveryHints: [1] },
        },
      }),
      resolveChildVertexFromHint: (id) => ({
        kind: 'vertexResolved' as const,
        resolvedVertexInput: {
          vertexId: id,
          workWaitsForWorkOf: [id + 1],
          vertexContentInput: {
            $vertexData: id,
            $childDiscoveryHints: id < 9999 ? [id + 1] : [],
          },
        },
      }),
    },
  }).createIndependentRunnerFromCurrentOptions();
  const error = await failure(() => runner.discoverValidateAndFreezeTopology());
  expect(error.diagnostics).toMatchObject({
    milestoneCycleVertexIdComponents: [],
    unresolvedPrerequisiteVertexIds: [10000],
    originalMilestoneConstraints: expect.any(Array),
  });
  const edges = error.diagnostics.originalMilestoneConstraints;
  expect(edges).toHaveLength(29999);
  expect(edges.slice(0, 3)).toEqual([
    edge(0, 'workCompletion', 1, 'workCompletion', 'workDependency'),
    edge(0, 'subgraphCompletion', 0, 'workCompletion', 'ownWork'),
    edge(0, 'subgraphCompletion', 1, 'subgraphCompletion', 'structuralChild'),
  ]);
  expect(edges.slice(-2)).toEqual([
    edge(9999, 'workCompletion', 10000, 'workCompletion', 'workDependency'),
    edge(9999, 'subgraphCompletion', 9999, 'workCompletion', 'ownWork'),
  ]);
});
