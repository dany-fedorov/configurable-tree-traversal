import type { MilestoneDeclaration } from '@core/scheduling/dependencyMilestones';
import { buildDependencyMilestoneConstraints } from '@core/scheduling/dependencyMilestones';
import { declaredMilestoneTopology } from '@core/scheduling/structuralPrerequisites';
import { assertOwnKeys } from '@core/assertPublicOptions';
import type { VertexDataAndChildHintTypes } from '@core/TreeTypeParameters';
import type { ResolvedGraphsContainer } from '@core/graph/ResolvedGraphsContainer';
import type { DagDefinition } from './DagDefinition';
import { captureDagDefinition, definitionSource } from './definitionSource';
import { DagTraversalBuilder } from '../DagTraversal';
import { AsyncDagTraversalBuilder } from '../AsyncDagTraversal';
import {
  bindDagExternalWorkSession,
  bindAsyncDagExternalWorkSession,
} from '../coordinateDag';
import { queryWeightedWorkChains } from './weightedWorkChains';
import type {
  DagWeightedWorkChainQuery,
  ValidatedReusableDagTopology,
  ValidatedDagTopologyRunnerOptions,
  ValidatedDagTopologyAsyncRunnerOptions,
} from './PreparedDag';

export function assertPreparedOptions(
  options: object,
  allowed: readonly string[],
): void {
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      throw new TypeError(
        'Unsupported option: prepared DAGs own source and topology',
      );
    }
  }
}

/** Snapshot accepted topology; replay uses fresh vertices and normalized ID hints. */
export function makePreparedDag<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  VertexId,
>(
  container: ResolvedGraphsContainer<
    SourceVertexTypes,
    SourceVertexTypes,
    VertexId
  >,
  candidates: ReadonlySet<VertexId>,
  rootWorkToWorkPrerequisitePolicy: 'honor' | 'ignore',
  structuralPrerequisiteInheritance: 'unionWithStructuralAncestors' | undefined,
  authoredDefinition?: DagDefinition<SourceVertexTypes['VertexData'], VertexId>,
): ValidatedReusableDagTopology<SourceVertexTypes['VertexData'], VertexId> {
  type Data = SourceVertexTypes['VertexData'];
  type Replay = VertexDataAndChildHintTypes<Data, VertexId>;
  // Definition preparation can retain authored entry mode and declaration order,
  // rather than recapturing the hidden holder used for omitted empty entries.
  const definition =
    authoredDefinition ?? captureDagDefinition(container, candidates);
  const liveVertexSummaries = Object.freeze(
    definition.vertexDeclarations.map((vertex) =>
      Object.freeze({
        vertexId: vertex.vertexId,
        data: vertex.data,
        liveStructuralChildVertexIds: Object.freeze(
          vertex.childDiscoverySlots.flatMap((slot) =>
            slot.kind === 'vertex' ? [slot.vertexId] : [],
          ),
        ),
        workWaitsForWorkOf: vertex.workWaitsForWorkOf,
        workWaitsForSubgraphCompletionOf:
          vertex.workWaitsForSubgraphCompletionOf,
      }),
    ),
  );
  // Read effective waits from the validated store in authored declaration order.
  const effectiveById = new Map(
    declaredMilestoneTopology(container, false).map((declaration) => [
      declaration.id,
      declaration,
    ]),
  );
  // Ranking needs the effective waits, without copying their declaring origins
  // on each query.
  const weightedChainDeclarations = liveVertexSummaries.map(({ vertexId }) => {
    const { work, complete, children } = effectiveById.get(vertexId)!;
    return { id: vertexId, work, complete, children };
  }) as MilestoneDeclaration<VertexId>[];
  const runnerFields = [
    'visitors',
    'acceptedCompletedWorkVertexIds',
    'acceptedAbandonedWorkVertexIds',
    'workCompletionPolicy',
    'retainDiscoveredGraphBeforeVisitorCommands',
  ];
  const createIndependentRunnerFromValidatedTopology = (
    options: ValidatedDagTopologyRunnerOptions<Data, VertexId> = {},
  ) => {
    assertPreparedOptions(options, runnerFields);
    return new DagTraversalBuilder<Replay, Replay, VertexId>({
      ...options,
      ...definitionSource(definition),
      rootWorkToWorkPrerequisitePolicy,
      ...(structuralPrerequisiteInheritance === undefined
        ? {}
        : { structuralPrerequisiteInheritance }),
      undeclaredWorkToWorkPrerequisitePolicy: 'none',
    })
      .createIndependentRunnerFromCurrentOptions()
      .discoverValidateAndFreezeTopology();
  };
  const createIndependentAsyncRunnerFromValidatedTopology = async (
    options: ValidatedDagTopologyAsyncRunnerOptions<Data, VertexId> = {},
  ) => {
    assertPreparedOptions(options, [
      ...runnerFields,
      'maxConcurrentCallbackInvocations',
    ]);
    return new AsyncDagTraversalBuilder<Replay, Replay, VertexId>({
      ...options,
      ...definitionSource(definition),
      rootWorkToWorkPrerequisitePolicy,
      ...(structuralPrerequisiteInheritance === undefined
        ? {}
        : { structuralPrerequisiteInheritance }),
      undeclaredWorkToWorkPrerequisitePolicy: 'none',
    })
      .createIndependentRunnerFromCurrentOptions()
      .discoverValidateAndFreezeTopology();
  };
  return Object.freeze({
    liveVertexSummaries,
    definition,
    rootWorkToWorkPrerequisitePolicy,
    structuralPrerequisiteInheritance,
    queryLongestWeightedWorkChains: (
      options: DagWeightedWorkChainQuery<VertexId>,
    ) => {
      assertOwnKeys(options, ['direction', 'weightOf']);
      const { direction, weightOf } = options;
      if (direction !== 'prerequisites' && direction !== 'dependents')
        throw new TypeError(
          'Weighted work-chain direction must be prerequisites or dependents',
        );
      if (typeof weightOf !== 'function')
        throw new TypeError('Weighted work-chain weightOf must be a function');
      return queryWeightedWorkChains(
        buildDependencyMilestoneConstraints(weightedChainDeclarations),
        { direction, weightOf },
      );
    },
    createIndependentRunnerFromValidatedTopology,
    createIndependentAsyncRunnerFromValidatedTopology,
    createExternalWorkSession: (options = {}) => {
      assertPreparedOptions(options, [
        'acceptedCompletedWorkVertexIds',
        'acceptedAbandonedWorkVertexIds',
      ]);
      return bindDagExternalWorkSession(
        createIndependentRunnerFromValidatedTopology({
          ...options,
          workCompletionPolicy: 'requireExternalWorkSettlement',
        }),
      );
    },
    createAsyncExternalWorkSession: async (options = {}) => {
      assertPreparedOptions(options, [
        'acceptedCompletedWorkVertexIds',
        'acceptedAbandonedWorkVertexIds',
        'maxConcurrentCallbackInvocations',
      ]);
      return bindAsyncDagExternalWorkSession(
        await createIndependentAsyncRunnerFromValidatedTopology({
          ...options,
          workCompletionPolicy: 'requireExternalWorkSettlement',
        }),
      );
    },
  });
}
