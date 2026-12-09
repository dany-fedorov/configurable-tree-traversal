import {
  AsyncDagTraversalBuilder,
  DagTraversalBuilder,
  DagTraversalStallError,
  DagVisitorPhase,
  TraversalVisitorCommandName,
  captureDagMilestoneSnapshot,
  discoverValidateAndCaptureDag,
  bindAsyncDagExternalWorkSession,
  bindDagExternalWorkSession,
} from '../src';
import type { DagDiscoverySource, DagExternalWorkRunBoundary } from '../src';
import type { VertexDataAndChildHintTypes } from '../src/core/TreeTypeParameters';
import { deferred, eventLoopTurn } from './helpers/graph-fixtures';
import {
  createInternalAsyncDagTraversal,
  createInternalDagTraversal,
  runnerInternals,
} from './internal-runner-fixtures';

type G = VertexDataAndChildHintTypes<string, string>;
type VertexInput = {
  children?: string[];
  work?: string[];
  completion?: string[];
};

function catalog(entries: string[], inputs: Record<string, VertexInput>) {
  return {
    resolveRootVertex: () => ({
      kind: 'vertexResolved' as const,
      resolvedVertexInput: {
        vertexId: 'holder',
        vertexContentInput: {
          $vertexData: 'holder',
          $childDiscoveryHints: entries,
        },
      },
    }),
    resolveChildVertexFromHint: (id: string) => {
      const input = inputs[id]!;
      return {
        kind: 'vertexResolved' as const,
        resolvedVertexInput: {
          vertexId: id,
          ...(input.work === undefined
            ? {}
            : { workWaitsForWorkOf: input.work }),
          ...(input.completion === undefined
            ? {}
            : { workWaitsForSubgraphCompletionOf: input.completion }),
          vertexContentInput: {
            $vertexData: id,
            $childDiscoveryHints: input.children ?? [],
          },
        },
      };
    },
  };
}

function tickets(boundary: DagExternalWorkRunBoundary<string>) {
  if (boundary.kind !== 'awaitingSettlement') throw Error('Expected work');
  return boundary.workSettlementTickets;
}

for (const async of [false, true]) {
  const label = async ? 'async' : 'sync';
  for (const discoveryTiming of [
    'incrementalDuringTraversal',
    'completeBeforeAnyVisitor',
  ] as const) {
    test(`${label} ${discoveryTiming} abandonment propagates through W/C and retains discovery`, async () => {
      const run = async (seedAbandonment: boolean) => {
        const options = {
          dagDiscoverySource: catalog(
            ['a', 'b', 'c', 'p', 'q', 'independent'],
            {
              a: {},
              b: { work: ['a'], children: ['d'] },
              c: { completion: ['a'], children: ['e'] },
              d: {},
              e: {},
              p: { children: ['a'] },
              q: { completion: ['p'] },
              independent: {},
            },
          ),
          sourceRootIsHiddenEntryHolder: true as const,
          discoveryTiming,
          workCompletionPolicy: 'requireExternalWorkSettlement' as const,
          acceptedCompletedWorkVertexIds: new Set(['p']),
          ...(seedAbandonment
            ? { acceptedAbandonedWorkVertexIds: new Set(['a']) }
            : {}),
        };
        const visits: string[] = [];
        const completions: string[] = [];
        const visit = (vertex: { getVertexData(): string }) => {
          visits.push(vertex.getVertexData());
        };
        const complete = (vertex: { getVertexData(): string }) => {
          completions.push(vertex.getVertexData());
        };
        const session = async
          ? (() => {
              const builder = new AsyncDagTraversalBuilder<G, G, string>(
                options,
              );
              if (discoveryTiming === 'completeBeforeAnyVisitor') {
                builder.registerVisitorForPhase(
                  DagVisitorPhase.ON_WORK_READY,
                  visit,
                );
              }
              builder.registerVisitorForPhase(
                DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
                complete,
              );
              return bindAsyncDagExternalWorkSession(
                builder.createIndependentRunnerFromCurrentOptions(),
              );
            })()
          : (() => {
              const builder = new DagTraversalBuilder<G, G, string>(options);
              if (discoveryTiming === 'completeBeforeAnyVisitor') {
                builder.registerVisitorForPhase(
                  DagVisitorPhase.ON_WORK_READY,
                  visit,
                );
              }
              builder.registerVisitorForPhase(
                DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
                complete,
              );
              return bindDagExternalWorkSession(
                builder.createIndependentRunnerFromCurrentOptions(),
              );
            })();
        const initial = tickets(await session.runUntilWorkBoundary());
        if (!seedAbandonment) {
          const abandoned = initial.find((ticket) => ticket.vertexId === 'a')!;
          expect(() =>
            session.acceptAbandonedWork({ ...abandoned } as typeof abandoned),
          ).toThrow(TypeError);
          expect(session.acceptAbandonedWork(abandoned)).toEqual({
            kind: 'accepted',
          });
          expect(session.acceptAbandonedWork(abandoned)).toEqual({
            kind: 'alreadyAccepted',
          });
          expect(() => session.acceptCompletedWork(abandoned)).toThrow(
            TypeError,
          );
          expect(() => session.failTraversal(abandoned, Error())).toThrow(
            TypeError,
          );
        }
        const remaining = tickets(await session.runUntilWorkBoundary());
        expect(remaining.map((ticket) => ticket.vertexId).sort()).toEqual([
          'd',
          'e',
          'independent',
        ]);
        for (const ticket of remaining) session.acceptCompletedWork(ticket);
        const boundary = await session.runUntilWorkBoundary();
        expect(boundary).toEqual({ kind: 'blockedByAbandonedWork' });
        expect(await session.runUntilWorkBoundary()).toEqual(boundary);
        expect(session.getTraversalStopReason()).toBe('blockedByAbandonedWork');
        expect(visits.sort()).toEqual(
          discoveryTiming === 'incrementalDuringTraversal'
            ? []
            : seedAbandonment
            ? ['d', 'e', 'independent']
            : ['a', 'd', 'e', 'independent'],
        );
        expect(completions.sort()).toEqual(['d', 'e', 'independent']);
        const progress = session.captureProgressSnapshot();
        expect(progress.discovery.complete).toBe(true);
        expect(progress.workAwaitingSettlement).toEqual([]);
        expect(progress.workCompletionDeferredVertexIds).toEqual([]);
        expect(
          progress.workVisitorReadyOrWorkCompletionDeferredVertexIds,
        ).toEqual([]);
        expect([...progress.workCompletionCommittedVertexIds].sort()).toEqual([
          'd',
          'e',
          'independent',
          'p',
        ]);
        expect(progress.progressByVertexId.get('a')).toMatchObject({
          workState: 'workAbandoned',
          subgraphCompletionCommitted: false,
        });
        expect(progress.progressByVertexId.get('a')).not.toHaveProperty(
          'settlementToken',
        );
        expect(
          progress.progressByVertexId.get('p')?.subgraphCompletionCommitted,
        ).toBe(false);
        const capture = session.captureMilestoneSnapshot();
        const targets = [
          { vertexId: 'a', milestone: 'workCompletion' },
          { vertexId: 'a', milestone: 'subgraphCompletion' },
          { vertexId: 'b', milestone: 'workCompletion' },
          { vertexId: 'c', milestone: 'workCompletion' },
          { vertexId: 'q', milestone: 'workCompletion' },
        ] as const;
        const explanations = targets.map((target) =>
          capture.explainMilestone(target),
        );
        for (const explanation of explanations) {
          expect(explanation).toMatchObject({
            milestoneSatisfied: false,
            blockers: expect.arrayContaining([
              {
                kind: 'prerequisiteAbandoned',
                targetMilestone: { vertexId: 'a', milestone: 'workCompletion' },
              },
            ]),
          });
        }
        return explanations;
      };

      expect(await run(false)).toEqual(await run(true));
    });
  }
}

