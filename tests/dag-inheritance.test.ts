import {
  applyDagDefinitionRevisionBatch,
  AsyncDagTraversalBuilder,
  DagTraversalBuilder,
  DagTraversalStallError,
  DagVisitorPhase,
  TraversalVisitorCommandName,
  discoverValidateAndCaptureDag,
  discoverValidateAndCaptureDagAsync,
  type DagMilestoneSnapshot,
  captureDagMilestoneSnapshot,
  validateAndPrepareDagDefinition,
  type DagDefinition,
} from '../src';
import {
  deferred,
  eventLoopTurn,
  graphAdapter,
  type TestGraph,
} from './helpers/graph-fixtures';

const inheritance = {
  structuralPrerequisiteInheritance: 'unionWithStructuralAncestors',
} as const;
const work = (vertexId: string) => ({
  vertexId,
  milestone: 'workCompletion' as const,
});
const declaration = (
  vertexId: string,
  childIds: readonly string[] = [],
  workWaitsForWorkOf: readonly string[] = [],
  workWaitsForSubgraphCompletionOf: readonly string[] = [],
): DagDefinition<null, string>['vertexDeclarations'][number] => ({
  vertexId,
  data: null,
  childDiscoverySlots: childIds.map((id) => ({ kind: 'vertex', vertexId: id })),
  workWaitsForWorkOf,
  workWaitsForSubgraphCompletionOf,
});

test('inherits W and C waits over both parents and uses them in replay and weighted chains', () => {
  const definition: DagDefinition<null, string> = {
    entry: { kind: 'root', vertexId: 'root' },
    omittedVertexIds: ['omitted'],
    vertexDeclarations: [
      declaration('root', ['left', 'right']),
      declaration('left', ['child'], ['base', 'omitted']),
      declaration('right', ['child'], ['base'], ['base']),
      declaration('child', [], ['base']),
      declaration('base'),
    ],
  };
  const result = validateAndPrepareDagDefinition(definition, inheritance);
  if (result.kind !== 'valid') throw new Error('Expected valid topology');
  const topology = result.validatedTopology;
  const session = topology.createExternalWorkSession();
  expect(session.runUntilWorkBoundary()).toMatchObject({
    kind: 'awaitingSettlement',
    workSettlementTickets: [{ vertexId: 'root' }, { vertexId: 'base' }],
  });
  const inspection = captureDagMilestoneSnapshot(
    topology.createIndependentRunnerFromValidatedTopology(),
  );
  expect(
    inspection.queryOriginalPrerequisiteMilestonesOf(work('child'))
      .originalMilestoneConstraints,
  ).toEqual([
    {
      waitingMilestone: work('child'),
      prerequisiteMilestone: work('base'),
      reason: 'workDependency',
    },
  ]);
  expect(
    inspection.queryEffectivePrerequisiteMilestonesOf(work('child'))
      .effectiveMilestoneConstraints,
  ).toEqual([
    {
      waitingMilestone: work('child'),
      prerequisiteMilestone: work('base'),
      reason: 'workDependency',
      declaredByVertexIds: ['child', 'left', 'right'],
    },
    {
      waitingMilestone: work('child'),
      prerequisiteMilestone: work('omitted'),
      reason: 'workDependency',
      declaredByVertexIds: ['left'],
    },
    {
      waitingMilestone: work('child'),
      prerequisiteMilestone: {
        vertexId: 'base',
        milestone: 'subgraphCompletion',
      },
      reason: 'subgraphCompletionDependency',
      declaredByVertexIds: ['right'],
    },
  ]);
  expect(
    topology
      .queryLongestWeightedWorkChains({
        direction: 'prerequisites',
        weightOf: () => 1,
      })
      .totalWeightByVertexId.get('child'),
  ).toBe(2);
});

test('detects an inherited self-loop', () => {
  const result = validateAndPrepareDagDefinition(
    {
      entry: { kind: 'root', vertexId: 'root' },
      omittedVertexIds: [],
      vertexDeclarations: [
        declaration('root', ['child'], ['child']),
        declaration('child'),
      ],
    },
    inheritance,
  );
  expect(result).toMatchObject({
    kind: 'invalid',
    issues: [
      {
        diagnostics: {
          milestoneCycleWitnesses: [
            {
              milestones: [work('child'), work('child')],
              reasons: ['workDependency'],
            },
          ],
          effectiveMilestoneConstraints: expect.arrayContaining([
            {
              waitingMilestone: work('child'),
              prerequisiteMilestone: work('child'),
              reason: 'workDependency',
              declaredByVertexIds: ['root'],
            },
          ]),
        },
      },
    ],
  });
});

