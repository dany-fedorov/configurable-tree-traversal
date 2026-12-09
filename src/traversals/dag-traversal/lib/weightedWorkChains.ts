import type {
  DagMilestone,
  DagMilestoneConstraint,
} from '@core/errors/DagTraversalStallError';
import type {
  DagWeightedWorkChainQuery,
  DagWeightedWorkChainResult,
} from './PreparedDag';

type MilestoneNode<VertexId> = {
  readonly milestone: DagMilestone<VertexId>;
  readonly weight: number;
  readonly successors: MilestoneNode<VertexId>[];
  readonly predecessors: MilestoneNode<VertexId>[];
  remainingSuccessors: number;
  totalWeight: number;
};

function createNode<VertexId>(
  milestone: DagMilestone<VertexId>,
  weight: number,
): MilestoneNode<VertexId> {
  return {
    milestone,
    weight,
    successors: [],
    predecessors: [],
    remainingSuccessors: 0,
    totalWeight: 0,
  };
}

function calculateWeightedWorkChains<VertexId>(
  constraints: readonly DagMilestoneConstraint<VertexId>[],
  { direction, weightOf }: DagWeightedWorkChainQuery<VertexId>,
) {
  const workByVertexId = new Map<VertexId, DagMilestone<VertexId>>();
  const nodes = new Map<DagMilestone<VertexId>, MilestoneNode<VertexId>>();
  for (const edge of constraints) {
    // Own-work constraints occur once per live declaration, in declaration order.
    if (edge.reason !== 'ownWork') continue;
    const { prerequisiteMilestone: work, waitingMilestone: completion } = edge;
    const weight = weightOf(work.vertexId);
    if (!Number.isFinite(weight) || weight < 0) {
      throw new RangeError(
        'A DAG work-chain weight must be finite and nonnegative',
      );
    }
    workByVertexId.set(work.vertexId, work);
    nodes.set(work, createNode(work, weight));
    nodes.set(completion, createNode(completion, 0));
  }

  for (const { waitingMilestone, prerequisiteMilestone } of constraints) {
    const waiting = nodes.get(waitingMilestone);
    const prerequisite = nodes.get(prerequisiteMilestone);
    // Omitted endpoints do not extend paths through the live topology.
    if (waiting === undefined || prerequisite === undefined) continue;
    const [from, to] =
      direction === 'prerequisites'
        ? [waiting, prerequisite]
        : [prerequisite, waiting];
    from.successors.push(to);
    to.predecessors.push(from);
    from.remainingSuccessors++;
  }

  const continuations = new Map<
    DagMilestone<VertexId>,
    DagMilestone<VertexId>
  >();
  const ready = Array.from(nodes.values()).filter(
    (node) => node.remainingSuccessors === 0,
  );
  // Start at sinks. A node can be scored once all its successors have a score.
  for (const node of ready) {
    let bestWeight = -1;
    for (const successor of node.successors) {
      const weightThroughSuccessor = node.weight + successor.totalWeight;
      if (weightThroughSuccessor > bestWeight) {
        bestWeight = weightThroughSuccessor;
        continuations.set(node.milestone, successor.milestone);
      }
    }
    node.totalWeight = Math.max(node.weight, bestWeight);
    if (!Number.isFinite(node.totalWeight)) {
      throw new RangeError('A DAG work-chain total weight must be finite');
    }
    for (const predecessor of node.predecessors) {
      predecessor.remainingSuccessors--;
      if (predecessor.remainingSuccessors === 0) ready.push(predecessor);
    }
  }

  const totalWeightByVertexId = new Map(
    Array.from(workByVertexId, ([id, work]) => [
      id,
      nodes.get(work)!.totalWeight,
    ]),
  );
  return { totalWeightByVertexId, workByVertexId, continuations };
}

/** Retain only start milestones and continuations for lazy path reconstruction. */
export function queryWeightedWorkChains<VertexId>(
  constraints: readonly DagMilestoneConstraint<VertexId>[],
  options: DagWeightedWorkChainQuery<VertexId>,
): DagWeightedWorkChainResult<VertexId> {
  const { totalWeightByVertexId, workByVertexId, continuations } =
    calculateWeightedWorkChains(constraints, options);
  return {
    totalWeightByVertexId,
    getChainFromOrNull(startingVertexId) {
      let milestone = workByVertexId.get(startingVertexId);
      if (milestone === undefined) return null;
      const chain: DagMilestone<VertexId>[] = [];
      while (milestone !== undefined) {
        chain.push({ ...milestone });
        milestone = continuations.get(milestone);
      }
      return chain;
    },
  };
}