const workOptions = {
  sourceRootIsHiddenEntryHolder: true,
  workCompletionPolicy: 'requireExternalWorkSettlement',
} as const;

function settlementSession(
  async: boolean,
  runnerOptions: {
    dagDiscoverySource: DagDiscoverySource<G, G, string>;
    acceptedAbandonedWorkVertexIds?: ReadonlySet<string>;
    acceptedCompletedWorkVertexIds?: ReadonlySet<string>;
  },
) {
  const options = { ...workOptions, ...runnerOptions };
  return async
    ? bindAsyncDagExternalWorkSession(
        new AsyncDagTraversalBuilder<G, G, string>(
          options,
        ).createIndependentRunnerFromCurrentOptions(),
      )
    : bindDagExternalWorkSession(
        new DagTraversalBuilder<G, G, string>(
          options,
        ).createIndependentRunnerFromCurrentOptions(),
      );
}

for (const async of [false, true]) {
  const label = async ? 'async' : 'sync';

  test.each([false, true])(
    `${label} preserves a ticket that can reveal a cache-missed endpoint, present=%p`,
    async (hasEndpoint) => {
      const lookups: string[] = [];
      const dagDiscoverySource = {
        ...catalog(['a', 't', 'p', 'b'], {
          a: {},
          t: {},
          p: { work: ['t'], children: hasEndpoint ? ['x'] : ['other'] },
          b: { work: ['x'] },
          x: {},
          other: {},
        }),
        resolvePrerequisiteByVertexId: (id: string) => {
          lookups.push(id);
          return { kind: 'missing' as const };
        },
      };
      const session = settlementSession(async, {
        dagDiscoverySource,
        acceptedAbandonedWorkVertexIds: new Set(['a']),
      });
      const first = tickets(await session.runUntilWorkBoundary());
      expect(first.map((ticket) => ticket.vertexId)).toEqual(['t']);
      expect(lookups).toEqual(['x']);
      expect(
        session.captureProgressSnapshot().invalidDependencyTopologyDiagnostics,
      ).toBeNull();
      session.acceptCompletedWork(first[0]!);
      if (hasEndpoint) {
        const second = tickets(await session.runUntilWorkBoundary());
        expect(second.map((ticket) => ticket.vertexId).sort()).toEqual([
          'p',
          'x',
        ]);
        for (const ticket of second) session.acceptCompletedWork(ticket);
        const next = tickets(await session.runUntilWorkBoundary());
        expect(next.map((ticket) => ticket.vertexId)).toEqual(['b']);
        session.acceptCompletedWork(next[0]!);
        expect(await session.runUntilWorkBoundary()).toEqual({
          kind: 'blockedByAbandonedWork',
        });
      } else {
        await expect(async () =>
          session.runUntilWorkBoundary(),
        ).rejects.toMatchObject({
          diagnostics: { unresolvedPrerequisiteVertexIds: ['x'] },
        });
        expect(
          session
            .captureProgressSnapshot()
            .workAwaitingSettlement.map((work) => work.vertexId)
            .sort(),
        ).toEqual(['other', 'p']);
      }
      expect(lookups).toEqual(['x']);
    },
  );

  test.each(['W', 'C', 'future ticket'] as const)(
    `${label} preserves a ticket whose abandonment can reveal a missing endpoint through %s`,
    async (path) => {
      const direct = path !== 'future ticket';
      const source = catalog(direct ? ['a', 't', 'p'] : ['a', 't', 'm', 'p'], {
        a: {},
        t: {},
        m: { work: ['t'] },
        p: {
          work: path === 'C' ? ['x'] : [direct ? 't' : 'm', 'x'],
          ...(path === 'C' ? { completion: ['t'] } : {}),
          children: ['x'],
        },
        x: {},
      });
      const session = settlementSession(async, {
        dagDiscoverySource: {
          ...source,
          resolvePrerequisiteByVertexId: () => ({ kind: 'missing' as const }),
        },
        acceptedAbandonedWorkVertexIds: new Set(['a']),
      });
      let ticket = tickets(await session.runUntilWorkBoundary());
      expect(ticket.map(({ vertexId }) => vertexId)).toEqual(['t']);
      if (!direct) {
        session.acceptCompletedWork(ticket[0]!);
        ticket = tickets(await session.runUntilWorkBoundary());
        expect(ticket.map(({ vertexId }) => vertexId)).toEqual(['m']);
      }
      session.acceptAbandonedWork(ticket[0]!);
      const opened = tickets(await session.runUntilWorkBoundary());
      expect(opened.map(({ vertexId }) => vertexId)).toEqual(['x']);
      session.acceptCompletedWork(opened[0]!);
      expect(await session.runUntilWorkBoundary()).toEqual({
        kind: 'blockedByAbandonedWork',
      });
    },
  );

  test(`${label} discovers several causally blocked parents in source order`, async () => {
    const parents = Array.from({ length: 12 }, (_, index) => `parent-${index}`);
    const children = parents.map((parent) => `${parent}-child`);
    const source = catalog(['abandoned', ...parents], {
      abandoned: {},
      ...Object.fromEntries(
        parents.map((parent, index) => [
          parent,
          { work: ['abandoned'], children: [children[index]!] },
        ]),
      ),
      ...Object.fromEntries(children.map((child) => [child, {}])),
    });
    const discover = jest.spyOn(source, 'resolveChildVertexFromHint');
    const session = settlementSession(async, {
      dagDiscoverySource: source,
      acceptedAbandonedWorkVertexIds: new Set(['abandoned']),
    });
    const opened = tickets(await session.runUntilWorkBoundary());
    expect(opened.map(({ vertexId }) => vertexId)).toEqual(children);
    expect(discover.mock.calls.map(([hint]) => hint)).toEqual([
      'abandoned',
      ...parents,
      ...children,
    ]);
    for (const ticket of opened) session.acceptCompletedWork(ticket);
    expect(await session.runUntilWorkBoundary()).toEqual({
      kind: 'blockedByAbandonedWork',
    });
  });

  test.each([false, true])(
    `${label} preserves undiscovered child hints behind a registered work-ready visitor, filter=%p`,
    async (filtered) => {
      const Builder = async ? AsyncDagTraversalBuilder : DagTraversalBuilder;
      const source = catalog(['a', 'p'], {
        a: {},
        p: { work: ['a'], children: ['child'] },
        child: {},
      });
      const discover = jest.spyOn(source, 'resolveChildVertexFromHint');
      const builder = new Builder<G, G, string>({
        ...workOptions,
        dagDiscoverySource: source,
        acceptedAbandonedWorkVertexIds: new Set(['a']),
      });
      const visit = jest.fn();
      builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, visit);
      const runner = builder.createIndependentRunnerFromCurrentOptions();
      await runner.runUntilSuspendedOrTerminal(
        filtered ? { admittedVisitorCallbackPhases: { include: [] } } : {},
      );
      expect(runner.getTraversalStopReason()).toBe('blockedByAbandonedWork');
      expect(runner.captureProgressSnapshot().discovery.complete).toBe(false);
      expect(discover.mock.calls.map(([hint]) => hint)).toEqual(['a', 'p']);
      expect(visit).not.toHaveBeenCalled();
    },
  );

  test(`${label} discovers unmet endpoints through abandonment-blocked parents before stopping`, async () => {
    const dagDiscoverySource = {
      ...catalog(['a', 'b', 'c'], {
        a: {},
        b: { work: ['a'], children: ['x'] },
        c: { work: ['x'] },
        x: {},
      }),
      resolvePrerequisiteByVertexId: () => ({ kind: 'missing' as const }),
    };
    const session = settlementSession(async, {
      dagDiscoverySource,
      acceptedAbandonedWorkVertexIds: new Set(['a']),
    });
    for (const id of ['x', 'c']) {
      const ready = tickets(await session.runUntilWorkBoundary());
      expect(ready.map((ticket) => ticket.vertexId)).toEqual([id]);
      session.acceptCompletedWork(ready[0]!);
    }
    expect(await session.runUntilWorkBoundary()).toEqual({
      kind: 'blockedByAbandonedWork',
    });
  });

  test.each(['missing', 'cycle'] as const)(
    `${label} gives known invalid topology precedence over abandonment and outstanding work, %s`,
    async (problem) => {
      const dagDiscoverySource = catalog(['a', 't', 'b'], {
        a: {},
        t: {},
        b:
          problem === 'missing'
            ? { work: ['a', 'missing'] }
            : { work: ['a'], completion: ['b'] },
      });
      const session = settlementSession(async, {
        dagDiscoverySource,
        acceptedAbandonedWorkVertexIds: new Set(['a']),
      });
      await expect(async () =>
        session.runUntilWorkBoundary(),
      ).rejects.toBeInstanceOf(DagTraversalStallError);
      const progress = session.captureProgressSnapshot();
      expect(
        progress.workAwaitingSettlement.map(({ vertexId }) => vertexId),
      ).toEqual(['t']);
      expect(progress.invalidDependencyTopologyDiagnostics).toMatchObject(
        problem === 'missing'
          ? { unresolvedPrerequisiteVertexIds: ['missing'] }
          : { milestoneCycleVertexIdComponents: [['b']] },
      );
    },
  );

  test(`${label} prepared sessions replay abandoned work and completed seeds with their own declared waits`, async () => {
    const validated = discoverValidateAndCaptureDag<G, string>({
      dagDiscoverySource: catalog(['a', 'p', 'c', 'd'], {
        a: {},
        p: { work: ['a'], completion: ['a'] },
        c: { completion: ['p'] },
        d: { work: ['p'] },
      }),
      sourceRootIsHiddenEntryHolder: true,
    });
    if (validated.kind !== 'valid') throw Error('Expected validated topology');
    const options = {
      acceptedAbandonedWorkVertexIds: new Set(['a']),
      acceptedCompletedWorkVertexIds: new Set(['p']),
    };
    const session = async
      ? await validated.validatedTopology.createAsyncExternalWorkSession(
          options,
        )
      : validated.validatedTopology.createExternalWorkSession(options);
    const first = tickets(await session.runUntilWorkBoundary());
    expect(first.map((ticket) => ticket.vertexId).sort()).toEqual(['c', 'd']);
    for (const ticket of first) session.acceptCompletedWork(ticket);
    expect(await session.runUntilWorkBoundary()).toEqual({
      kind: 'blockedByAbandonedWork',
    });
  });
}