test.each([false, true])(
  'root W ignore stays in force when revising entry closure (inheritance=%p)',
  (inherits) => {
    const root = declaration('root', ['child'], ['child']);
    const result = validateAndPrepareDagDefinition(
      {
        entry: { kind: 'root', vertexId: 'root' },
        omittedVertexIds: [],
        vertexDeclarations: [root, declaration('child')],
      },
      {
        ...(inherits ? inheritance : {}),
        rootWorkToWorkPrerequisitePolicy: 'ignore',
      },
    );
    if (result.kind !== 'valid') throw new Error('Expected valid topology');
    expect(result.validatedTopology.definition.vertexDeclarations[0]).toEqual(
      root,
    );
    expect(
      applyDagDefinitionRevisionBatch(result.validatedTopology, [
        {
          kind: 'replaceVertexDeclaration',
          vertexDeclaration: declaration('root', [], ['child']),
        },
      ]),
    ).toEqual({
      kind: 'invalid',
      issues: [{ kind: 'outsideEntryDiscoveryClosure', vertexIds: ['child'] }],
    });
  },
);

test('async discovery keeps the shared child unadmitted until the late parent link closes', async () => {
  const source = graphAdapter({
    root: { children: ['left', 'right', 'base'], dependencies: [] },
    left: { children: ['child'], dependencies: [] },
    right: { children: ['child'], dependencies: ['base'] },
    child: { children: [], dependencies: [] },
    base: { children: [], dependencies: [] },
  });
  const started = deferred<void>();
  const finish = deferred<void>();
  let childResolutions = 0;
  const builder = new AsyncDagTraversalBuilder<TestGraph, TestGraph, string>({
    ...inheritance,
    dagDiscoverySource: {
      ...source,
      resolveChildVertexFromHint: async (id) => {
        if (id === 'child' && ++childResolutions === 2) {
          started.resolve();
          await finish.promise;
        }
        return source.resolveChildVertexFromHint(id);
      },
    },
    maxConcurrentCallbackInvocations: 4,
    workCompletionPolicy: 'requireExternalWorkSettlement',
  });
  const runner = builder.createIndependentRunnerFromCurrentOptions();
  const result = runner.runUntilSuspendedOrTerminal();
  try {
    await Promise.race([started.promise, result]);
    await eventLoopTurn();
    expect(childResolutions).toBe(2);
    const graph = runner.getLiveResolvedGraphView();
    const child = graph.getVertexHandleByIdOrNull('child')!;
    expect(graph.getVertexVisitSchedulingStageOrNull(child)).toBe('DISCOVERED');
    expect(
      graph.getVertexSnapshotOrNull(graph.getVertexHandleByIdOrNull('right')!)
        ?.orderedChildDiscoverySlots,
    ).toEqual([{ kind: 'awaitingResolution', childDiscoveryHint: 'child' }]);

    const snapshot = runner.captureProgressSnapshot();
    expect(snapshot.discovery).toEqual({
      timing: 'completeBeforeAnyVisitor',
      complete: false,
    });
    expect(snapshot.workVisitorReadyOrWorkCompletionDeferredVertexIds).toEqual(
      [],
    );
    expect(snapshot.workAwaitingSettlement).toEqual([]);
    expect(snapshot.progressByVertexId.get('child')).toMatchObject({
      workState: 'waitingForPrerequisiteMilestones',
      unmetPrerequisiteVertexIds: [],
    });
  } finally {
    finish.resolve();
    await result;
  }
  expect(
    runner.captureProgressSnapshot().progressByVertexId.get('child'),
  ).toMatchObject({
    workState: 'waitingForPrerequisiteMilestones',
    unmetWorkMilestoneVertexIds: ['base'],
  });
});

