const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

function workBreakdownFixture({ groups, leavesPerGroup, joins }) {
  const groupIds = Array.from({ length: groups }, (_, i) => `group-${i}`);
  const leaves = groupIds.map((groupId) =>
    Array.from({ length: leavesPerGroup }, (_, i) => `${groupId}/${i}`),
  );
  const slot = (vertexId) => ({ kind: 'vertex', vertexId });
  const weights = new Map();
  const completed = new Set(groupIds);
  const vertexDeclarations = groupIds.flatMap((vertexId, group) => [
    {
      vertexId,
      data: 0,
      childDiscoverySlots: leaves[group].map(slot),
      workWaitsForWorkOf: [],
      workWaitsForSubgraphCompletionOf: [],
    },
    ...leaves[group].map((leafId, index) => {
      const weight = 1 + ((group + index) % 5);
      weights.set(leafId, weight);
      if (group === 0 && index < Math.floor(leavesPerGroup / 4))
        completed.add(leafId);
      return {
        vertexId: leafId,
        data: weight,
        childDiscoverySlots: [],
        workWaitsForWorkOf: index === 0 ? [] : [leaves[group][index - 1]],
        workWaitsForSubgraphCompletionOf:
          joins && index === 0
            ? groupIds.slice(Math.max(0, group - 2), group)
            : [],
      };
    }),
  ]);
  return {
    definition: {
      vertexDeclarations,
      omittedVertexIds: [],
      entry: { kind: 'roots', entryDiscoverySlots: groupIds.map(slot) },
    },
    leafIds: leaves.flat(),
    completed,
    weights,
  };
}

function measure(timings, name, operation) {
  const start = performance.now();
  const result = operation();
  timings[name] = performance.now() - start;
  return result;
}

function rankFromTransitiveQueries(snapshot, targets, weights) {
  // Fixture leaf order is topological. The old approach projects each leaf's
  // transitive dependents back onto work and computes its score in reverse.
  const scores = new Map();
  for (let index = targets.length - 1; index >= 0; index--) {
    const target = targets[index];
    const { reachedMilestones } = snapshot.queryOriginalDependentMilestonesOf(
      target,
      { includeTransitiveMilestones: true },
    );
    let best = 0;
    for (const milestone of reachedMilestones)
      if (milestone.milestone === 'workCompletion')
        best = Math.max(best, scores.get(milestone.vertexId) ?? 0);
    scores.set(target.vertexId, weights.get(target.vertexId) + best);
  }
  return scores;
}

function runWorkBreakdownQuerySample(library, shape) {
  const { definition, leafIds, completed, weights } =
    workBreakdownFixture(shape);
  const targets = leafIds.map((vertexId) => ({
    vertexId,
    milestone: 'workCompletion',
  }));
  const timings = {};
  const prepared = measure(timings, 'preparationMs', () =>
    library.validateAndPrepareDagDefinition(definition),
  );
  assert.equal(prepared.kind, 'valid');
  const topology = prepared.validatedTopology;
  const session = measure(timings, 'sessionReplayMs', () =>
    topology.createExternalWorkSession({
      acceptedCompletedWorkVertexIds: completed,
    }),
  );
  const boundary = measure(timings, 'advanceMs', () =>
    session.runUntilWorkBoundary(),
  );
  assert.equal(boundary.kind, 'awaitingSettlement');
  const snapshot = measure(timings, 'captureMs', () =>
    session.captureMilestoneSnapshot(),
  );
  const individual = measure(timings, 'individualExplanationsMs', () =>
    targets.map((target) => snapshot.explainMilestone(target)),
  );
  const batch = measure(timings, 'batchExplanationsMs', () =>
    snapshot.explainMilestones(targets),
  );
  assert.deepEqual(batch, individual);
  const baseline = measure(timings, 'baselineRankingMs', () =>
    rankFromTransitiveQueries(snapshot, targets, weights),
  );
  const weighted = measure(timings, 'weightedChainsMs', () =>
    topology.queryLongestWeightedWorkChains({
      weightOf: (id) => weights.get(id) ?? 0,
      direction: 'dependents',
    }),
  );
  const longestLeafWorkChains = leafIds.map((id) => {
    const score = weighted.totalWeightByVertexId.get(id);
    assert.equal(score, baseline.get(id));
    return score;
  });
  return {
    fixture: {
      ...shape,
      liveVertices: definition.vertexDeclarations.length,
      targets: leafIds.length,
    },
    timings,
    blockerCount: batch.reduce(
      (sum, explanation) => sum + explanation.blockers.length,
      0,
    ),
    longestLeafWorkChains,
  };
}

module.exports = { runWorkBreakdownQuerySample };