for (const Constructor of [DagTraversalBuilder, AsyncDagTraversalBuilder]) {
  test(`${Constructor.name} validates abandonment seeds without lookup demand or graph callbacks for overlap`, async () => {
    const resolvePrerequisiteByVertexId = jest.fn(() => ({
      kind: 'missing' as const,
    }));
    const dagDiscoverySource = {
      ...catalog(['a'], { a: {} }),
      resolvePrerequisiteByVertexId,
    };
    const resolveRootVertex = jest.spyOn(
      dagDiscoverySource,
      'resolveRootVertex',
    );
    const options = {
      ...workOptions,
      dagDiscoverySource,
      acceptedAbandonedWorkVertexIds: new Set(['a']),
      acceptedCompletedWorkVertexIds: new Set(['a']),
    };
    expect(() =>
      new Constructor<G>(options).createIndependentRunnerFromCurrentOptions(),
    ).toThrow(/overlap/);
    expect(resolveRootVertex).not.toHaveBeenCalled();

    for (const source of [
      dagDiscoverySource,
      {
        ...dagDiscoverySource,
        resolveRootVertex: () => ({
          kind: 'vertexIntentionallyOmitted' as const,
          satisfiesWorkAndSubgraphCompletionPrerequisites: true as const,
          omittedVertexIdentity: { vertexId: 'holder' },
        }),
      },
    ]) {
      const runner = new Constructor<G>({
        dagDiscoverySource: source,
        ...(source === dagDiscoverySource ? workOptions : {}),
        acceptedAbandonedWorkVertexIds: new Set(['a', 'absent']),
      }).createIndependentRunnerFromCurrentOptions();
      await expect(async () =>
        runner.runUntilSuspendedOrTerminal(),
      ).rejects.toThrow(/undiscovered/);
    }
    expect(resolvePrerequisiteByVertexId).not.toHaveBeenCalled();
    const omitted = new Constructor<G>({
      dagDiscoverySource: {
        ...dagDiscoverySource,
        resolveRootVertex: () => ({
          kind: 'vertexIntentionallyOmitted' as const,
          satisfiesWorkAndSubgraphCompletionPrerequisites: true as const,
          omittedVertexIdentity: { vertexId: 'holder' },
        }),
      },
      acceptedAbandonedWorkVertexIds: new Set(['holder']),
    }).createIndependentRunnerFromCurrentOptions();
    await expect(async () =>
      omitted.runUntilSuspendedOrTerminal(),
    ).rejects.toThrow(/omitted/);
  });

  test(`${Constructor.name} copies arbitrary abandoned seed IDs and emits no commit events`, async () => {
    const ids = [{}, undefined, null, NaN];
    const seed = new Set(ids);
    const dagDiscoverySource = {
      ...catalog(['0', '1', '2', '3'], {}),
      resolveChildVertexFromHint: (hint: string) => ({
        kind: 'vertexResolved' as const,
        resolvedVertexInput: {
          vertexId: ids[Number(hint)],
          vertexContentInput: { $vertexData: hint, $childDiscoveryHints: [] },
        },
      }),
    };
    const runner = new Constructor<G>({
      ...workOptions,
      dagDiscoverySource,
      acceptedAbandonedWorkVertexIds: seed,
    }).createIndependentRunnerFromCurrentOptions();
    seed.clear();
    const events: string[] = [];
    for await (const event of runner.runAndIterateObservationEventsUntilSuspendedOrTerminal()) {
      events.push(event.eventKind);
    }
    expect(events).toEqual([]);
    expect(runner.getTraversalStopReason()).toBe('blockedByAbandonedWork');
    for (const id of ids) {
      const progress = runner
        .captureProgressSnapshot()
        .progressByVertexId.get(id);
      expect(progress?.vertexId).toBe(id);
      expect(progress?.workState).toBe('workAbandoned');
    }
  });

  test(`${Constructor.name} preserves detached abandonment through terminal observation`, async () => {
    const failure = { exact: 'failure' };
    const dagDiscoverySource = catalog(['a', 'b'], { a: {}, b: {} });
    const builder = new Constructor<G>({
      ...workOptions,
      dagDiscoverySource,
      acceptedAbandonedWorkVertexIds: new Set(['a']),
    });
    builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, () => {
      throw failure;
    });
    const runner = builder.createIndependentRunnerFromCurrentOptions();
    await expect(async () => runner.runUntilSuspendedOrTerminal()).rejects.toBe(
      failure,
    );
    const create =
      Constructor === DagTraversalBuilder
        ? createInternalDagTraversal
        : createInternalAsyncDagTraversal;
    const original = runner.captureProgressSnapshot();
    const internals = runnerInternals(runner);
    const restored = create<G>({
      dagDiscoverySource,
      traversalRunnerInternalObjects: {
        state: { ...internals.state },
        resolvedGraphsContainer: internals.resolvedGraphsContainer,
      },
    }).createIndependentRunnerFromCurrentOptions();
    const observed = restored.captureProgressSnapshot();
    expect(observed).toEqual(original);
    (observed.progressByVertexId as Map<unknown, unknown>).clear();
    (observed.unmatchedAbandonedWorkSeedVertexIds as unknown[]).push('wrong');
    expect(restored.captureProgressSnapshot()).toEqual(original);
    const capture = captureDagMilestoneSnapshot(restored);
    expect(
      capture.explainMilestone({ vertexId: 'a', milestone: 'workCompletion' }),
    ).toMatchObject({ blockers: [{ kind: 'prerequisiteAbandoned' }] });
    await expect(async () =>
      restored.runUntilSuspendedOrTerminal(),
    ).rejects.toBe(failure);
  });

  test(`${Constructor.name} rejects a previously consumed capability after its vertex is deleted`, async () => {
    const builder = new Constructor<G>({
      ...workOptions,
      dagDiscoverySource: catalog(['p', 'a', 'b'], {
        p: { children: ['t'] },
        a: { work: ['p'] },
        b: { work: ['a'], children: ['d'] },
        t: {},
        d: {},
      }),
    });
    builder.registerVisitorForPhase(
      DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
      (vertex) =>
        vertex.getVertexData() === 'p'
          ? {
              commands: [
                {
                  commandName:
                    TraversalVisitorCommandName.DELETE_DAG_VERTEX_WITH_DEPENDENTS_AND_ORPHANED_DESCENDANTS,
                },
              ],
            }
          : undefined,
    );
    const runner = builder.createIndependentRunnerFromCurrentOptions();
    await runner.runUntilSuspendedOrTerminal();
    const p = runner.captureProgressSnapshot().workAwaitingSettlement[0]!;
    expect(p.vertexId).toBe('p');
    runner.settleDeferredWork(
      p.vertexId,
      { kind: 'workCompleted' },
      p.settlementToken,
    );
    await runner.runUntilSuspendedOrTerminal();
    const open = runner.captureProgressSnapshot().workAwaitingSettlement;
    const a = open.find((work) => work.vertexId === 'a')!;
    const t = open.find((work) => work.vertexId === 't')!;
    runner.settleDeferredWork(
      a.vertexId,
      { kind: 'workAbandoned' },
      a.settlementToken,
    );
    runner.settleDeferredWork(
      t.vertexId,
      { kind: 'workCompleted' },
      t.settlementToken,
    );
    await runner.runUntilSuspendedOrTerminal();
    expect(runner.getTraversalStopReason()).toBe('finished');
    expect(() =>
      runner.settleDeferredWork(
        a.vertexId,
        { kind: 'workAbandoned' },
        a.settlementToken,
      ),
    ).toThrow(/stale/);
    expect(runner.captureProgressSnapshot().progressByVertexId.has('a')).toBe(
      false,
    );
  });
}

