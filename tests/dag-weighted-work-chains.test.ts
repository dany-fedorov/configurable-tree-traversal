import {
  discoverValidateAndCaptureDag,
  validateAndPrepareDagDefinition,
  type DagDefinition,
  type DagMilestone,
  type DagWeightedWorkChainQuery,
} from '../src';

type Direction = 'prerequisites' | 'dependents';
function prepared<Id>(definition: DagDefinition<null, Id>) {
  const result = validateAndPrepareDagDefinition(definition);
  if (result.kind !== 'valid') throw new Error('Expected valid DAG');
  return result.validatedTopology;
}

function declaration<Id>(
  vertexId: Id,
  workWaitsForWorkOf: readonly Id[] = [],
  workWaitsForSubgraphCompletionOf: readonly Id[] = [],
  childVertexIds: readonly Id[] = [],
): DagDefinition<null, Id>['vertexDeclarations'][number] {
  return {
    vertexId,
    data: null,
    workWaitsForWorkOf,
    workWaitsForSubgraphCompletionOf,
    childDiscoverySlots: childVertexIds.map((id) => ({
      kind: 'vertex',
      vertexId: id,
    })),
  };
}

test.each<Direction>(['prerequisites', 'dependents'])(
  'weighted %s match exhaustive paths through work, own-work, and structural waits',
  (direction) => {
    const topology = prepared({
      // Deliberately differ from discovery order to check callback and tie order.
      vertexDeclarations: [
        declaration('waiter', [], ['group', 'omitted']),
        declaration('group', [], [], ['left', 'right']),
        declaration('right', ['base']),
        declaration('base'),
        declaration('left', ['base']),
      ],
      entry: {
        kind: 'roots',
        entryDiscoverySlots: [
          { kind: 'vertex', vertexId: 'waiter' },
          { kind: 'vertex', vertexId: 'group' },
        ],
      },
      omittedVertexIds: ['omitted'],
    });
    const weights = new Map([
      ['waiter', 3],
      ['group', 1],
      ['right', 6],
      ['base', 2],
      ['left', 6],
    ]);
    // Explicit W/C edges in stable constraint order, independent of query code.
    const edges = [
      ['W:waiter', 'C:group'],
      ['C:waiter', 'W:waiter'],
      ['C:group', 'W:group'],
      ['C:group', 'C:left'],
      ['C:group', 'C:right'],
      ['W:right', 'W:base'],
      ['C:right', 'W:right'],
      ['C:base', 'W:base'],
      ['W:left', 'W:base'],
      ['C:left', 'W:left'],
    ] as const;
    function paths(from: string): string[][] {
      const next = edges.flatMap(([waiting, prerequisite]) =>
        direction === 'prerequisites'
          ? waiting === from
            ? [prerequisite]
            : []
          : prerequisite === from
          ? [waiting]
          : [],
      );
      return next.length === 0
        ? [[from]]
        : next.flatMap((milestone) =>
            paths(milestone).map((path) => [from, ...path]),
          );
    }
    const score = (path: readonly string[]) =>
      path.reduce(
        (sum, node) =>
          sum + (node.startsWith('W:') ? weights.get(node.slice(2))! : 0),
        0,
      );
    const calls: string[] = [];
    const result = topology.queryLongestWeightedWorkChains({
      direction,
      weightOf: (id) => {
        calls.push(id);
        return weights.get(id)!;
      },
    });
    expect(calls).toEqual([...weights.keys()]);
    expect([...result.totalWeightByVertexId.keys()]).toEqual(calls);
    expect(result.getChainFromOrNull('omitted')).toBeNull();
    expect(result.totalWeightByVertexId.has('omitted')).toBe(false);
    for (const id of weights.keys()) {
      const [best] = paths(`W:${id}`).sort((a, b) => score(b) - score(a));
      expect(result.totalWeightByVertexId.get(id)).toBe(score(best!));
      expect(
        result
          .getChainFromOrNull(id)!
          .map(
            ({ vertexId, milestone }) =>
              `${milestone === 'workCompletion' ? 'W' : 'C'}:${vertexId}`,
          ),
      ).toEqual(best);
    }

    topology.createExternalWorkSession({
      acceptedCompletedWorkVertexIds: new Set(['base']),
    });
    expect(
      topology.queryLongestWeightedWorkChains({
        direction,
        weightOf: (id) => weights.get(id)!,
      }),
    ).toHaveProperty('totalWeightByVertexId', result.totalWeightByVertexId);
  },
);

test('zero-weight paths continue in stable order using arbitrary live IDs and detached results', () => {
  const id = { name: 'root' };
  type Id = typeof id | null | undefined | number;
  const topology = prepared<Id>({
    vertexDeclarations: [
      declaration<Id>(id, [], [], [undefined, null, NaN]),
      declaration<Id>(undefined),
      declaration<Id>(null),
      declaration<Id>(NaN),
    ],
    entry: { kind: 'root', vertexId: id },
    omittedVertexIds: [],
  });
  const result = topology.queryLongestWeightedWorkChains({
    direction: 'dependents',
    weightOf: () => 0,
  });
  expect([...result.totalWeightByVertexId]).toEqual([
    [id, 0],
    [undefined, 0],
    [null, 0],
    [NaN, 0],
  ]);
  for (const childId of [undefined, null, NaN]) {
    const expected = [
      { vertexId: childId, milestone: 'workCompletion' },
      { vertexId: childId, milestone: 'subgraphCompletion' },
      { vertexId: id, milestone: 'subgraphCompletion' },
    ];
    const first = result.getChainFromOrNull(childId)!;
    expect(first).toEqual(expected);
    expect(first[2]!.vertexId).toBe(id);
    first[0]!.vertexId = 47;
    (first as DagMilestone<Id>[]).pop();
    expect(result.getChainFromOrNull(childId)).toEqual(expected);
  }
  (result.totalWeightByVertexId as Map<Id, number>).clear();
  expect(result.getChainFromOrNull(id)).toEqual([
    { vertexId: id, milestone: 'workCompletion' },
    { vertexId: id, milestone: 'subgraphCompletion' },
  ]);
  expect(
    topology.queryLongestWeightedWorkChains({
      direction: 'dependents',
      weightOf: () => 0,
    }).totalWeightByVertexId.size,
  ).toBe(4);
  expect(result.getChainFromOrNull(42)).toBeNull();
});

