import {
  DagTraversalStallError,
  DagTraversalBuilder,
  AsyncDagTraversalBuilder,
  materializeMultiEntryDagInputFromRecordCatalog,
  captureDagMilestoneSnapshot,
  type DagMilestoneSnapshot,
  type DagMilestoneExplanation,
  type DagMilestoneBlocker,
  type DagMilestoneStatus,
  type DagMilestoneCycleWitness,
  type DagEffectiveMilestoneQueryResult,
  type DagDefinitionPreparationOptions,
  type DagWeightedWorkChainQuery,
  type DagWeightedWorkChainResult,
  discoverValidateAndCaptureDag,
} from 'configurable-tree-traversal';
import * as cjs from 'configurable-tree-traversal';
import * as dag from 'configurable-tree-traversal/traversals/dag-traversal';
type ID = 'build' | 'review';
const records: { id: ID; work: ID[] }[] = [
  { id: 'build', work: [] },
  { id: 'review', work: ['build'] },
];
const source = materializeMultiEntryDagInputFromRecordCatalog(records, {
  selectVertexId: (v) => v.id,
  selectWorkPrerequisiteVertexIds: (v) => v.work,
});
const inspections: DagMilestoneSnapshot<ID>[] = [
  captureDagMilestoneSnapshot(
    new DagTraversalBuilder(source).createIndependentRunnerFromCurrentOptions(),
  ),
  new DagTraversalBuilder(source)
    .createIndependentRunnerFromCurrentOptions()
    .captureMilestoneSnapshot(),
  new AsyncDagTraversalBuilder(source)
    .createIndependentRunnerFromCurrentOptions()
    .captureMilestoneSnapshot(),
  dag.captureDagMilestoneSnapshot(
    new AsyncDagTraversalBuilder(
      source,
    ).createIndependentRunnerFromCurrentOptions(),
  ),
];
const sameFunction: typeof captureDagMilestoneSnapshot =
  cjs.captureDagMilestoneSnapshot;
const result: dag.DagMilestoneExplanation<ID> =
  inspections[0]!.explainMilestone({
    vertexId: 'build',
    milestone: 'workCompletion',
  });
const sameResult: DagMilestoneExplanation<ID> = result;
if (result.kind === 'live') {
  const blocker: DagMilestoneBlocker<ID> | undefined = result.blockers[0];
  // @ts-expect-error A captured collection is readonly.
  result.blockers.pop();
  if (blocker?.kind === 'unmetMilestoneConstraint') {
    const status: dag.DagMilestoneStatus = blocker.prerequisiteStatus;
    const sameStatus: DagMilestoneStatus = status;
    const id: ID = blocker.prerequisiteMilestone.vertexId;
    void [sameStatus, id];
  }
}
inspections[0]!.explainMilestone({
  // @ts-expect-error Identity domains remain exact through packed declarations.
  vertexId: 'other',
  milestone: 'workCompletion',
});
// @ts-expect-error Milestone kinds are qualified.
inspections[0]!.explainMilestone({ vertexId: 'build', milestone: 'ready' });
void [sameFunction, sameResult];

const typedStall: dag.DagTraversalStallError<ID> =
  new DagTraversalStallError<ID>({
    blockedVertexPrerequisiteReports: [
      { vertexId: 'review', unmetPrerequisiteVertexIds: ['build'] },
    ],
    unresolvedPrerequisiteVertexIds: [],
    milestoneCycleVertexIdComponents: [],
    nonCyclePrerequisiteBlockedVertexIds: ['review'],
    incompleteVertexIdsWithoutUnmetPrerequisites: [],
  });
const stalledId: ID =
  typedStall.diagnostics.blockedVertexPrerequisiteReports[0]!.vertexId;
const defaultStall: DagTraversalStallError = typedStall;
// @ts-expect-error Default error diagnostics remain unknown.
const unknownId: ID =
  defaultStall.diagnostics.blockedVertexPrerequisiteReports[0]!.vertexId;
