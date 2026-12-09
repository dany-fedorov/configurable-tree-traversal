import type { DagInspectionState } from '@core/graph/types';
import type { DagVertexProgress } from './lib/DagProgress';
import { dagRunnerCapabilities } from './lib/dagRunnerCapabilities';
import type { VertexDataAndChildHintTypes } from '@core/TreeTypeParameters';
import type { DagMilestoneConstraint } from '@core/errors/DagTraversalStallError';
import { declaredMilestoneTopology } from '@core/scheduling/structuralPrerequisites';
import { buildDependencyMilestoneConstraints } from '@core/scheduling/dependencyMilestones';
import type { DagTraversalRunner } from './lib/DagTraversalRunner';
import type { AsyncDagTraversalRunner } from './lib/AsyncDagTraversalRunner';
import {
  makeDagInspection,
  type DagMilestoneSnapshot,
} from './lib/DagInspection';

/** Capture synchronously without advancing discovery or acquiring iterator ownership. */
export function captureDagMilestoneSnapshot<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes,
  VertexId,
>(
  runner:
    | DagTraversalRunner<SourceVertexTypes, RewrittenVertexTypes, VertexId>
    | AsyncDagTraversalRunner<
        SourceVertexTypes,
        RewrittenVertexTypes,
        VertexId
      >,
): DagMilestoneSnapshot<VertexId> {
  const capabilities = dagRunnerCapabilities.get(runner);
  if (capabilities === undefined)
    throw new TypeError(
      'Milestone inspection requires a registered DAG runner',
    );
  const state = capabilities.inspectState() as DagInspectionState<VertexId>;
  const progressByVertexId =
    capabilities.inspectProgressByVertexId() as ReadonlyMap<
      VertexId,
      DagVertexProgress<VertexId>
    >;
  const { container } = capabilities;
  const readEdges = (authored: boolean) =>
    buildDependencyMilestoneConstraints(
      declaredMilestoneTopology(container, authored),
    ) as DagMilestoneConstraint<VertexId>[];
  const edges = readEdges(true);
  const effectiveEdges = readEdges(false);
  // Topology and kernel facts share this runner's established identity domain.
  return makeDagInspection({
    state,
    progressByVertexId,
    edges,
    effectiveEdges,
  });
}
