import type {
  DagMilestoneConstraint,
  DagMilestone,
} from '@core/errors/DagTraversalStallError';
import type { DagInspectionState } from '@core/graph/types';
import { makeMilestoneQuery } from '@core/graph/queryMilestones';
import type { DagVertexProgress, DagWorkState } from './DagProgress';

export type DagMilestoneQueryOptions = {
  /** Include every reachable milestone in breadth-first order. Defaults to direct neighbors. */
  readonly includeTransitiveMilestones?: boolean;
};

export type DagMilestoneQueryResult<VertexId = unknown> = Readonly<{
  reachedMilestones: readonly DagMilestone<VertexId>[];
  originalMilestoneConstraints: readonly DagMilestoneConstraint<VertexId>[];
  discoveryComplete: boolean;
}>;

export type DagEffectiveMilestoneQueryResult<VertexId = unknown> = Readonly<{
  reachedMilestones: readonly DagMilestone<VertexId>[];
  effectiveMilestoneConstraints: readonly DagMilestoneConstraint<VertexId>[];
  discoveryComplete: boolean;
}>;

/** Endpoint facts at the captured milestone; completed W need not satisfy C. */
export type DagMilestoneStatus =
  | { kind: 'live'; workState: DagWorkState; milestoneSatisfied: boolean }
  | { kind: 'omitted' | 'deleted' | 'unresolved' };

type WorkTarget<VertexId> = { vertexId: VertexId; milestone: 'workCompletion' };
type CompletionTarget<VertexId> = {
  vertexId: VertexId;
  milestone: 'subgraphCompletion';
};

/** Effective unmet constraints followed by terminal scheduler facts in BFS order. */
export type DagMilestoneBlocker<VertexId = unknown> =
  | (DagMilestoneConstraint<VertexId> & {
      kind: 'unmetMilestoneConstraint';
      waiterStatus: DagMilestoneStatus;
      prerequisiteStatus: DagMilestoneStatus;
    })
  | {
      kind: 'workCompletionUncommitted';
      targetMilestone: WorkTarget<VertexId>;
      workState: Exclude<
        DagWorkState,
        'workCompletionCommitted' | 'workAbandoned'
      >;
    }
  | {
      kind: 'prerequisiteAbandoned';
      targetMilestone: WorkTarget<VertexId>;
    }
  | {
      kind: 'childDiscoveryNotClosed' | 'subgraphCompletionCommitPending';
      targetMilestone: CompletionTarget<VertexId>;
    };

export type DagMilestoneExplanation<VertexId = unknown> =
  | Readonly<{
      kind: 'unresolved' | 'deleted';
      targetMilestone: DagMilestone<VertexId>;
      discoveryComplete: boolean;
    }>
  | Readonly<{
      kind: 'live';
      targetMilestone: DagMilestone<VertexId>;
      milestoneSatisfied: boolean;
      progress: DagVertexProgress<VertexId>;
      blockers: readonly DagMilestoneBlocker<VertexId>[];
      discoveryComplete: boolean;
    }>
  | Readonly<{
      kind: 'omitted';
      targetMilestone: DagMilestone<VertexId>;
      milestoneSatisfied: true;
      progress: null;
      blockers: readonly DagMilestoneBlocker<VertexId>[];
      discoveryComplete: boolean;
    }>;

/** Captured milestone constraints and progress facts, independent of subsequent runner progress. */
export interface DagMilestoneSnapshot<VertexId = unknown> {
  /** Explains the target using captured progress and reachable unmet effective constraints. */
  explainMilestone(
    targetMilestone: DagMilestone<VertexId>,
  ): DagMilestoneExplanation<VertexId>;
  /** Explains each target in input order and preserves duplicates as detached results. */
  explainMilestones(
    targetMilestones: readonly DagMilestone<VertexId>[],
  ): readonly DagMilestoneExplanation<VertexId>[];
  /** Follows original constraints from the target toward prerequisites. */
  queryOriginalPrerequisiteMilestonesOf(
    targetMilestone: DagMilestone<VertexId>,
    options?: DagMilestoneQueryOptions,
  ): DagMilestoneQueryResult<VertexId>;
  /** Follows original constraints from the target toward dependents. */
  queryOriginalDependentMilestonesOf(
    targetMilestone: DagMilestone<VertexId>,
    options?: DagMilestoneQueryOptions,
  ): DagMilestoneQueryResult<VertexId>;
  /** Follows effective constraints from the target toward prerequisites. */
  queryEffectivePrerequisiteMilestonesOf(
    targetMilestone: DagMilestone<VertexId>,
    options?: DagMilestoneQueryOptions,
  ): DagEffectiveMilestoneQueryResult<VertexId>;
  /** Follows effective constraints from the target toward dependents. */
  queryEffectiveDependentMilestonesOf(
    targetMilestone: DagMilestone<VertexId>,
    options?: DagMilestoneQueryOptions,
  ): DagEffectiveMilestoneQueryResult<VertexId>;
}