test.each([false, true])(
  'capture and replay preserve root ignore, root C and detached prerequisite ancestry (async=%s)',
  async (useAsync) => {
    const source = graphAdapter({
      root: { children: ['child'], dependencies: ['ignored'] },
      child: { children: [], dependencies: [] },
      detached: { children: [], dependencies: ['separate'] },
      separate: { children: [], dependencies: [] },
    });
    const options = {
      ...inheritance,
      rootWorkToWorkPrerequisitePolicy: 'ignore' as const,
      dagDiscoverySource: {
        ...source,
        resolveRootVertex: () => {
          const result = source.resolveRootVertex();
          return {
            ...result,
            resolvedVertexInput: {
              ...result.resolvedVertexInput,
              workWaitsForSubgraphCompletionOf: ['detached'],
            },
          };
        },
        resolvePrerequisiteByVertexId: source.resolveChildVertexFromHint,
      },
    };
    const result = useAsync
      ? await discoverValidateAndCaptureDagAsync<TestGraph, string>(options)
      : discoverValidateAndCaptureDag<TestGraph, string>(options);
    if (result.kind !== 'valid') throw new Error('Expected valid topology');
    const topology = result.validatedTopology;
    expect(topology.definition.vertexDeclarations[0]).toMatchObject({
      workWaitsForWorkOf: ['ignored'],
      workWaitsForSubgraphCompletionOf: ['detached'],
    });
    expect(
      topology
        .queryLongestWeightedWorkChains({
          direction: 'prerequisites',
          weightOf: () => 1,
        })
        .totalWeightByVertexId.get('child'),
    ).toBe(3);
    const runner = useAsync
      ? await topology.createIndependentAsyncRunnerFromValidatedTopology()
      : topology.createIndependentRunnerFromValidatedTopology();
    const snapshot = captureDagMilestoneSnapshot(runner);
    expect(
      snapshot.queryOriginalPrerequisiteMilestonesOf(work('root'))
        .reachedMilestones,
    ).toEqual([
      work('ignored'),
      { vertexId: 'detached', milestone: 'subgraphCompletion' },
    ]);
    expect(
      snapshot.queryEffectivePrerequisiteMilestonesOf(work('child'))
        .effectiveMilestoneConstraints,
    ).toEqual([
      {
        waitingMilestone: work('child'),
        prerequisiteMilestone: {
          vertexId: 'detached',
          milestone: 'subgraphCompletion',
        },
        reason: 'subgraphCompletionDependency',
        declaredByVertexIds: ['root'],
      },
    ]);
    expect(
      snapshot.queryEffectivePrerequisiteMilestonesOf(work('detached'))
        .reachedMilestones,
    ).toEqual([work('separate')]);
    expect(
      snapshot.queryEffectiveDependentMilestonesOf({
        vertexId: 'detached',
        milestone: 'subgraphCompletion',
      }).reachedMilestones,
    ).toEqual([work('root'), work('child')]);
    expect(snapshot.explainMilestones([work('child'), work('child')])).toEqual([
      snapshot.explainMilestone(work('child')),
      snapshot.explainMilestone(work('child')),
    ]);
    const query = snapshot.queryEffectivePrerequisiteMilestonesOf(
      work('child'),
    );
    (
      query.effectiveMilestoneConstraints[0]!.declaredByVertexIds as string[]
    )[0] = 'changed';
    expect(
      snapshot.queryEffectivePrerequisiteMilestonesOf(work('child'))
        .effectiveMilestoneConstraints[0]!.declaredByVertexIds,
    ).toEqual(['root']);
    const revised = applyDagDefinitionRevisionBatch(topology, [
      {
        kind: 'replaceVertexDeclaration',
        vertexDeclaration: {
          ...topology.definition.vertexDeclarations[0]!,
          childDiscoverySlots: [],
          workWaitsForSubgraphCompletionOf: ['detached', 'child'],
        },
      },
    ]);
    if (revised.kind !== 'valid')
      throw new Error('Expected root C to preserve closure');
    const revisedSnapshot = captureDagMilestoneSnapshot(
      revised.validatedTopology.createIndependentRunnerFromValidatedTopology(),
    );
    expect(
      revisedSnapshot.queryEffectivePrerequisiteMilestonesOf(work('child'))
        .reachedMilestones,
    ).toEqual([]);
  },
);

