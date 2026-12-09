import type { ResolvedGraphsContainer } from '@core/graph/ResolvedGraphsContainer';
import type { VertexId } from '@core/graph/types';
import type { VertexDataAndChildHintTypes } from '@core/TreeTypeParameters';
import type { MilestoneDeclaration } from './dependencyMilestones';

export type PrerequisiteOrigins = ReadonlyMap<VertexId, readonly VertexId[]>;

export type EffectivePrerequisites = Readonly<{
  work: PrerequisiteOrigins;
  complete: PrerequisiteOrigins;
}>;

export function declaredMilestoneTopology<
  T extends VertexDataAndChildHintTypes,
  R extends VertexDataAndChildHintTypes,
>(
  container: ResolvedGraphsContainer<T, R>,
  authored: boolean,
): MilestoneDeclaration[] {
  const graph = container.liveResolvedGraphView;
  const store = container.store;
  const holder = container.syntheticRootRef;
  const root = graph.getRoot();
  return graph
    .getVertexRefs()
    .filter((ref) => ref !== holder)
    .map((ref) => {
      const id = graph.requireVertexId(ref);
      const effective = authored
        ? undefined
        : container.effectivePrerequisites?.get(id);
      const work =
        effective === undefined
          ? authored &&
            ref === root &&
            container.ignoredRootWorkPrerequisites !== undefined
            ? container.ignoredRootWorkPrerequisites
            : store.getDeclaredDependencies(ref)
          : Array.from(effective.work.keys());
      const complete =
        effective === undefined
          ? store.getDeclaredCompleteDependencies(ref)
          : Array.from(effective.complete.keys());
      return {
        id,
        work,
        complete,
        children: graph.getChildrenOf(ref)!.map(graph.requireVertexId),
        ...(effective === undefined
          ? {}
          : {
              workOrigins: effective.work,
              completeOrigins: effective.complete,
            }),
      };
    });
}

/** Close ancestor declarations over the structural DAG, preserving local-first order. */
export function compileStructuralPrerequisites(
  declarations: readonly MilestoneDeclaration[],
): ReadonlyMap<VertexId, EffectivePrerequisites> {
  type Node = {
    declaration: MilestoneDeclaration;
    parents: Node[];
    children: Node[];
    unprocessedParents: number;
  };
  const nodes: Node[] = declarations.map((declaration) => ({
    declaration,
    parents: [],
    children: [],
    unprocessedParents: 0,
  }));
  const byId = new Map(nodes.map((node) => [node.declaration.id, node]));
  for (const node of nodes) {
    for (const childId of node.declaration.children) {
      const child = byId.get(childId)!;
      node.children.push(child);
      child.parents.push(node);
      child.unprocessedParents += 1;
    }
  }
  const queue = nodes.filter((node) => node.unprocessedParents === 0);
  const results = new Map<VertexId, EffectivePrerequisites>();
  for (const node of queue) {
    const { id, work, complete } = node.declaration;
    const inherit = (
      local: readonly VertexId[],
      kind: keyof EffectivePrerequisites,
    ): PrerequisiteOrigins => {
      const sources = new Map<VertexId, Set<VertexId>>();
      for (const prerequisite of local)
        sources.set(prerequisite, new Set([id]));
      for (const parent of node.parents) {
        for (const [prerequisite, origins] of results.get(
          parent.declaration.id,
        )![kind]) {
          let current = sources.get(prerequisite);
          if (current === undefined) {
            current = new Set();
            sources.set(prerequisite, current);
          }
          for (const origin of origins) current.add(origin);
        }
      }
      return new Map(
        Array.from(sources, ([prerequisite, origins]) => [
          prerequisite,
          [...origins],
        ]),
      );
    };
    results.set(id, {
      work: inherit(work, 'work'),
      complete: inherit(complete, 'complete'),
    });
    for (const child of node.children) {
      child.unprocessedParents -= 1;
      if (child.unprocessedParents === 0) queue.push(child);
    }
  }
  return results;
}