/** @internal Captured once for navigation and progress explanations. */
export type DagInspectionSnapshot<VertexId> = {
  state: DagInspectionState<VertexId>;
  progressByVertexId: ReadonlyMap<VertexId, DagVertexProgress<VertexId>>;
  edges: readonly DagMilestoneConstraint<VertexId>[];
  effectiveEdges: readonly DagMilestoneConstraint<VertexId>[];
};

/** @internal No caller receives the captured state or adjacency records. */
export function makeDagInspection<VertexId>(
  snapshot: DagInspectionSnapshot<VertexId>,
): DagMilestoneSnapshot<VertexId> {
  const identities = new Map(
    snapshot.state.identityStates.map((item) => [item.vertexId, item.kind]),
  );
  const scheduling = new Map(
    snapshot.state.schedulingStates.map((item) => [item.vertexId, item]),
  );
  const computeStatus = (
    targetMilestone: DagMilestone<VertexId>,
  ): DagMilestoneStatus => {
    const kind = identities.get(targetMilestone.vertexId);
    if (kind !== 'live') return { kind: kind ?? 'unresolved' };
    const state = scheduling.get(targetMilestone.vertexId)!;
    return {
      kind: 'live',
      workState: snapshot.progressByVertexId.get(targetMilestone.vertexId)!
        .workState,
      milestoneSatisfied:
        targetMilestone.milestone === 'workCompletion'
          ? state.initialCommitted
          : state.completionCommitted,
    };
  };
  const workStatuses = new Map<VertexId, DagMilestoneStatus>();
  const completionStatuses = new Map<VertexId, DagMilestoneStatus>();
  const status = (targetMilestone: DagMilestone<VertexId>) => {
    const { vertexId, milestone } = targetMilestone;
    const statuses =
      milestone === 'workCompletion' ? workStatuses : completionStatuses;
    let result = statuses.get(vertexId);
    if (result === undefined) {
      result = computeStatus(targetMilestone);
      statuses.set(vertexId, result);
    }
    return result;
  };
  const milestoneSatisfied = (targetMilestone: DagMilestone<VertexId>) => {
    const endpoint = status(targetMilestone);
    return (
      endpoint.kind === 'omitted' ||
      (endpoint.kind === 'live' && endpoint.milestoneSatisfied)
    );
  };
  const copyProgress = (id: VertexId): DagVertexProgress<VertexId> => {
    const progress = snapshot.progressByVertexId.get(id)!;
    return {
      ...progress,
      unmetPrerequisiteVertexIds: progress.unmetPrerequisiteVertexIds.slice(),
      unmetWorkMilestoneVertexIds: progress.unmetWorkMilestoneVertexIds.slice(),
      unmetSubgraphCompletionMilestoneVertexIds:
        progress.unmetSubgraphCompletionMilestoneVertexIds.slice(),
    };
  };
  type Walk = ReturnType<typeof makeMilestoneQuery<VertexId>>;
  let walkAuthored: Walk | undefined;
  let walkEffective: Walk | undefined;
  const getEffectiveWalk = () =>
    (walkEffective ??= makeMilestoneQuery(snapshot.effectiveEdges));
  const unmetConstraints = new WeakMap<
    DagMilestoneConstraint<VertexId>,
    boolean
  >();
  const isUnmetConstraint = (edge: DagMilestoneConstraint<VertexId>) => {
    const cached = unmetConstraints.get(edge);
    if (cached !== undefined) return cached;
    const waiter = status(edge.waitingMilestone);
    const unmet =
      !(
        edge.waitingMilestone.milestone === 'workCompletion' &&
        waiter.kind === 'live' &&
        waiter.workState === 'workAbandoned'
      ) && !milestoneSatisfied(edge.prerequisiteMilestone);
    unmetConstraints.set(edge, unmet);
    return unmet;
  };
  const explainMilestone = (
    input: DagMilestone<VertexId>,
  ): DagMilestoneExplanation<VertexId> => {
    const targetMilestone = {
      vertexId: input.vertexId,
      milestone: input.milestone,
    };
    const discoveryComplete = snapshot.state.discoveryComplete;
    const kind = identities.get(targetMilestone.vertexId);
    if (kind === undefined || kind === 'deleted')
      return {
        kind: kind === undefined ? 'unresolved' : kind,
        targetMilestone,
        discoveryComplete,
      };
    if (kind === 'omitted')
      return {
        kind: 'omitted',
        targetMilestone,
        milestoneSatisfied: true,
        progress: null,
        blockers: [],
        discoveryComplete,
      };
    const isSatisfied = milestoneSatisfied(targetMilestone);
    const blockers: DagMilestoneBlocker<VertexId>[] = [];
    if (!isSatisfied) {
      // Start unsatisfied and admit only unmet endpoints: satisfied nodes never enter the queue.
      const reachable = getEffectiveWalk()(
        targetMilestone,
        'prerequisites',
        true,
        isUnmetConstraint,
      );
      const blockedWork = new Set<VertexId>();
      for (const edge of reachable.edges) {
        blockers.push({
          ...edge,
          kind: 'unmetMilestoneConstraint',
          waiterStatus: { ...status(edge.waitingMilestone) },
          prerequisiteStatus: { ...status(edge.prerequisiteMilestone) },
        });
        if (edge.waitingMilestone.milestone === 'workCompletion')
          blockedWork.add(edge.waitingMilestone.vertexId);
      }
      for (const current of [targetMilestone, ...reachable.milestones]) {
        const endpoint = status(current);
        if (endpoint.kind !== 'live') continue;
        if (current.milestone === 'workCompletion') {
          if (endpoint.workState === 'workAbandoned') {
            blockers.push({
              kind: 'prerequisiteAbandoned',
              targetMilestone: {
                vertexId: current.vertexId,
                milestone: 'workCompletion',
              },
            });
          } else if (!blockedWork.has(current.vertexId))
            blockers.push({
              kind: 'workCompletionUncommitted',
              targetMilestone: {
                vertexId: current.vertexId,
                milestone: 'workCompletion',
              },
              workState: endpoint.workState as Exclude<
                DagWorkState,
                'workCompletionCommitted' | 'workAbandoned'
              >,
            });
        } else {
          const state = scheduling.get(current.vertexId)!;
          if (state.expansion !== 'closed')
            blockers.push({
              kind: 'childDiscoveryNotClosed',
              targetMilestone: {
                vertexId: current.vertexId,
                milestone: 'subgraphCompletion',
              },
            });
          else if (state.initialCommitted && state.remainingChildren === 0)
            blockers.push({
              kind: 'subgraphCompletionCommitPending',
              targetMilestone: {
                vertexId: current.vertexId,
                milestone: 'subgraphCompletion',
              },
            });
        }
      }
    }
    return {
      kind: 'live',
      targetMilestone,
      milestoneSatisfied: isSatisfied,
      progress: copyProgress(targetMilestone.vertexId),
      blockers,
      discoveryComplete,
    };
  };
  const query = (
    input: DagMilestone<VertexId>,
    direction: 'prerequisites' | 'dependents',
    queryWalk: Walk,
    options: DagMilestoneQueryOptions = {},
  ) => {
    const targetMilestone = {
      vertexId: input.vertexId,
      milestone: input.milestone,
    };
    return identities.has(targetMilestone.vertexId)
      ? queryWalk(
          targetMilestone,
          direction,
          options.includeTransitiveMilestones ?? false,
        )
      : { milestones: [], edges: [] };
  };
  const original = (
    target: DagMilestone<VertexId>,
    direction: 'prerequisites' | 'dependents',
    options?: DagMilestoneQueryOptions,
  ): DagMilestoneQueryResult<VertexId> => {
    walkAuthored ??= makeMilestoneQuery(snapshot.edges);
    const { milestones, edges } = query(
      target,
      direction,
      walkAuthored,
      options,
    );
    return {
      reachedMilestones: milestones,
      originalMilestoneConstraints: edges,
      discoveryComplete: snapshot.state.discoveryComplete,
    };
  };
  const effective = (
    target: DagMilestone<VertexId>,
    direction: 'prerequisites' | 'dependents',
    options?: DagMilestoneQueryOptions,
  ): DagEffectiveMilestoneQueryResult<VertexId> => {
    const { milestones, edges } = query(
      target,
      direction,
      getEffectiveWalk(),
      options,
    );
    return {
      reachedMilestones: milestones,
      effectiveMilestoneConstraints: edges,
      discoveryComplete: snapshot.state.discoveryComplete,
    };
  };
  return {
    explainMilestone,
    explainMilestones: (targets) => targets.map(explainMilestone),
    queryOriginalPrerequisiteMilestonesOf: (targetMilestone, options) =>
      original(targetMilestone, 'prerequisites', options),
    queryOriginalDependentMilestonesOf: (targetMilestone, options) =>
      original(targetMilestone, 'dependents', options),
    queryEffectivePrerequisiteMilestonesOf: (targetMilestone, options) =>
      effective(targetMilestone, 'prerequisites', options),
    queryEffectiveDependentMilestonesOf: (targetMilestone, options) =>
      effective(targetMilestone, 'dependents', options),
  };
}