test('deleting the only declaring parent preserves inherited waits of surviving shared children', () => {
  const builder = new DagTraversalBuilder<TestGraph, TestGraph, string>({
    ...inheritance,
    acceptedCompletedWorkVertexIds: new Set(['base']),
    dagDiscoverySource: graphAdapter({
      root: { children: ['left', 'right', 'base'], dependencies: [] },
      left: { children: ['child'], dependencies: ['base'] },
      right: { children: ['child'], dependencies: [] },
      child: { children: [], dependencies: [] },
      base: { children: [], dependencies: [] },
    }),
  });
  const deleteCurrent = () => ({
    commands: [
      {
        commandName:
          TraversalVisitorCommandName.DELETE_DAG_VERTEX_WITH_DEPENDENTS_AND_ORPHANED_DESCENDANTS as const,
      },
    ],
  });
  let beforeCascade: DagMilestoneSnapshot<string> | undefined;
  builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, (vertex) => {
    if (vertex.getVertexData() === 'left') return deleteCurrent();
    if (vertex.getVertexData() === 'right') {
      expect(graph.getVertexHandleByIdOrNull('left')).toBeNull();
      expect(graph.getVertexHandleByIdOrNull('child')).not.toBeNull();
      beforeCascade = captureDagMilestoneSnapshot(runner);
    }
    return undefined;
  });
  builder.registerVisitorForPhase(
    DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
    (vertex) => {
      if (vertex.getVertexData() === 'base') return deleteCurrent();
      return undefined;
    },
  );
  const runner = builder.createIndependentRunnerFromCurrentOptions();
  const graph = runner.getLiveResolvedGraphView();
  runner.runUntilSuspendedOrTerminal();
  expect(
    beforeCascade?.queryEffectivePrerequisiteMilestonesOf(work('child'))
      .effectiveMilestoneConstraints,
  ).toEqual([
    {
      waitingMilestone: work('child'),
      prerequisiteMilestone: work('base'),
      reason: 'workDependency',
      declaredByVertexIds: ['left'],
    },
  ]);
  expect(graph.getVertexHandleByIdOrNull('child')).toBeNull();
  expect(graph.getVertexHandleByIdOrNull('right')).not.toBeNull();
});

test.each([DagTraversalBuilder, AsyncDagTraversalBuilder])(
  '%p rejects inherited invalidity before seeded W can hide it',
  async (Builder) => {
    const builder = new Builder<TestGraph, TestGraph, string>({
      ...inheritance,
      acceptedCompletedWorkVertexIds: new Set(['child', 'root']),
      dagDiscoverySource: graphAdapter({
        root: { children: ['child'], dependencies: ['child', 'missing'] },
        child: { children: [], dependencies: [] },
      }),
    });
    const runner = builder.createIndependentRunnerFromCurrentOptions();
    await expect(
      (async () => runner.runUntilSuspendedOrTerminal())(),
    ).rejects.toMatchObject({
      diagnostics: {
        unresolvedPrerequisiteVertexIds: ['missing'],
        milestoneCycleWitnesses: [
          {
            milestones: [work('child'), work('child')],
            reasons: ['workDependency'],
          },
        ],
        effectiveMilestoneConstraints: expect.arrayContaining([
          {
            waitingMilestone: work('child'),
            prerequisiteMilestone: work('missing'),
            reason: 'workDependency',
            declaredByVertexIds: ['root'],
          },
        ]),
      },
    });
    expect(runner.captureProgressSnapshot().workAwaitingSettlement).toEqual([]);
    const diagnostics =
      runner.captureProgressSnapshot().invalidDependencyTopologyDiagnostics!;
    const childWait = diagnostics.effectiveMilestoneConstraints.find(
      ({ waitingMilestone, reason }) =>
        waitingMilestone.vertexId === 'child' && reason === 'workDependency',
    )!;
    (childWait.declaredByVertexIds as string[])[0] = 'changed';
    expect(
      runner
        .captureProgressSnapshot()
        .invalidDependencyTopologyDiagnostics?.effectiveMilestoneConstraints.find(
          ({ waitingMilestone, reason }) =>
            waitingMilestone.vertexId === 'child' &&
            reason === 'workDependency',
        )?.declaredByVertexIds,
    ).toEqual(['root']);
  },
);

