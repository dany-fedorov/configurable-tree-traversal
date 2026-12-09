import assert from 'node:assert/strict';
import {
  validateAndPrepareDagDefinition,
  type DagVertexDeclaration,
} from '../src';

type Work = { path: string | null };
const declaration = (
  vertexId: string,
  path: string | null,
  children: readonly string[] = [],
  waitsForSubgraph: readonly string[] = [],
): DagVertexDeclaration<Work, string> => ({
  vertexId,
  data: { path },
  childDiscoverySlots: children.map((id) => ({ kind: 'vertex', vertexId: id })),
  workWaitsForWorkOf: [],
  workWaitsForSubgraphCompletionOf: waitsForSubgraph,
});
const vertices = [
  declaration('foundation', null, ['design', 'review']),
  declaration('design', 'src'),
  declaration('review', 'src'),
  declaration('delivery', null, ['ship'], ['foundation']),
  declaration('ship', 'dist'),
  declaration('support', 'support'),
];
const prepared = validateAndPrepareDagDefinition(
  {
    vertexDeclarations: vertices,
    omittedVertexIds: [],
    entry: {
      kind: 'roots',
      entryDiscoverySlots: ['foundation', 'delivery', 'support'].map(
        (vertexId) => ({ kind: 'vertex', vertexId }),
      ),
    },
  },
  { structuralPrerequisiteInheritance: 'unionWithStructuralAncestors' },
);
if (prepared.kind === 'invalid') throw new Error('Invalid work breakdown');
const topology = prepared.validatedTopology;
const live = new Map(
  topology.liveVertexSummaries.map((v) => [v.vertexId, v.data]),
);

// Composites have no work of their own. They still wait for their children at C.
// These sets stand in for facts accepted and stored by the host.
const completed = new Set(['foundation', 'delivery', 'removed']);
const abandoned = new Set<string>();
const capacity = 3;
const claimPath = (paths: Set<string>, path: string): boolean => {
  const overlaps = [...paths].some(
    (held) =>
      held === path ||
      held.startsWith(`${path}/`) ||
      path.startsWith(`${held}/`),
  );
  if (overlaps) return false;
  paths.add(path);
  return true;
};
function startTick() {
  // This example keeps a fixed task definition. For a new definition the host
  // must also check that each accepted result still counts for the edited task.
  const present = (facts: ReadonlySet<string>) =>
    new Set([...facts].filter((id) => live.has(id)));
  const session = topology.createExternalWorkSession({
    acceptedCompletedWorkVertexIds: present(completed),
    acceptedAbandonedWorkVertexIds: present(abandoned),
  });
  return { session, boundary: session.runUntilWorkBoundary() };
}

const dispatched: string[][] = [];
for (let tick = 0; ; tick++) {
  assert.ok(tick < 4);
  const { session, boundary } = startTick();
  if (boundary.kind === 'blockedByAbandonedWork') {
    const ship = session.captureMilestoneSnapshot().explainMilestone({
      vertexId: 'ship',
      milestone: 'workCompletion',
    });
    if (ship.kind !== 'live')
      throw new Error('Expected a shipping explanation');
    assert.ok(
      ship.blockers.some(
        (blocker) =>
          blocker.kind === 'prerequisiteAbandoned' &&
          blocker.targetMilestone.vertexId === 'review',
      ),
    );
    break;
  }
  if (boundary.kind !== 'awaitingSettlement')
    throw new Error(`Unexpected boundary: ${boundary.kind}`);

  const claims = new Set<string>();
  const acceptedThisTick: string[] = [];
  for (const ticket of boundary.workSettlementTickets) {
    if (acceptedThisTick.length === capacity) break;
    const { vertexId } = ticket;
    const path = live.get(vertexId)!.path;
    assert.notEqual(path, null);
    if (!claimPath(claims, path!)) continue;
    acceptedThisTick.push(vertexId);

    // Simulated execution and result acceptance. A real host records durable
    // facts only after checking the current attempt and its result.
    if (vertexId === 'review') {
      abandoned.add(vertexId);
      session.acceptWorkAbandoned(ticket);
    } else {
      completed.add(vertexId);
      session.acceptCompletedWork(ticket);
    }
  }
  dispatched.push(acceptedThisTick);
}
assert.deepEqual(
  dispatched.map((group) => group.slice().sort()),
  [['design', 'support'], ['review']],
);
assert.equal(completed.has('ship'), false);
assert.deepEqual([...abandoned], ['review']);
console.log('Work breakdown reconstruction verified.');
