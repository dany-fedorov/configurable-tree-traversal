import { copyDagMilestoneConstraint } from '@core/errors/DagTraversalStallError';
import type {
  DagMilestoneConstraint,
  DagMilestone,
} from '@core/errors/DagTraversalStallError';

type MilestoneKind = DagMilestone['milestone'];
type Constraint<VertexId> = DagMilestoneConstraint<VertexId>;
type Adjacency<VertexId> = Map<
  VertexId,
  Map<MilestoneKind, DagMilestoneConstraint<VertexId>[]>
>;

/** Index constraints once and reuse them for detached navigation results. */
export function makeMilestoneQuery<VertexId>(
  edges: readonly DagMilestoneConstraint<VertexId>[],
) {
  const forward: Adjacency<VertexId> = new Map();
  const reverse: Adjacency<VertexId> = new Map();
  const append = (
    adjacency: Adjacency<VertexId>,
    endpoint: DagMilestone<VertexId>,
    edge: DagMilestoneConstraint<VertexId>,
  ) => {
    let pair = adjacency.get(endpoint.vertexId);
    if (pair === undefined) {
      pair = new Map();
      adjacency.set(endpoint.vertexId, pair);
    }
    const adjacent = pair.get(endpoint.milestone);
    if (adjacent === undefined) pair.set(endpoint.milestone, [edge]);
    else adjacent.push(edge);
  };
  for (const edge of edges) {
    const copy = copyDagMilestoneConstraint(edge);
    append(forward, copy.waitingMilestone, copy);
    append(reverse, copy.prerequisiteMilestone, copy);
  }
  const noEdges: Constraint<VertexId>[] = [];
  const makeWalk =
    (
      selectEdges: (adjacent: Constraint<VertexId>[]) => Constraint<VertexId>[],
    ) =>
    (
      target: DagMilestone<VertexId>,
      direction: 'prerequisites' | 'dependents',
      transitive: boolean,
    ): {
      milestones: DagMilestone<VertexId>[];
      edges: DagMilestoneConstraint<VertexId>[];
    } => {
      const adjacency = direction === 'prerequisites' ? forward : reverse;
      const seen = new Map<VertexId, Set<MilestoneKind>>();
      const queue: DagMilestone<VertexId>[] = [];
      const visit = (milestone: DagMilestone<VertexId>) => {
        let pair = seen.get(milestone.vertexId);
        if (pair === undefined) {
          pair = new Set();
          seen.set(milestone.vertexId, pair);
        }
        if (pair.has(milestone.milestone)) return;
        pair.add(milestone.milestone);
        queue.push(milestone);
      };
      visit({ vertexId: target.vertexId, milestone: target.milestone });
      const result: DagMilestoneConstraint<VertexId>[] = [];
      for (let index = 0; index < queue.length; index++) {
        const current = queue[index]!;
        const outgoing =
          adjacency.get(current.vertexId)?.get(current.milestone) ?? noEdges;
        for (const edge of selectEdges(outgoing)) {
          result.push(copyDagMilestoneConstraint(edge));
          visit(
            direction === 'prerequisites'
              ? edge.prerequisiteMilestone
              : edge.waitingMilestone,
          );
        }
        if (!transitive) break;
      }
      return {
        milestones: queue.slice(1).map((milestone) => ({ ...milestone })),
        edges: result,
      };
    };

  return {
    walk: makeWalk((adjacent) => adjacent),
    filteredBy(shouldInclude: (edge: Constraint<VertexId>) => boolean) {
      const filteredAdjacency = new WeakMap<
        Constraint<VertexId>[],
        Constraint<VertexId>[]
      >();
      return makeWalk((adjacent) => {
        let filtered = filteredAdjacency.get(adjacent);
        if (filtered === undefined) {
          filtered = adjacent.filter(shouldInclude);
          filteredAdjacency.set(adjacent, filtered);
        }
        return filtered;
      });
    },
  };
}
