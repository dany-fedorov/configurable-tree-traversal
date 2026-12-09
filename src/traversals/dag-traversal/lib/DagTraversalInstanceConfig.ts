import {
  assertTraversalFields,
  definedOptions,
} from '@core/assertPublicOptions';
import type { ChildHintsListTransformer } from '@core/ChildHintTransformer';
import type { VisitorRecord } from '@core/graph/types';
import type { DagDiscoverySource } from '@core/TraversableGraph';
import type { TreeDiscoverySource } from '@core/TraversableTree';
import type { VisitorDefinitionsByPhase } from '@core/TraversalVisitor';
import type { VertexDataAndChildHintTypes } from '@core/TreeTypeParameters';
import { normalizeVisitorDefinitions } from '@core/visitors/normalizeVisitorDefinitions';
import { deepFreeze } from '@utils/deepFreeze';
import { captureDagConfigPatch, captureDagSourcePatch } from './dagSourcePatch';
import { DagVisitorPhase } from './DagTraversalOrder';
import type { DagTraversalRunnerInternalObjects } from './DagTraversalRunnerInternalObjects';
import type { DagVisitor } from './DagTraversalVisitor';

export type DagSchedulingOptions = {
  workCompletionPolicy?:
    | 'afterWorkReadyVisitorChain'
    | 'requireExternalWorkSettlement'
    | undefined;
  discoveryTiming?:
    | 'incrementalDuringTraversal'
    | 'completeBeforeAnyVisitor'
    | undefined;
  rootWorkToWorkPrerequisitePolicy?: 'honor' | 'ignore' | undefined;
  undeclaredWorkToWorkPrerequisitePolicy?:
    | 'none'
    | 'waitForDiscoveringParentWork'
    | undefined;
  structuralPrerequisiteInheritance?: 'unionWithStructuralAncestors' | undefined;
  sourceRootIsHiddenEntryHolder?: boolean | undefined;
};

export type DagSource<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes = SourceVertexTypes,
  VertexId = unknown,
> =
  | {
      dagDiscoverySource: DagDiscoverySource<
        SourceVertexTypes,
        RewrittenVertexTypes,
        VertexId
      >;
      treeDiscoverySource?: undefined;
    }
  | {
      treeDiscoverySource: unknown extends VertexId
        ? TreeDiscoverySource<SourceVertexTypes, RewrittenVertexTypes>
        : never;
      dagDiscoverySource?: undefined;
    };

export type DagTraversalVisitors<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes = SourceVertexTypes,
  VertexId = unknown,
> = {
  [K in DagVisitorPhase]: VisitorRecord<
    DagVisitor<SourceVertexTypes, RewrittenVertexTypes, K, VertexId>
  >[];
};

type DagTraversalOptions<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes,
  VertexId = unknown,
> = DagSchedulingOptions & {
  acceptedCompletedWorkVertexIds?: ReadonlySet<VertexId> | undefined;
  acceptedAbandonedWorkVertexIds?: ReadonlySet<VertexId> | undefined;
  transformChildHintsBeforeResolution: ChildHintsListTransformer<SourceVertexTypes> | null;
  visitors: DagTraversalVisitors<
    SourceVertexTypes,
    RewrittenVertexTypes,
    VertexId
  >;
  retainDiscoveredGraphBeforeVisitorCommands: boolean;
  traversalRunnerInternalObjects: {
    resolvedGraphsContainer:
      | DagTraversalRunnerInternalObjects<
          SourceVertexTypes,
          RewrittenVertexTypes,
          VertexId
        >['resolvedGraphsContainer']
      | null;
    state:
      | DagTraversalRunnerInternalObjects<
          SourceVertexTypes,
          RewrittenVertexTypes,
          VertexId
        >['state']
      | null;
  };
};

export type DagResolvedOptions<
  SourceVertexTypes extends VertexDataAndChildHintTypes = VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes = SourceVertexTypes,
  VertexId = unknown,
> = DagSource<SourceVertexTypes, RewrittenVertexTypes, VertexId> &
  DagTraversalOptions<SourceVertexTypes, RewrittenVertexTypes, VertexId>;

type DagTraversalOptionsInput<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes,
  VertexId = unknown,
> = DagSchedulingOptions & {
  acceptedCompletedWorkVertexIds?: ReadonlySet<VertexId> | undefined;
  acceptedAbandonedWorkVertexIds?: ReadonlySet<VertexId> | undefined;
  transformChildHintsBeforeResolution?:
    | ChildHintsListTransformer<SourceVertexTypes>
    | null
    | undefined;
  visitors?:
    | VisitorDefinitionsByPhase<
        DagTraversalVisitors<SourceVertexTypes, RewrittenVertexTypes, VertexId>
      >
    | undefined;
  retainDiscoveredGraphBeforeVisitorCommands?: boolean | undefined;
};

export type DagTraversalBuilderOptions<
  SourceVertexTypes extends VertexDataAndChildHintTypes = VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes = SourceVertexTypes,
  VertexId = unknown,
> = DagSource<SourceVertexTypes, RewrittenVertexTypes, VertexId> &
  DagTraversalOptionsInput<SourceVertexTypes, RewrittenVertexTypes, VertexId> &
  (
    | {
        dagDiscoverySource: DagDiscoverySource<
          SourceVertexTypes,
          RewrittenVertexTypes,
          VertexId
        >;
      }
    | {
        rootWorkToWorkPrerequisitePolicy?: never;
        undeclaredWorkToWorkPrerequisitePolicy?: never;
        structuralPrerequisiteInheritance?: never;
      }
  );

export type DagTraversalBuilderOptionsPatch<
  SourceVertexTypes extends VertexDataAndChildHintTypes = VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes = SourceVertexTypes,
  VertexId = unknown,
