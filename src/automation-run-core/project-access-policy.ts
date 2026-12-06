/** Authorization supplied by the application that owns the workflow ledger. */
export interface WorkflowProjectAccessPolicy<Actor = Record<string, unknown>> {
    prepare(actor: Actor): void | Promise<void>;
    assertProjectAccess(projectId: string, actor: Actor): void;
    assertProjectSelectable(projectId: string, actor: Actor): void | Promise<void>;
    assertOrgReferenceAllowed(orgId: string, actor: Actor): void;
    canAccessProject(projectId: string, actor: Actor): boolean;
    canManageGlobalWorkflowTemplate(actor: Actor): boolean;
    canAccessGlobalWorkflowTemplate(template: Record<string, unknown>, actor: Actor): boolean;
}