test('async abandoned seed respects ownership and drains an admitted callback before pausing', async () => {
  const entered = deferred<void>();
  const release = deferred<void>();
  const builder = new AsyncDagTraversalBuilder<G, G, string>({
    ...workOptions,
    dagDiscoverySource: catalog(['a', 't'], { a: {}, t: {} }),
    acceptedAbandonedWorkVertexIds: new Set(['a']),
  });
  builder.registerVisitorForPhase(
    DagVisitorPhase.ON_WORK_READY,
    async (vertex) => {
      expect(vertex.getVertexData()).toBe('t');
      entered.resolve();
      await release.promise;
    },
  );
  const session = bindAsyncDagExternalWorkSession(
    builder.createIndependentRunnerFromCurrentOptions(),
  );
  const running = session.runUntilWorkBoundary();
  await entered.promise;
  await expect(session.runUntilWorkBoundary()).rejects.toThrow(/active/);
  expect(session.requestPauseAfterAdmittedCallbacksDrain()).toBe(true);
  const settled = jest.fn();
  void running.then(settled);
  await eventLoopTurn();
  expect(settled).not.toHaveBeenCalled();
  release.resolve();
  expect(await running).toEqual({ kind: 'paused' });
  const available = tickets(await session.runUntilWorkBoundary());
  expect(available.map((ticket) => ticket.vertexId)).toEqual(['t']);
  session.acceptAbandonedWork(available[0]!);
  expect(await session.runUntilWorkBoundary()).toEqual({
    kind: 'blockedByAbandonedWork',
  });
});