> = DagTraversalOptionsInput<
  SourceVertexTypes,
  RewrittenVertexTypes,
  VertexId
> &
  (
    | {
        dagDiscoverySource?:
          | DagDiscoverySource<
              SourceVertexTypes,
              RewrittenVertexTypes,
              VertexId
            >
          | undefined;
        treeDiscoverySource?: undefined;
      }
    | {
        rootWorkToWorkPrerequisitePolicy?: never;
        undeclaredWorkToWorkPrerequisitePolicy?: never;
        structuralPrerequisiteInheritance?: never;
        treeDiscoverySource?:
          | (unknown extends VertexId
              ? TreeDiscoverySource<SourceVertexTypes, RewrittenVertexTypes>
              : never)
          | undefined;
        dagDiscoverySource?: undefined;
      }
  );

export const DAG_TRAVERSAL_DEFAULT_INSTANCE_CONFIG: DagTraversalOptions<
  VertexDataAndChildHintTypes,
  VertexDataAndChildHintTypes
> = deepFreeze({
  transformChildHintsBeforeResolution: null,
  visitors: {
    [DagVisitorPhase.ON_WORK_READY]: [],
    [DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY]: [],
  },
  retainDiscoveredGraphBeforeVisitorCommands: false,
  traversalRunnerInternalObjects: {
    resolvedGraphsContainer: null,
    state: null,
  },
});

export function mergeDagTraversalInstanceConfigs<
  SourceVertexTypes extends VertexDataAndChildHintTypes,
  RewrittenVertexTypes extends VertexDataAndChildHintTypes,
  VertexId = unknown,
>(
  base: DagResolvedOptions<SourceVertexTypes, RewrittenVertexTypes, VertexId>,
  input: DagTraversalBuilderOptionsPatch<
    SourceVertexTypes,
    RewrittenVertexTypes,
    VertexId
  >,
  sources = captureDagSourcePatch(input),
): DagResolvedOptions<SourceVertexTypes, RewrittenVertexTypes, VertexId> {
  const capturedInput = captureDagConfigPatch(input, sources);
  assertTraversalFields(capturedInput, Object.values(DagVisitorPhase));
  assertDagWorkCompletion(capturedInput.workCompletionPolicy);
  const mergedOptions = { ...base, ...definedOptions(capturedInput) };
  assertDagDependencyPolicies(
    mergedOptions,
    sources.dagDiscoverySource !== undefined ||
      base.dagDiscoverySource !== undefined,
    input,
  );
  const visitors = {
    ...base.visitors,
    ...definedOptions(capturedInput.visitors ?? {}),
  };
  return {
    ...mergedOptions,
    visitors: {
      [DagVisitorPhase.ON_WORK_READY]: normalizeVisitorDefinitions(
        visitors[DagVisitorPhase.ON_WORK_READY],
      ),
      [DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY]:
        normalizeVisitorDefinitions(
          visitors[DagVisitorPhase.ON_SUBGRAPH_COMPLETION_READY],
        ),
    },
    traversalRunnerInternalObjects: {
      ...base.traversalRunnerInternalObjects,
    },
  } as DagResolvedOptions<SourceVertexTypes, RewrittenVertexTypes, VertexId>;
}

/** Validate configuration before changing traversal ownership or executing callbacks. */
export function assertDagWorkCompletion(policy: unknown): void {
  if (
    policy !== undefined &&
    policy !== 'afterWorkReadyVisitorChain' &&
    policy !== 'requireExternalWorkSettlement'
  ) {
    throw new TypeError(
      'workCompletionPolicy must be afterWorkReadyVisitorChain or requireExternalWorkSettlement',
    );
  }
}

/** Explicit dependency policies apply only to graph discovery, never tree ordering. */
export function assertDagDependencyPolicies(
  input: DagSchedulingOptions,
  graphSource: boolean,
  originalInput: object,
): void {
  if (
    !graphSource &&
    ('rootWorkToWorkPrerequisitePolicy' in originalInput ||
      'undeclaredWorkToWorkPrerequisitePolicy' in originalInput ||
      'structuralPrerequisiteInheritance' in originalInput)
  ) {
    throw new TypeError('Dependency policies require a graph discovery source');
  }
  if (input.structuralPrerequisiteInheritance !== undefined) {
    if (input.structuralPrerequisiteInheritance !== 'unionWithStructuralAncestors')
      throw new TypeError('structuralPrerequisiteInheritance must be unionWithStructuralAncestors');
    if (input.discoveryTiming === 'incrementalDuringTraversal')
      throw new TypeError('Structural prerequisite inheritance requires eager discovery');
    if (input.undeclaredWorkToWorkPrerequisitePolicy === 'waitForDiscoveringParentWork')
      throw new TypeError('Structural prerequisite inheritance conflicts with waitForDiscoveringParentWork');
  }
  if (
    input.rootWorkToWorkPrerequisitePolicy !== undefined &&
    input.rootWorkToWorkPrerequisitePolicy !== 'honor' &&
    input.rootWorkToWorkPrerequisitePolicy !== 'ignore'
  ) {
    throw new TypeError('rootWorkToWorkPrerequisitePolicy must be honor or ignore');
  }
  if (
    input.undeclaredWorkToWorkPrerequisitePolicy !== undefined &&
    input.undeclaredWorkToWorkPrerequisitePolicy !== 'none' &&
    input.undeclaredWorkToWorkPrerequisitePolicy !== 'waitForDiscoveringParentWork'
  ) {
    throw new TypeError(
      'undeclaredWorkToWorkPrerequisitePolicy must be none or waitForDiscoveringParentWork',
    );
  }
}
