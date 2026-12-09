# Migrate from 0.13 to 0.14

[Documentation map](index.md) · [API reference](reference.md) · [Agent workflows](agent-workflows.md)

Install `configurable-tree-traversal@^0.14.0`. For changes earlier than 0.13, see the [explicit API migration](migration-explicit-api.md).

## Exhaustive handlers and diagnostics

- Handle `workAbandoned` in switches over `DagSettlementOutcome` and `DagWorkState`.
- Handle `blockedByAbandonedWork` in runner stop-reason and external-work session boundary switches. Narrow the boundary to `awaitingSettlement` before reading its tickets.
- Handle `prerequisiteAbandoned` in switches over milestone explanation blockers.
- Include `milestoneCycleWitnesses` and `effectiveMilestoneConstraints` in manually constructed `DagTraversalStallDiagnostics` records. The `DagTraversalStallError` constructor supplies defaults for either field. Custom progress snapshot implementations also supply `unmatchedAbandonedWorkSeedVertexIds`.

## Coordination and revisions

Call `session.acceptAbandonedWork(ticket)` after the host accepts that work is abandoned. Reconstruct fresh sessions with `acceptedAbandonedWorkVertexIds` alongside completed-work facts. A prepared session starts with validated topology. A custom lazy runner with work-ready visitors can report abandonment blockage while part of its source is still undiscovered. [Ticket coordination](reference.md#ticket-coordination)

Validated topology revisions now retain the root W prerequisite policy. With `rootWorkToWorkPrerequisitePolicy: 'ignore'`, a revision rejects a vertex reachable only through an ignored root W prerequisite. Preserve a structural entry or an effective dependency if the vertex should remain reachable. [Validated DAG revisions](reference.md#validated-dag-revisions)

## New queries and inheritance

Use `explainMilestones(targets)` to explain several targets on the same capture. `queryLongestWeightedWorkChains` scores chains over validated topology, and `getChainFromOrNull(startingVertexId)` returns a detached path or `null`. If you used a development checkout, use `acceptAbandonedWork` and `getChainFromOrNull` in place of its earlier `acceptWorkAbandoned` and `getChainFrom` names. [Dependency queries](reference.md#dag-dependency-queries-and-explanations) · [Weighted chains](reference.md#longest-weighted-work-chains)

Opt in to `structuralPrerequisiteInheritance: 'unionWithStructuralAncestors'` for graph-source DAGs whose children should inherit their ancestors’ explicit W and C prerequisites. Inspect effective edges to see the declarations that contributed each wait. [Structural prerequisite inheritance](reference.md#inherit-structural-prerequisites)