test.each([false, true])(
  'incremental abandonment cannot hide a missing prerequisite when also waiting on abandonment=%p',
  async (alsoWaitsOnAbandonment) => {
    const session = settlementSession(false, {
      dagDiscoverySource: catalog(['a', 'b'], {
        a: {},
        b: { work: alsoWaitsOnAbandonment ? ['a', 'missing'] : ['missing'] },
      }),
    });
    const a = tickets(await session.runUntilWorkBoundary())[0]!;
    session.acceptAbandonedWork(a);
    await expect(async () =>
      session.runUntilWorkBoundary(),
    ).rejects.toBeInstanceOf(DagTraversalStallError);
    expect(
      session.captureProgressSnapshot().invalidDependencyTopologyDiagnostics
        ?.unresolvedPrerequisiteVertexIds,
    ).toEqual(['missing']);
  },
);

test('incremental discovery lets a work-ready visitor prune hints after deletion unblocks its work', () => {
  const visitedTransforms: string[] = [];
  const builder = new DagTraversalBuilder<G, G, string>({
    ...workOptions,
    dagDiscoverySource: catalog(['p', 'a', 'b', 'q'], {
      p: { children: ['a'] },
      a: { work: ['q'] },
      b: { completion: ['p'], children: ['d'] },
      q: { children: ['slow'] },
      d: {},
      slow: {},
    }),
    acceptedCompletedWorkVertexIds: new Set(['p']),
    transformChildHintsBeforeResolution: (hints) => {
      visitedTransforms.push(...hints);
      return hints.slice();
    },
  });
  builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, (vertex) =>
    vertex.getVertexData() === 'b'
      ? {
          commands: [
            {
              commandName:
                TraversalVisitorCommandName.REPLACE_CURRENT_VERTEX_CHILD_HINTS,
              commandArguments: { replacementChildHints: [] },
            },
          ],
        }
      : undefined,
  );
  builder.registerVisitorForPhase(
    DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
    (vertex) =>
      vertex.getVertexData() === 'q'
        ? {
            commands: [
              {
                commandName:
                  TraversalVisitorCommandName.DELETE_DAG_VERTEX_WITH_DEPENDENTS_AND_ORPHANED_DESCENDANTS,
              },
            ],
          }
        : undefined,
  );
  const session = bindDagExternalWorkSession(
    builder.createIndependentRunnerFromCurrentOptions(),
  );
  const first = tickets(session.runUntilWorkBoundary());
  const q = first.find((ticket) => ticket.vertexId === 'q')!;
  session.acceptCompletedWork(q);
  const second = tickets(session.runUntilWorkBoundary());
  const a = second.find((ticket) => ticket.vertexId === 'a')!;
  const slow = second.find((ticket) => ticket.vertexId === 'slow')!;
  session.acceptAbandonedWork(a);
  expect(
    tickets(session.runUntilWorkBoundary())
      .map((ticket) => ticket.vertexId)
      .sort(),
  ).toEqual(['slow']);
  expect(visitedTransforms).not.toContain('d');
  session.acceptCompletedWork(slow);
  const b = tickets(session.runUntilWorkBoundary());
  expect(b.map((ticket) => ticket.vertexId)).toEqual(['b']);
  session.acceptCompletedWork(b[0]!);
  expect(session.runUntilWorkBoundary()).toEqual({ kind: 'finished' });
  expect(visitedTransforms).not.toContain('d');
});