// @ts-expect-error Typed errors retain the selected ID domain.
const wrongStall: DagTraversalStallError<'other'> = typedStall;
// @ts-expect-error Async runner inspection returns a synchronous snapshot.
const asyncSnapshot: Promise<DagMilestoneSnapshot<ID>> =
  new AsyncDagTraversalBuilder(source)
    .createIndependentRunnerFromCurrentOptions()
    .captureMilestoneSnapshot();
const methodSnapshot = new DagTraversalBuilder(source)
  .createIndependentRunnerFromCurrentOptions()
  .captureMilestoneSnapshot();
methodSnapshot.explainMilestone({
  // @ts-expect-error Runner method retains the source identity domain.
  vertexId: 'other',
  milestone: 'workCompletion',
});
void [stalledId, unknownId, wrongStall, asyncSnapshot];

const heterogeneousStall = new DagTraversalStallError({
  blockedVertexPrerequisiteReports: [
    {
      vertexId: { task: 'root' },
      unmetPrerequisiteVertexIds: [undefined, null, NaN],
    },
  ],
  unresolvedPrerequisiteVertexIds: [undefined, null, NaN],
  milestoneCycleVertexIdComponents: [],
  nonCyclePrerequisiteBlockedVertexIds: [],
  incompleteVertexIdsWithoutUnmetPrerequisites: [],
});
const legacyUnknown: unknown =
  heterogeneousStall.diagnostics.blockedVertexPrerequisiteReports[0]!.vertexId;
// @ts-expect-error Omitting the error type argument preserves the unknown default.
const legacyDomain: { task: string } | null | undefined | number =
  heterogeneousStall.diagnostics.blockedVertexPrerequisiteReports[0]!.vertexId;
void [legacyUnknown, legacyDomain];

const batch: readonly DagMilestoneExplanation<ID>[] =
  inspections[0]!.explainMilestones([
    { vertexId: 'build', milestone: 'workCompletion' },
  ]);
const weightQuery: dag.DagWeightedWorkChainQuery<ID> = {
  weightOf: (id) => (id === 'build' ? 2 : 3),
  direction: 'dependents',
};
const equivalentQuery: DagWeightedWorkChainQuery<ID> = weightQuery;
const inheritance: DagDefinitionPreparationOptions = {
  structuralPrerequisiteInheritance: 'unionWithStructuralAncestors',
};
const topology = discoverValidateAndCaptureDag({ ...source, ...inheritance });
if (topology.kind === 'valid') {
  const result: DagWeightedWorkChainResult<ID> =
    topology.validatedTopology.queryLongestWeightedWorkChains(equivalentQuery);
  const session = topology.validatedTopology.createExternalWorkSession({
    acceptedAbandonedWorkVertexIds: new Set<ID>(['build']),
  });
  const boundary = session.runUntilWorkBoundary();
  if (boundary.kind === 'awaitingSettlement') {
    const receipt: dag.DagSettlementReceipt = session.acceptAbandonedWork(
      boundary.workSettlementTickets[0]!,
    );
    void receipt;
  }
  void result.getChainFromOrNull('review');
} else {
  for (const issue of topology.issues) {
    if (issue.kind !== 'milestoneDependencyStall') continue;
    const mixed: dag.DagMilestoneCycleWitness<ID>[] =
      issue.diagnostics.milestoneCycleWitnesses;
    const sameWitnesses: DagMilestoneCycleWitness<ID>[] = mixed;
    void sameWitnesses;
  }
}
void batch;

const effective: DagEffectiveMilestoneQueryResult<ID> =
  inspections[0]!.queryEffectivePrerequisiteMilestonesOf({
    vertexId: 'review',
    milestone: 'workCompletion',
  });
const copyTypes: dag.DagEffectiveMilestoneQueryResult<ID> = effective;
void copyTypes;
