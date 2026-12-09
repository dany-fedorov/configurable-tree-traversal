import type {
  DagMilestoneConstraint,
  DagMilestoneCycleWitness,
  DagMilestone,
} from '@core/errors/DagTraversalStallError';
import type { VertexId } from '@core/graph/types';
import { stronglyConnectedComponents } from './stronglyConnectedComponents';

export type MilestoneDeclaration<Id = VertexId> = {
  id: Id;
  work: readonly Id[];
  complete: readonly Id[];
  children: readonly Id[];
  workOrigins?: ReadonlyMap<Id, readonly Id[]>;
  completeOrigins?: ReadonlyMap<Id, readonly Id[]>;
};
type Milestones<Id> = {
  work: DagMilestone<Id>;
  completion: DagMilestone<Id>;
};

function buildConstraints<Id>(declarations: readonly MilestoneDeclaration<Id>[]) {
  const tokens = new Map<Id, Milestones<Id>>();
  const milestones = (vertexId: Id): Milestones<Id> => {
    let pair = tokens.get(vertexId);
    if (pair === undefined) {
      pair = {
        work: { vertexId, milestone: 'workCompletion' },
        completion: { vertexId, milestone: 'subgraphCompletion' },
      };
      tokens.set(vertexId, pair);
    }
    return pair;
  };
  for (const { id } of declarations) milestones(id);
  const edges: DagMilestoneConstraint<Id>[] = [];
  for (const declaration of declarations) {
    const own = milestones(declaration.id);
    for (const id of declaration.work) {
      edges.push({
        waitingMilestone: own.work,
        prerequisiteMilestone: milestones(id).work,
        reason: 'workDependency',
        ...(declaration.workOrigins === undefined
          ? {}
          : { declaredByVertexIds: declaration.workOrigins.get(id)!.slice() }),
      });
    }
    for (const id of declaration.complete) {
      edges.push({
        waitingMilestone: own.work,
        prerequisiteMilestone: milestones(id).completion,
        reason: 'subgraphCompletionDependency',
        ...(declaration.completeOrigins === undefined
          ? {}
          : { declaredByVertexIds: declaration.completeOrigins.get(id)!.slice() }),
      });
    }
    edges.push({
      waitingMilestone: own.completion,
      prerequisiteMilestone: own.work,
      reason: 'ownWork',
    });
    for (const id of declaration.children) {
      edges.push({
        waitingMilestone: own.completion,
        prerequisiteMilestone: milestones(id).completion,
        reason: 'structuralChild',
      });
    }
  }
  return { edges, tokens };
}

/** Build labelled constraints without traversing their dependency graph. */
export function buildDependencyMilestoneConstraints<Id>(
  declarations: readonly MilestoneDeclaration<Id>[],
): DagMilestoneConstraint<Id>[] {
  return buildConstraints(declarations).edges;
}

function findCycleWitness(
  component: readonly DagMilestone[],
  outgoing: ReadonlyMap<DagMilestone, DagMilestoneConstraint[]>,
): DagMilestoneCycleWitness {
  const start = component[0]!;
  const members = new Set(component);
  const incoming = new Map<DagMilestone, DagMilestoneConstraint>();
  const queue = [start];
  // A cyclic SCC has a return path to start, so the queue cannot run out.
  for (let index = 0; ; index++) {
    for (const edge of outgoing.get(queue[index]!)!) {
      const next = edge.prerequisiteMilestone;
      if (next === start) {
        const milestones = [{ ...start }];
        const reasons: DagMilestoneCycleWitness['reasons'] = [];
        for (
          let hop: DagMilestoneConstraint | undefined = edge;
          hop !== undefined;
          hop = incoming.get(hop.waitingMilestone)
        ) {
          milestones.push({ ...hop.waitingMilestone });
          reasons.push(hop.reason);
        }
        return { milestones: milestones.reverse(), reasons: reasons.reverse() };
      }
      if (!members.has(next) || incoming.has(next)) continue;
      incoming.set(next, edge);
      queue.push(next);
    }
  }
}

/** One labelled model of original constraints, independent of accepted work seeds. */
export function dependencyMilestones(declarations: readonly MilestoneDeclaration[]): {
  edges: DagMilestoneConstraint[];
  cycles: VertexId[][];
  witnesses: DagMilestoneCycleWitness[];
} {
  const { edges, tokens } = buildConstraints(declarations);
  const positions = new Map(declarations.map(({ id }, index) => [id, index]));
  const ids = Array.from(tokens.keys());
  // Missing endpoints are graph sinks: retain them for diagnostics and SCC analysis.
  const outgoing = new Map<DagMilestone, DagMilestoneConstraint[]>();
  for (const pair of tokens.values()) {
    outgoing.set(pair.work, []);
    outgoing.set(pair.completion, []);
  }
  for (const edge of edges) outgoing.get(edge.waitingMilestone)!.push(edge);
  const graph = new Map(
    Array.from(outgoing, ([waiting, constraints]) => [
      waiting,
      constraints.map(({ prerequisiteMilestone }) => prerequisiteMilestone),
    ]),
  );
  const components: Array<{
    positions: number[];
    witness: DagMilestoneCycleWitness;
  }> = [];
  for (const component of stronglyConnectedComponents(
    graph,
  ) as DagMilestone[][]) {
    if (
      component.length === 1 &&
      !graph.get(component[0]!)!.includes(component[0]!)
    )
      continue;
    // Sort positions, not raw IDs: Array.sort treats undefined specially.
    const ordered = Array.from(
      new Set(component.map(({ vertexId }) => positions.get(vertexId)!)),
    ).sort((a, b) => a - b);
    components.push({
      positions: ordered,
      witness: findCycleWitness(component, outgoing),
    });
  }
  components.sort((a, b) => a.positions[0]! - b.positions[0]!);
  const projections = new Map<string, VertexId[]>();
  for (const { positions } of components) {
    const key = positions.join(',');
    if (!projections.has(key))
      projections.set(
        key,
        positions.map((position) => ids[position]),
      );
  }
  return {
    edges,
    cycles: Array.from(projections.values()),
    witnesses: components.map(({ witness }) => witness),
  };
}

/** Compatibility projection for internal/deep-import cycle consumers. */
export function dependencyMilestoneCycles(
  declarations: readonly MilestoneDeclaration[],
): VertexId[][] {
  return dependencyMilestones(declarations).cycles;
}