test.each([DagTraversalBuilder, AsyncDagTraversalBuilder])(
  '%p rejects incompatible inheritance settings before source calls',
  (Builder) => {
    const dagDiscoverySource = {
      resolveRootVertex: jest.fn(),
      resolveChildVertexFromHint: jest.fn(),
    };
    expect(() =>
      Reflect.construct(Builder, [
        { ...inheritance, treeDiscoverySource: dagDiscoverySource },
      ]),
    ).toThrow('Dependency policies require a graph discovery source');
    expect(() =>
      Reflect.construct(Builder, [
        { dagDiscoverySource, structuralPrerequisiteInheritance: null },
      ]),
    ).toThrow(
      'structuralPrerequisiteInheritance must be unionWithStructuralAncestors',
    );
    const builder = new Builder({
      ...inheritance,
      dagDiscoverySource,
      discoveryTiming: 'completeBeforeAnyVisitor',
      undeclaredWorkToWorkPrerequisitePolicy: 'none',
    });
    expect(() =>
      builder.patchOptionsForFutureRunners({
        discoveryTiming: 'incrementalDuringTraversal',
      }),
    ).toThrow('Structural prerequisite inheritance requires eager discovery');
    expect(() =>
      builder.patchOptionsForFutureRunners({
        undeclaredWorkToWorkPrerequisitePolicy: 'waitForDiscoveringParentWork',
      }),
    ).toThrow(
      'Structural prerequisite inheritance conflicts with waitForDiscoveringParentWork',
    );
    expect(dagDiscoverySource.resolveRootVertex).not.toHaveBeenCalled();
  },
);

test('manually constructed diagnostics detach effective and original declaration provenance', () => {
  const input = {
    blockedVertexPrerequisiteReports: [],
    unresolvedPrerequisiteVertexIds: [],
    milestoneCycleVertexIdComponents: [],
    nonCyclePrerequisiteBlockedVertexIds: [],
    incompleteVertexIdsWithoutUnmetPrerequisites: [],
    originalMilestoneConstraints: [
      {
        waitingMilestone: work('child'),
        prerequisiteMilestone: work('base'),
        reason: 'workDependency' as const,
      },
    ],
  };
  const olderInput = new DagTraversalStallError(input).diagnostics;
  expect(olderInput.effectiveMilestoneConstraints).toEqual(
    input.originalMilestoneConstraints,
  );
  expect(olderInput.effectiveMilestoneConstraints[0]).not.toBe(
    olderInput.originalMilestoneConstraints[0],
  );
  const declaredByVertexIds = ['parent'];
  const labelledInput = new DagTraversalStallError({
    ...input,
    effectiveMilestoneConstraints: [
      { ...input.originalMilestoneConstraints[0]!, declaredByVertexIds },
    ],
  });
  declaredByVertexIds[0] = 'changed';
  expect(
    labelledInput.diagnostics.effectiveMilestoneConstraints[0]
      ?.declaredByVertexIds,
  ).toEqual(['parent']);
});

test('deleting C prerequisites cascades through inherited waits after the declaring parent is gone', () => {
  const source = graphAdapter({
    root: { children: ['ancestor', 'right', 'base'], dependencies: [] },
    ancestor: { children: ['left'], dependencies: [] },
    left: { children: ['child'], dependencies: [] },
    right: { children: ['child'], dependencies: [] },
    child: { children: [], dependencies: [] },
    base: { children: [], dependencies: [] },
  });
  const builder = new DagTraversalBuilder<TestGraph, TestGraph, string>({
    ...inheritance,
    dagDiscoverySource: {
      ...source,
      resolveChildVertexFromHint: (id) => {
        const result = source.resolveChildVertexFromHint(id);
        return id === 'left'
          ? {
              ...result,
              resolvedVertexInput: {
                ...result.resolvedVertexInput,
                workWaitsForSubgraphCompletionOf: ['base'],
              },
            }
          : result;
      },
    },
  });
  builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, (vertex) => {
    const id = vertex.getVertexData();
    if (id === 'base') {
      expect(graph.getVertexHandleByIdOrNull('left')).toBeNull();
      expect(graph.getVertexHandleByIdOrNull('child')).not.toBeNull();
      const child = runner
        .captureProgressSnapshot()
        .progressByVertexId.get('child');
      expect(child?.unmetSubgraphCompletionMilestoneVertexIds).toEqual([
        'base',
      ]);
    }
    return id === 'ancestor' || id === 'base'
      ? {
          commands: [
            {
              commandName:
                TraversalVisitorCommandName.DELETE_DAG_VERTEX_WITH_DEPENDENTS_AND_ORPHANED_DESCENDANTS,
            },
          ],
        }
      : undefined;
  });
  const runner = builder.createIndependentRunnerFromCurrentOptions();
  const graph = runner.getLiveResolvedGraphView();
  runner.runUntilSuspendedOrTerminal();
  expect(graph.getVertexHandleByIdOrNull('child')).toBeNull();
  expect(graph.getVertexHandleByIdOrNull('right')).not.toBeNull();
});

