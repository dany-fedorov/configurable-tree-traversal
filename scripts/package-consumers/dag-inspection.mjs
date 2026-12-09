import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as esm from 'configurable-tree-traversal';
import * as dag from 'configurable-tree-traversal/traversals/dag-traversal';
const require = createRequire(import.meta.url);
const cjs = require('configurable-tree-traversal');
const cjsDag = require('configurable-tree-traversal/traversals/dag-traversal');
assert.equal(esm.captureDagMilestoneSnapshot, cjs.captureDagMilestoneSnapshot);
assert.equal(esm.captureDagMilestoneSnapshot, dag.captureDagMilestoneSnapshot);
assert.equal(
  esm.captureDagMilestoneSnapshot,
  cjsDag.captureDagMilestoneSnapshot,
);
assert.equal(
  esm.captureDagMilestoneSnapshot,
  esm.dagTraversal.captureDagMilestoneSnapshot,
);
for (const Constructor of [
  esm.DagTraversalBuilder,
  cjs.AsyncDagTraversalBuilder,
]) {
  const task = { label: 'task' };
  const runner = new Constructor({
    ...esm.materializeMultiEntryDagInputFromRecordCatalog([{ id: task }], {
      selectVertexId: (item) => item.id,
    }),
    workCompletionPolicy: 'requireExternalWorkSettlement',
  }).createIndependentRunnerFromCurrentOptions();
  const target = { vertexId: task, milestone: 'workCompletion' };
  assert.deepEqual(runner.captureMilestoneSnapshot().explainMilestone(target), {
    kind: 'unresolved',
    targetMilestone: target,
    discoveryComplete: false,
  });
  await runner.discoverValidateAndFreezeTopology();
  await runner.runUntilSuspendedOrTerminal();
  const snapshot = cjs.captureDagMilestoneSnapshot(runner);
  assert.deepEqual(
    runner.captureMilestoneSnapshot().explainMilestone(target),
    snapshot.explainMilestone(target),
  );
  assert.deepEqual(snapshot.explainMilestone(target).blockers, [
    {
      kind: 'workCompletionUncommitted',
      targetMilestone: target,
      workState: 'workCompletionDeferred',
    },
  ]);
  const ticket = runner.captureProgressSnapshot().workAwaitingSettlement[0];
  runner.settleDeferredWork(
    task,
    { kind: 'workCompleted' },
    ticket.settlementToken,
  );
  await runner.runUntilSuspendedOrTerminal();
  assert.equal(snapshot.explainMilestone(target).milestoneSatisfied, false);
  assert.equal(
    dag.captureDagMilestoneSnapshot(runner).explainMilestone(target)
      .milestoneSatisfied,
    true,
  );
  assert.equal(
    runner.captureMilestoneSnapshot().explainMilestone(target)
      .milestoneSatisfied,
    true,
  );
  assert.deepEqual(
    snapshot.queryOriginalDependentMilestonesOf(target).reachedMilestones,
    [{ vertexId: task, milestone: 'subgraphCompletion' }],
  );
  assert.equal(
    snapshot.queryOriginalPrerequisiteMilestonesOf({
      vertexId: task,
      milestone: 'subgraphCompletion',
    }).originalMilestoneConstraints[0].reason,
    'ownWork',
  );
}
for (const library of [esm, cjs]) {
  const records = [
    { id: 'build', waitsFor: [] },
    { id: 'ship', waitsFor: ['build'] },
  ];
  const prepare = (items) =>
    library.discoverValidateAndCaptureDag(
      library.materializeMultiEntryDagInputFromRecordCatalog(items, {
        selectVertexId: (item) => item.id,
        selectWorkPrerequisiteVertexIds: (item) => item.waitsFor,
      }),
    );
  const { validatedTopology } = prepare(records);
  const chains = validatedTopology.queryLongestWeightedWorkChains({
    weightOf: (id) => (id === 'build' ? 2 : 3),
    direction: 'dependents',
  });
  assert.equal(chains.totalWeightByVertexId.get('build'), 5);
  assert.equal(chains.getChainFromOrNull('missing'), null);
  assert.throws(
    () =>
      validatedTopology.queryLongestWeightedWorkChains({
        weightOf: () =>
          assert.fail('Invalid direction reached the weight callback'),
        direction: 'dependant',
      }),
    TypeError,
  );
  assert.deepEqual(
    chains.getChainFromOrNull('build').map(({ vertexId }) => vertexId),
    ['build', 'ship', 'ship'],
  );
  const session = await validatedTopology.createAsyncExternalWorkSession();
  const { kind, workSettlementTickets } = await session.runUntilWorkBoundary();
  assert.equal(kind, 'awaitingSettlement');
  assert.deepEqual(session.acceptAbandonedWork(workSettlementTickets[0]), {
    kind: 'accepted',
  });
  assert.deepEqual(await session.runUntilWorkBoundary(), {
    kind: 'blockedByAbandonedWork',
  });
  const target = { vertexId: 'ship', milestone: 'workCompletion' };
  const snapshot = session.captureMilestoneSnapshot();
  const explanation = snapshot.explainMilestone(target);
  assert.deepEqual(snapshot.explainMilestones([target, target]), [
    explanation,
    explanation,
  ]);
  assert.ok(
    explanation.blockers.some(({ kind }) => kind === 'prerequisiteAbandoned'),
  );

  const slot = (vertexId) => ({ kind: 'vertex', vertexId });
  const inherited = library.validateAndPrepareDagDefinition(
    {
      entry: {
        kind: 'roots',
        entryDiscoverySlots: ['gate', 'group'].map(slot),
      },
      omittedVertexIds: [],
      vertexDeclarations: [
        ['gate', [], []],
        ['group', ['child'], ['gate']],
        ['child', [], []],
      ].map(([vertexId, children, complete]) => ({
        vertexId,
        data: vertexId,
        childDiscoverySlots: children.map(slot),
        workWaitsForWorkOf: [],
        workWaitsForSubgraphCompletionOf: complete,
      })),
    },
    { structuralPrerequisiteInheritance: 'unionWithStructuralAncestors' },
  );
  assert.equal(inherited.kind, 'valid');
  const inheritedTopology = inherited.validatedTopology;
  const inheritedSession = inheritedTopology.createExternalWorkSession({
    acceptedCompletedWorkVertexIds: new Set(['group']),
  });
  const inheritedBoundary = inheritedSession.runUntilWorkBoundary();
  assert.equal(inheritedBoundary.kind, 'awaitingSettlement');
  assert.deepEqual(
    inheritedBoundary.workSettlementTickets.map((item) => item.vertexId),
    ['gate'],
  );
  const inheritedSnapshot = inheritedSession.captureMilestoneSnapshot();
  const child = { vertexId: 'child', milestone: 'workCompletion' };
  assert.deepEqual(
    inheritedSnapshot.queryOriginalPrerequisiteMilestonesOf(child)
      .originalMilestoneConstraints,
    [],
  );
  assert.deepEqual(
    inheritedSnapshot.queryEffectivePrerequisiteMilestonesOf(child)
      .effectiveMilestoneConstraints[0].declaredByVertexIds,
    ['group'],
  );
  assert.equal(
    inheritedTopology
      .queryLongestWeightedWorkChains({
        weightOf: (id) => ({ gate: 2, group: 0, child: 3 }[id]),
        direction: 'dependents',
      })
      .totalWeightByVertexId.get('gate'),
    5,
  );

  const invalid = prepare([{ id: 'build', waitsFor: ['ship'] }, records[1]]);
  assert.equal(invalid.kind, 'invalid');
  const [witness] = invalid.issues[0].diagnostics.milestoneCycleWitnesses;
  assert.deepEqual(witness.milestones[0], witness.milestones.at(-1));
  assert.deepEqual(witness.reasons, ['workDependency', 'workDependency']);
}
console.log('Packed DAG inspection consumers passed');