test.each(['work readiness', 'completion readiness'] as const)(
  'settling a ticket can reopen discovery through deletion at %s',
  (deletionPhase) => {
    const deleteAtWork = deletionPhase === 'work readiness';
    const builder = new DagTraversalBuilder<G, G, string>({
      ...workOptions,
      dagDiscoverySource: {
        ...catalog(['p', 'a', 'b', 'q', 'slow', 'c'], {
          p: { children: ['a'] },
          a: { work: ['q'] },
          b: { completion: ['p'], children: ['pruned'] },
          q: deleteAtWork ? { work: ['slow'] } : { children: ['slow'] },
          slow: {},
          c: { work: ['x'] },
          x: {},
          pruned: {},
        }),
        resolvePrerequisiteByVertexId: () => ({ kind: 'missing' as const }),
      },
      acceptedCompletedWorkVertexIds: new Set(['p']),
      ...(deleteAtWork ? { acceptedAbandonedWorkVertexIds: new Set(['a']) } : {}),
    });
    const deleteQ = (vertex: { getVertexData(): string }) =>
      vertex.getVertexData() === 'q'
        ? {
            commands: [
              {
                commandName:
                  TraversalVisitorCommandName.DELETE_DAG_VERTEX_WITH_DEPENDENTS_AND_ORPHANED_DESCENDANTS as const,
              },
            ],
          }
        : undefined;
    builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, (vertex) =>
      vertex.getVertexData() === 'b'
        ? {
            commands: [
              {
                commandName:
                  TraversalVisitorCommandName.REPLACE_CURRENT_VERTEX_CHILD_HINTS,
                commandArguments: { replacementChildHints: ['x'] },
              },
            ],
          }
        : undefined,
    );
    builder.registerVisitorForPhase(
      deleteAtWork
        ? DagVisitorPhase.ON_WORK_READY
        : DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
      deleteQ,
    );
    const session = bindDagExternalWorkSession(
      builder.createIndependentRunnerFromCurrentOptions(),
    );
    if (!deleteAtWork) {
      const first = tickets(session.runUntilWorkBoundary());
      session.acceptCompletedWork(first.find(({ vertexId }) => vertexId === 'q')!);
      const next = tickets(session.runUntilWorkBoundary());
      session.acceptAbandonedWork(next.find(({ vertexId }) => vertexId === 'a')!);
    }
    const remaining = tickets(session.runUntilWorkBoundary());
    expect(remaining.map(({ vertexId }) => vertexId)).toEqual(['slow']);
    session.acceptCompletedWork(remaining[0]!);
    const opened = tickets(session.runUntilWorkBoundary());
    expect(opened.map(({ vertexId }) => vertexId)).toEqual(['b', 'x']);
    for (const ticket of opened) session.acceptCompletedWork(ticket);
    const final = tickets(session.runUntilWorkBoundary());
    expect(final.map(({ vertexId }) => vertexId)).toEqual(['c']);
    session.acceptCompletedWork(final[0]!);
    expect(session.runUntilWorkBoundary()).toEqual({ kind: 'finished' });
  },
);