test.each([
  ['first', 'second'],
  ['second', 'first'],
])(
  'diamond inheritance follows all structural parents in either entry order (%s, %s)',
  (first, second) => {
    const inputs = {
      root: { children: [first, second, 'w', 'c'], dependencies: [] },
      first: { children: ['shared'], dependencies: ['w'] },
      second: { children: ['shared'], dependencies: ['c'] },
      shared: { children: [], dependencies: [] },
      w: { children: [], dependencies: [] },
      c: { children: [], dependencies: [] },
    };
    const runner = new DagTraversalBuilder<TestGraph, TestGraph, string>({
      ...inheritance,
      dagDiscoverySource: graphAdapter(inputs),
      acceptedCompletedWorkVertexIds: new Set(['w']),
      workCompletionPolicy: 'requireExternalWorkSettlement',
    }).createIndependentRunnerFromCurrentOptions();
    runner.runUntilSuspendedOrTerminal();
    expect(
      runner.captureProgressSnapshot().progressByVertexId.get('shared'),
    ).toMatchObject({
      workState: 'waitingForPrerequisiteMilestones',
      unmetWorkMilestoneVertexIds: ['c'],
    });
    const result = captureDagMilestoneSnapshot(
      runner,
    ).queryEffectivePrerequisiteMilestonesOf(work('shared'));
    expect(
      new Set(result.reachedMilestones.map(({ vertexId }) => vertexId)),
    ).toEqual(new Set(['w', 'c']));
  },
);

test.each(['ignore', 'honor'] as const)(
  'the hidden entry holder does not participate in inheritance (root policy=%s)',
  (rootPolicy) => {
    const topology = discoverValidateAndCaptureDag<TestGraph, string>({
      ...inheritance,
      sourceRootIsHiddenEntryHolder: true,
      rootWorkToWorkPrerequisitePolicy: rootPolicy,
      dagDiscoverySource: graphAdapter({
        root: { children: ['entry', 'base'], dependencies: ['private'] },
        entry: { children: ['child'], dependencies: ['base'] },
        child: { children: [], dependencies: [] },
        base: { children: [], dependencies: [] },
      }),
    });
    if (topology.kind !== 'valid') throw new Error('Expected valid forest');
    const runner =
      topology.validatedTopology.createIndependentRunnerFromValidatedTopology();
    const snapshot = captureDagMilestoneSnapshot(runner);
    expect(
      snapshot.queryEffectivePrerequisiteMilestonesOf(work('child'))
        .effectiveMilestoneConstraints,
    ).toEqual([
      {
        waitingMilestone: work('child'),
        prerequisiteMilestone: work('base'),
        reason: 'workDependency',
        declaredByVertexIds: ['entry'],
      },
    ]);
    expect(snapshot.explainMilestone(work('root')).kind).toBe('unresolved');
    runner.runUntilSuspendedOrTerminal();
    expect(runner.getTraversalLifecycleStatus()).toBe('FINISHED');
  },
);

test('legacy root ignore does not read the root W declaration getter', () => {
  const source = graphAdapter({
    root: { children: ['child'], dependencies: [] },
    child: { children: [], dependencies: [] },
  });
  const runner = new DagTraversalBuilder<TestGraph, TestGraph, string>({
    rootWorkToWorkPrerequisitePolicy: 'ignore',
    dagDiscoverySource: {
      ...source,
      resolveRootVertex: () => {
        const result = source.resolveRootVertex();
        Object.defineProperty(
          result.resolvedVertexInput,
          'workWaitsForWorkOf',
          {
            get() {
              throw new Error('Ignored metadata must remain unread');
            },
          },
        );
        return result;
      },
    },
  }).createIndependentRunnerFromCurrentOptions();
  runner.discoverValidateAndFreezeTopology();
  expect(
    captureDagMilestoneSnapshot(runner).queryEffectivePrerequisiteMilestonesOf(
      work('root'),
    ).reachedMilestones,
  ).toEqual([]);
});

