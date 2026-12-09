import type { DagMilestone } from '@core/errors/DagTraversalStallError';
import type { VertexDataAndChildHintTypes } from '@core/TreeTypeParameters';
import type {
  AsyncDagExternalWorkSession,
  DagExternalWorkSession,
} from '../coordinateDag';
import type { AsyncDagTraversalBuilderOptionsPatch } from './AsyncDagTraversalInstanceConfig';
import type { AsyncDagTraversalRunner } from './AsyncDagTraversalRunner';
import type { DagDefinition } from './DagDefinition';
import type { DagTraversalBuilderOptionsPatch } from './DagTraversalInstanceConfig';
import type { DagTraversalRunner } from './DagTraversalRunner';

export type ValidatedDagTopologyLiveVertexSummary<Data, VertexId> = Readonly<{
  vertexId: VertexId;
  data: Data;
  liveStructuralChildVertexIds: readonly VertexId[];
  workWaitsForWorkOf: readonly VertexId[];
  workWaitsForSubgraphCompletionOf: readonly VertexId[];
}>;

type OwnedOptions = {
  dagDiscoverySource?: never;
  treeDiscoverySource?: never;
  sourceRootIsHiddenEntryHolder?: never;
  discoveryTiming?: never;
  rootWorkToWorkPrerequisitePolicy?: never;
  structuralPrerequisiteInheritance?: never;
  undeclaredWorkToWorkPrerequisitePolicy?: never;
  transformChildHintsBeforeResolution?: never;
  traversalRunnerInternalObjects?: never;
};

export type ValidatedDagTopologyRunnerOptions<Data, VertexId> = Pick<
  DagTraversalBuilderOptionsPatch<
    VertexDataAndChildHintTypes<Data, VertexId>,
    VertexDataAndChildHintTypes<Data, VertexId>,
    VertexId
  >,
  | 'visitors'
  | 'acceptedCompletedWorkVertexIds'
  | 'acceptedAbandonedWorkVertexIds'
  | 'workCompletionPolicy'
  | 'retainDiscoveredGraphBeforeVisitorCommands'
> &
  OwnedOptions;

export type ValidatedDagTopologyAsyncRunnerOptions<Data, VertexId> = Pick<
  AsyncDagTraversalBuilderOptionsPatch<
    VertexDataAndChildHintTypes<Data, VertexId>,
    VertexDataAndChildHintTypes<Data, VertexId>,
    VertexId
  >,
  | 'visitors'
  | 'acceptedCompletedWorkVertexIds'
  | 'acceptedAbandonedWorkVertexIds'
  | 'workCompletionPolicy'
  | 'retainDiscoveredGraphBeforeVisitorCommands'
  | 'maxConcurrentCallbackInvocations'
> &
  OwnedOptions;

export type DagExternalWorkSessionOptions<VertexId> = OwnedOptions & {
  acceptedCompletedWorkVertexIds?: ReadonlySet<VertexId>;
  acceptedAbandonedWorkVertexIds?: ReadonlySet<VertexId>;
  visitors?: never;
  workCompletionPolicy?: never;
  retainDiscoveredGraphBeforeVisitorCommands?: never;
};

export type AsyncDagExternalWorkSessionOptions<VertexId> =
  DagExternalWorkSessionOptions<VertexId> & {
    maxConcurrentCallbackInvocations?: number;
  };

export type DagWeightedWorkChainQuery<VertexId> = Readonly<{
  /** Supplies a finite, nonnegative work weight once per live vertex in declaration order. */
  weightOf: (vertexId: VertexId) => number;
  /** Follows constraints from waiter to prerequisite or in the reverse direction. */
  direction: 'prerequisites' | 'dependents';
}>;

export type DagWeightedWorkChainResult<VertexId> = Readonly<{
  /** Lists the longest-chain weight for each live starting vertex in declaration order. */
  totalWeightByVertexId: ReadonlyMap<VertexId, number>;
  /**
   * Returns a detached longest chain in traversal order, starting at the given vertex's
   * work completion, or null for a non-live ID. Takes time proportional to the returned chain.
   */
  getChainFromOrNull(
    startingVertexId: VertexId,
  ): readonly DagMilestone<VertexId>[] | null;
}>;

/** An in-memory validated topology; data and identities remain shallow caller values. */
export interface ValidatedReusableDagTopology<Data, VertexId = unknown> {
  /** Frozen projection of retained vertices and children, excluding omissions; not a live view or round-trip definition. */
  readonly liveVertexSummaries: readonly ValidatedDagTopologyLiveVertexSummary<
    Data,
    VertexId
  >[];
  /** Faithful ordered entry, slots, omissions, and W/C declarations for reconstruction or revision. */
  readonly definition: DagDefinition<Data, VertexId>;
  readonly rootWorkToWorkPrerequisitePolicy: 'honor' | 'ignore';
  readonly structuralPrerequisiteInheritance: 'unionWithStructuralAncestors' | undefined;
  /**
   * Computes longest chains through the effective milestone constraints, evaluating
   * the supplied weight callback after validating the options. Takes time linear
   * in live vertices and effective constraints, plus the cost of the callback.
   */
  queryLongestWeightedWorkChains(
    options: DagWeightedWorkChainQuery<VertexId>,
  ): DagWeightedWorkChainResult<VertexId>;
  createIndependentRunnerFromValidatedTopology(
    options?: ValidatedDagTopologyRunnerOptions<Data, VertexId>,
  ): DagTraversalRunner<
    VertexDataAndChildHintTypes<Data, VertexId>,
    VertexDataAndChildHintTypes<Data, VertexId>,
    VertexId
  >;
  createIndependentAsyncRunnerFromValidatedTopology(
    options?: ValidatedDagTopologyAsyncRunnerOptions<Data, VertexId>,
  ): Promise<
    AsyncDagTraversalRunner<
      VertexDataAndChildHintTypes<Data, VertexId>,
      VertexDataAndChildHintTypes<Data, VertexId>,
      VertexId
    >
  >;
  createExternalWorkSession(
    options?: DagExternalWorkSessionOptions<VertexId>,
  ): DagExternalWorkSession<VertexId>;
  createAsyncExternalWorkSession(
    options?: AsyncDagExternalWorkSessionOptions<VertexId>,
  ): Promise<AsyncDagExternalWorkSession<VertexId>>;
}