for (const Constructor of [DagTraversalBuilder, AsyncDagTraversalBuilder]) {
  test(`${Constructor.name} abandons a filtered work chain without emitting committed events`, async () => {
    const builder = new Constructor<G>({
      ...workOptions,
      dagDiscoverySource: catalog(['a', 't'], { a: {}, t: {} }),
    });
    const visitor = jest.fn();
    builder.registerVisitorForPhase(DagVisitorPhase.ON_WORK_READY, visitor);
    const runner = builder.createIndependentRunnerFromCurrentOptions();
    const events: string[] = [];
    const advance = async () => {
      for await (const event of runner.runAndIterateObservationEventsUntilSuspendedOrTerminal(
        {
          admittedVisitorCallbackPhases: { include: [] },
          deliveredEventKinds: [
            'workCompletionCommitted',
            'subgraphCompletionCommitted',
          ],
        },
      )) {
        events.push(`${event.eventKind}:${event.vertex.getVertexData()}`);
      }
    };
    await advance();
    const pending = runner.captureProgressSnapshot().workAwaitingSettlement;
    const a = pending.find(({ vertexId }) => vertexId === 'a')!;
    const t = pending.find(({ vertexId }) => vertexId === 't')!;
    expect(() =>
      runner.settleDeferredWork(
        'a',
        {
          kind: 'workAbandoned',
          error: null,
        } as never,
        a.settlementToken,
      ),
    ).toThrow(/Invalid DAG settlement outcome/);
    expect(
      runner.settleDeferredWork(
        'a',
        { kind: 'workAbandoned' },
        a.settlementToken,
      ),
    ).toBe(true);
    expect(
      runner.settleDeferredWork(
        't',
        { kind: 'workCompleted' },
        t.settlementToken,
      ),
    ).toBe(true);
    await advance();
    expect(visitor).not.toHaveBeenCalled();
    expect(events).toEqual([
      'workCompletionCommitted:t',
      'subgraphCompletionCommitted:t',
    ]);
    expect(runner.getTraversalStopReason()).toBe('blockedByAbandonedWork');
  });
}