test('retains the source work policy when taking the actual root edges', () => {
  const result = discoverValidateAndCaptureDag({
    rootWorkToWorkPrerequisitePolicy: 'ignore',
    dagDiscoverySource: {
      resolveRootVertex: () => ({
        kind: 'vertexResolved',
        resolvedVertexInput: {
          vertexId: 'root',
          workWaitsForWorkOf: ['child'],
          vertexContentInput: {
            $vertexData: null,
            $childDiscoveryHints: ['child'],
          },
        },
      }),
      resolveChildVertexFromHint: () => ({
        kind: 'vertexResolved',
        resolvedVertexInput: {
          vertexId: 'child',
          vertexContentInput: { $vertexData: null, $childDiscoveryHints: [] },
        },
      }),
    },
  });
  if (result.kind !== 'valid') throw new Error('Expected valid DAG');
  const chains = result.validatedTopology.queryLongestWeightedWorkChains({
    direction: 'prerequisites',
    weightOf: () => 1,
  });
  expect(chains.getChainFromOrNull('root')).toEqual([
    { vertexId: 'root', milestone: 'workCompletion' },
  ]);
});

test('rejects invalid weights and overflow and preserves thrown callback values', () => {
  const topology = prepared({
    vertexDeclarations: [declaration('a', ['b']), declaration('b')],
    entry: { kind: 'root', vertexId: 'a' },
    omittedVertexIds: [],
  });
  for (const invalid of [Infinity, -Infinity, NaN, -1]) {
    expect(() =>
      topology.queryLongestWeightedWorkChains({
        direction: 'prerequisites',
        weightOf: () => invalid,
      }),
    ).toThrow();
  }
  expect(() =>
    topology.queryLongestWeightedWorkChains({
      direction: 'dependents',
      weightOf: () => Number.MAX_VALUE,
    }),
  ).toThrow();
  const thrown = { weightFailure: true };
  try {
    topology.queryLongestWeightedWorkChains({
      direction: 'prerequisites',
      weightOf: () => {
        throw thrown;
      },
    });
    throw new Error('Expected the weight callback to throw');
  } catch (error) {
    expect(error).toBe(thrown);
  }
});

test('an empty topology has no weighted paths and invokes no callback', () => {
  const topology = prepared<undefined>({
    vertexDeclarations: [],
    entry: { kind: 'empty' },
    omittedVertexIds: [],
  });
  const weightOf = jest.fn();
  const result = topology.queryLongestWeightedWorkChains({
    direction: 'prerequisites',
    weightOf,
  });
  expect(weightOf).not.toHaveBeenCalled();
  expect(result.totalWeightByVertexId.size).toBe(0);
  expect(result.getChainFromOrNull(undefined)).toBeNull();
});

test.each([false, true])(
  'rejects malformed weighted query configuration before weighting vertices (empty: %s)',
  (empty) => {
    const topology = prepared<string>({
      vertexDeclarations: empty ? [] : [declaration('live')],
      entry: empty ? { kind: 'empty' } : { kind: 'root', vertexId: 'live' },
      omittedVertexIds: [],
    });
    const weightOf = jest.fn(() => 1);
    const malformedOptions = [
      { direction: 'dependent', weightOf },
      { direction: undefined, weightOf },
      { weightOf },
      { direction: 'prerequisites', weightOf: 'one' },
      { direction: 'prerequisites' },
      { direction: 'prerequisites', weightOf, unsupported: true },
      [{ direction: 'prerequisites', weightOf }],
      'prerequisites',
      null,
      undefined,
    ];
    for (const options of malformedOptions) {
      expect(() =>
        topology.queryLongestWeightedWorkChains(
          options as DagWeightedWorkChainQuery<string>,
        ),
      ).toThrow(TypeError);
      expect(weightOf).not.toHaveBeenCalled();
    }
  },
);

test('stable adjacency resolves ties after adding the starting work weight', () => {
  const topology = prepared({
    vertexDeclarations: [
      declaration('start', ['first', 'second']),
      declaration('first'),
      declaration('second'),
    ],
    entry: { kind: 'root', vertexId: 'start' },
    omittedVertexIds: [],
  });
  const weights = new Map([
    ['start', 1e20],
    ['first', 0],
    ['second', 1],
  ]);
  const chains = topology.queryLongestWeightedWorkChains({
    direction: 'prerequisites',
    weightOf: (id) => weights.get(id)!,
  });
  expect(chains.totalWeightByVertexId.get('start')).toBe(1e20);
  expect(chains.getChainFromOrNull('start')?.map(({ vertexId }) => vertexId)).toEqual(
    ['start', 'first'],
  );
});