test('effective legacy fallback waits do not claim authored declaration origins', () => {
  const source = graphAdapter({
    root: { children: ['child'], dependencies: [] },
    child: { children: [], dependencies: [] },
  });
  const runner = new DagTraversalBuilder<TestGraph, TestGraph, string>({
    undeclaredWorkToWorkPrerequisitePolicy: 'waitForDiscoveringParentWork',
    dagDiscoverySource: {
      ...source,
      resolveChildVertexFromHint: (id) => {
        const { vertexId, vertexContentInput } =
          source.resolveChildVertexFromHint(id).resolvedVertexInput;
        return {
          kind: 'vertexResolved',
          resolvedVertexInput: { vertexId, vertexContentInput },
        };
      },
    },
  }).createIndependentRunnerFromCurrentOptions();
  runner.discoverValidateAndFreezeTopology();
  expect(
    captureDagMilestoneSnapshot(runner).queryEffectivePrerequisiteMilestonesOf(
      work('child'),
    ).effectiveMilestoneConstraints,
  ).toEqual([
    {
      waitingMilestone: work('child'),
      prerequisiteMilestone: work('root'),
      reason: 'workDependency',
    },
  ]);
});

test.each([false, true])(
  'preparation and replay share one capture of non-enumerable policies (async=%s)',
  async (useAsync) => {
    const dagDiscoverySource = graphAdapter({
      root: { children: ['child'], dependencies: ['child'] },
      child: { children: [], dependencies: [] },
    });
    const rootPolicy = jest.fn(() => 'ignore' as const);
    const inheritancePolicy = jest.fn(
      () => inheritance.structuralPrerequisiteInheritance,
    );
    const input = Object.defineProperties(
      { dagDiscoverySource },
      {
        rootWorkToWorkPrerequisitePolicy: { get: rootPolicy },
        structuralPrerequisiteInheritance: { get: inheritancePolicy },
      },
    );
    const result = useAsync
      ? await discoverValidateAndCaptureDagAsync<TestGraph, string>(input)
      : discoverValidateAndCaptureDag<TestGraph, string>(input);
    if (result.kind !== 'valid')
      throw new Error('Expected valid capture with root W ignored');
    const topology = result.validatedTopology;
    expect(topology.rootWorkToWorkPrerequisitePolicy).toBe('ignore');
    expect(topology.structuralPrerequisiteInheritance).toBe(
      'unionWithStructuralAncestors',
    );
    expect(
      topology.definition.vertexDeclarations[0]?.workWaitsForWorkOf,
    ).toEqual(['child']);
    expect(
      topology
        .createIndependentRunnerFromValidatedTopology()
        .getTraversalStopReason(),
    ).toBe('prepared');
    expect(rootPolicy).toHaveBeenCalledTimes(1);
    expect(inheritancePolicy).toHaveBeenCalledTimes(1);
  },
);

test('definition preparation shares one own policy snapshot across closure and replay', () => {
  const definition: DagDefinition<null, string> = {
    entry: { kind: 'root', vertexId: 'root' },
    omittedVertexIds: [],
    vertexDeclarations: [
      declaration('root', [], ['detached']),
      declaration('detached'),
    ],
  };
  const inheritedOptions = Object.create({
    rootWorkToWorkPrerequisitePolicy: 'ignore',
  });
  const result = validateAndPrepareDagDefinition(definition, inheritedOptions);
  if (result.kind !== 'valid')
    throw new Error('Expected inherited policy to be ignored');
  expect(result.validatedTopology.rootWorkToWorkPrerequisitePolicy).toBe(
    'honor',
  );

  const policy = jest.fn(() => 'ignore' as const);
  const options = Object.defineProperty(
    {},
    'rootWorkToWorkPrerequisitePolicy',
    { get: policy },
  );
  expect(validateAndPrepareDagDefinition(definition, options)).toEqual({
    kind: 'invalid',
    issues: [{ kind: 'outsideEntryDiscoveryClosure', vertexIds: ['detached'] }],
  });
  expect(policy).toHaveBeenCalledTimes(1);
});
