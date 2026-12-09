import { validateDefinition } from '@core/graph/validateDefinition';
import { copyAndNormalizeDagDefinition } from './defineDag';
import type {
  DagDefinition,
  DagTopologyValidationResult,
} from './lib/DagDefinition';
import { definitionSource } from './lib/definitionSource';
import { assertOwnKeys, definedOptions } from '@core/assertPublicOptions';
import { assertDagDependencyPolicies } from './lib/DagTraversalInstanceConfig';
import type { DagTopologyDiscoveryOptions } from './prepareDag';
import { prepareDagSource } from './lib/prepareDagSource';

export type DagDefinitionPreparationOptions = Pick<
  DagTopologyDiscoveryOptions,
  'rootWorkToWorkPrerequisitePolicy' | 'structuralPrerequisiteInheritance'
>;

/** Validate source facts without visitors and return a reusable executable DAG. */
export function validateAndPrepareDagDefinition<Data, VertexId = unknown>(
  input: DagDefinition<Data, VertexId>,
  options: DagDefinitionPreparationOptions = {},
): DagTopologyValidationResult<Data, VertexId> {
  assertOwnKeys(options, [
    'rootWorkToWorkPrerequisitePolicy',
    'structuralPrerequisiteInheritance',
  ]);
  const capturedOptions = definedOptions(options);
  assertDagDependencyPolicies(capturedOptions, true, capturedOptions);
  const definition = copyAndNormalizeDagDefinition(input);
  const issues = validateDefinition(
    definition,
    capturedOptions.rootWorkToWorkPrerequisitePolicy,
  );
  if (issues.length > 0) return { kind: 'invalid', issues };
  return prepareDagSource(
    {
      ...definitionSource(definition),
      ...capturedOptions,
      undeclaredWorkToWorkPrerequisitePolicy: 'none',
    },
    definition,
  );
}