test('abandonment exposes a definitive cache miss even with a ticket that cannot open discovery', async () => {
  const onLookup = jest.fn(() => ({ kind: 'missing' as const }));
  const session = settlementSession(false, {
    dagDiscoverySource: {
      ...catalog(['a', 't', 'p'], {
        a: { work: ['t'] },
        t: {},
        p: { work: ['missing'], children: ['unused'] },
        unused: {},
      }),
      resolvePrerequisiteByVertexId: onLookup,
    },
    acceptedAbandonedWorkVertexIds: new Set(['a']),
  });
  await expect(async () =>
    session.runUntilWorkBoundary(),
  ).rejects.toMatchObject({
    diagnostics: { unresolvedPrerequisiteVertexIds: ['missing'] },
  });
  expect(onLookup).toHaveBeenCalledTimes(1);
  const progress = session.captureProgressSnapshot();
  expect(progress.discovery.complete).toBe(false);
  expect(progress.workAwaitingSettlement.map((work) => work.vertexId)).toEqual([
    't',
  ]);
  expect(
    progress.invalidDependencyTopologyDiagnostics
      ?.unresolvedPrerequisiteVertexIds,
  ).toEqual(['missing']);
});

test.each([
  'empty hints',
  'work-ready visitor',
  'unreachable completion visitor',
] as const)(
  'abandoning a related ticket cannot hide a definitive cache miss with %s',
  (restriction) => {
    const emptyHints = restriction === 'empty hints';
    const completionBlocked = restriction === 'unreachable completion visitor';
    const builder = new DagTraversalBuilder<G, G, string>({
      ...workOptions,
      dagDiscoverySource: catalog(['a', 't', 'p'], {
        a: {},
        t: completionBlocked ? { children: ['a'] } : {},
        p: {
          work: completionBlocked ? ['x'] : ['t', 'x'],
          children: emptyHints ? [] : ['x'],
        },
        x: {},
      }),
      acceptedAbandonedWorkVertexIds: new Set(['a']),
    });
    const visit = jest.fn();
    builder.registerVisitorForPhase(
      restriction === 'work-ready visitor'
        ? DagVisitorPhase.ON_WORK_READY
        : DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY,
      visit,
    );
    const session = bindDagExternalWorkSession(
      builder.createIndependentRunnerFromCurrentOptions(),
    );
    expect(() => session.runUntilWorkBoundary()).toThrow(DagTraversalStallError);
    expect(visit.mock.calls.map(([vertex]) => vertex.getVertexData())).toEqual(
      restriction === 'work-ready visitor' ? ['t'] : [],
    );
    const progress = session.captureProgressSnapshot();
    expect(
      progress.workAwaitingSettlement.map(({ vertexId }) => vertexId),
    ).toEqual(['t']);
    expect(
      progress.invalidDependencyTopologyDiagnostics?.unresolvedPrerequisiteVertexIds,
    ).toEqual(['x']);
  },
);

test('a hint transformer can discover a missing endpoint after a ticket is abandoned', () => {
  let supplyEndpoint = false;
  const builder = new DagTraversalBuilder<G, G, string>({
    ...workOptions,
    dagDiscoverySource: catalog(['a', 't', 'p'], {
      a: {},
      t: {},
      p: { work: ['t', 'x'] },
      x: {},
    }),
    acceptedAbandonedWorkVertexIds: new Set(['a']),
    transformChildHintsBeforeResolution: (hints) => {
      if (!supplyEndpoint) return hints.slice();
      supplyEndpoint = false;
      return ['x'];
    },
  });
  const session = bindDagExternalWorkSession(
    builder.createIndependentRunnerFromCurrentOptions(),
  );
  const initial = tickets(session.runUntilWorkBoundary());
  expect(initial.map(({ vertexId }) => vertexId)).toEqual(['t']);
  supplyEndpoint = true;
  session.acceptAbandonedWork(initial[0]!);
  const opened = tickets(session.runUntilWorkBoundary());
  expect(opened.map(({ vertexId }) => vertexId)).toEqual(['x']);
  session.acceptCompletedWork(opened[0]!);
  expect(session.runUntilWorkBoundary()).toEqual({
    kind: 'blockedByAbandonedWork',
  });
});

test('outstanding tickets can expose a cache miss through a structural C join', async () => {
  const session = settlementSession(true, {
    dagDiscoverySource: {
      ...catalog(['a', 't', 'p', 'b'], {
        a: {},
        t: { children: ['j', 'j'] },
        p: { completion: ['t'], children: ['x'] },
        b: { work: ['x'] },
        j: {},
        x: {},
      }),
      resolvePrerequisiteByVertexId: () => ({ kind: 'missing' as const }),
    },
    acceptedAbandonedWorkVertexIds: new Set(['a']),
  });
  const initial = tickets(await session.runUntilWorkBoundary());
  expect(initial.map((work) => work.vertexId).sort()).toEqual(['j', 't']);
  session.acceptCompletedWork(initial.find((work) => work.vertexId === 't')!);
  const next = tickets(await session.runUntilWorkBoundary());
  expect(next.map((work) => work.vertexId)).toEqual(['j']);
  session.acceptCompletedWork(next[0]!);
  const opened = tickets(await session.runUntilWorkBoundary());
  expect(opened.map((work) => work.vertexId).sort()).toEqual(['p', 'x']);
});
