// SPDX-License-Identifier: Apache-2.0
import {AddProjectToTeamDialog} from '@/components/dialogs/add-project-to-team-dialog';
import {ArchiveProjectDialog} from '@/components/dialogs/archive-project-dialog';
import {ProjectStatusDialog} from '@/components/dialogs/change-project-status-dialog';
import {CreateTemplateFromProjectDialog} from '@/components/dialogs/create-template-from-project-dialog';
import {DesignerUnsavedDraftIndicator} from '@/components/designer-unsaved-draft-indicator';
import {DesignerDialog} from '@/components/dialogs/designer-dialog';
import {EditProjectDetailsDialog} from '@/components/dialogs/edit-project-details-dialog';
import {EditProjectDialog} from '@/components/dialogs/edit-project-dialog';
import {GenerateTestRecordsDialog} from '@/components/dialogs/generate-test-records-dialog';
import {ActionsGrid} from '@/components/tabs/actions-grid';
import {ProjectQuickShareSetting} from '@/components/tabs/project/quick-share-setting';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {List, ListDescription, ListItem, ListLabel} from '@/components/ui/list';
import {Spinner} from '@/components/ui/spinner';
import {config} from '@/constants';
import {useDesignerHostOverlay} from '@/designer/integration';
import {
  useCanCreateTemplate,
  useIsAuthorisedTo,
  useRequiredUser,
} from '@/hooks/auth-hooks';
import {useGetProject} from '@/hooks/queries';
import {Route} from '@/routes/_protected/projects/$projectId';
import {Action, ProjectStatus} from '@faims3/data-model';
import {useQueryClient} from '@tanstack/react-query';

/**
 * ProjectActions component renders action cards for editing and closing a project.
 * It provides options to edit the project design and close the project, along with
 * relevant warnings and descriptions.
 *
 * @param {ProjectActionsProps} props - The properties object.
 * @param {string} props.projectId - The unique identifier of the project.
 * @returns {JSX.Element} The rendered ProjectActions component.
 */
const ProjectActions = (): JSX.Element => {
  const user = useRequiredUser();
  const {projectId} = Route.useParams();
  const {data, isLoading, refetch} = useGetProject({user, projectId});
  const queryClient = useQueryClient();
  const overlay = useDesignerHostOverlay({
    userId: user.user.id,
    token: user.token,
    resourceKind: 'projects',
    resourceId: projectId,
    apiResourceType: 'notebooks',
    data,
    refetch,
  });

  // need to invalidate the project query after upload
  const uploadProjectCallback = () => {
    queryClient.invalidateQueries({queryKey: ['projects', projectId]});
  };

  const canUpdateProjectDetails = useIsAuthorisedTo({
    action: Action.UPDATE_PROJECT_DETAILS,
    effectiveRoles: data?.effectiveRoles,
  });

  const canEditProject = useIsAuthorisedTo({
    action: Action.UPDATE_PROJECT_UISPEC,
    effectiveRoles: data?.effectiveRoles,
  });

  const canChangeProjectStatus = useIsAuthorisedTo({
    action: Action.CHANGE_PROJECT_STATUS,
    effectiveRoles: data?.effectiveRoles,
  });

  // can we change the project team?
  const canAddProjectToTeam = useIsAuthorisedTo({
    action: Action.CHANGE_PROJECT_TEAM,
    effectiveRoles: data?.effectiveRoles,
  });

  /** Matches create-from-project form: global create or team-scoped create on any team. */
  const canCreateTemplateFromProject = useCanCreateTemplate();

  const canReadProjectMetadata = useIsAuthorisedTo({
    action: Action.READ_PROJECT_METADATA,
    effectiveRoles: data?.effectiveRoles,
  });

  const canGenerateTestRecords = useIsAuthorisedTo({
    action: Action.GENERATE_RANDOM_PROJECT_RECORDS,
    effectiveRoles: data?.effectiveRoles,
  });

  const projectIsClosed = data?.status === ProjectStatus.CLOSED;

  const canChangeArchive = useIsAuthorisedTo({
    action: Action.CHANGE_PROJECT_ARCHIVE_STATUS,
    effectiveRoles: data?.effectiveRoles,
  });

  // Prevent reopening the editor while the latest design is still saving.
  const isProjectNotebookSaving = overlay.isSaving;

  return (
    <>
      <ActionsGrid>
        {canEditProject && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <div className="flex flex-wrap items-center gap-2">
                  <ListLabel>Edit {config.notebookNameCapitalized}</ListLabel>
                  <DesignerUnsavedDraftIndicator
                    visible={overlay.draftHost.unpublished}
                    stale={overlay.draftHost.stale}
                  />
                </div>
              </ListItem>
              <ListItem>
                <ListDescription>
                  Open the designer to edit forms and fields for this{' '}
                  {config.notebookName}.
                </ListDescription>
              </ListItem>
              <ListItem>
                <Button
                  disabled={
                    isLoading ||
                    !overlay.initialNotebook ||
                    isProjectNotebookSaving
                  }
                  onClick={() => overlay.setEditorOpen(true)}
                >
                  {isProjectNotebookSaving ? (
                    <span className="flex items-center gap-2">
                      <Spinner className="h-4 w-4 animate-spin" />
                      Saving...
                    </span>
                  ) : (
                    `Edit ${config.notebookNameCapitalized}`
                  )}
                </Button>
              </ListItem>
            </List>
          </Card>
        )}

        {canUpdateProjectDetails && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <ListLabel>
                  Edit {config.notebookNameCapitalized} details
                </ListLabel>
              </ListItem>
              <ListItem>
                <ListDescription>
                  Update {config.notebookNameCapitalized} title and short
                  description.
                </ListDescription>
              </ListItem>
              <ListItem>
                <EditProjectDetailsDialog />
              </ListItem>
            </List>
          </Card>
        )}

        {canUpdateProjectDetails && <ProjectQuickShareSetting />}

        {canAddProjectToTeam && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <ListLabel>Assign {config.notebookName} to a Team</ListLabel>
              </ListItem>
              <ListItem>
                <ListDescription>
                  Assign this {config.notebookName} to a different team. This
                  will change who can see and use it.
                </ListDescription>
              </ListItem>
              <ListItem>
                <AddProjectToTeamDialog projectId={projectId} />
              </ListItem>
            </List>
          </Card>
        )}

        {canCreateTemplateFromProject && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <ListLabel>
                  Create Template from this {config.notebookNameCapitalized}
                </ListLabel>
              </ListItem>
              <ListItem>
                <ListDescription>
                  Create a new template based on this {config.notebookName}
                  &apos;s design.
                </ListDescription>
              </ListItem>
              <ListItem>
                <CreateTemplateFromProjectDialog projectId={projectId} />
              </ListItem>
            </List>
          </Card>
        )}

        {canReadProjectMetadata && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <ListLabel>Download JSON</ListLabel>
                <ListDescription>
                  Download the {config.notebookName} design JSON file.
                </ListDescription>
              </ListItem>
              <ListItem>
                <Button disabled={isLoading}>
                  <a
                    href={`data:text/json;charset=utf-8,${encodeURIComponent(
                      JSON.stringify(data?.uiSpecification ?? {}, null, 2)
                    )}`}
                    download={`${projectId}.json`}
                  >
                    Download JSON
                  </a>
                </Button>
              </ListItem>
            </List>
          </Card>
        )}

        {canEditProject && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <ListLabel>
                  Replace {config.notebookNameCapitalized} JSON File
                </ListLabel>
                <ListDescription>
                  Upload a JSON design file to replace the existing{' '}
                  {config.notebookName} design.
                </ListDescription>
              </ListItem>
              <ListItem>
                <EditProjectDialog onSuccess={uploadProjectCallback} />
              </ListItem>
            </List>
          </Card>
        )}

        {config.developerMode && canGenerateTestRecords && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem>
                <ListLabel>Generate test records</ListLabel>
              </ListItem>
              <ListItem>
                <ListDescription>
                  Create random sample records for development and testing.
                  Available only when developer mode is enabled on the server.
                </ListDescription>
              </ListItem>
              <ListItem>
                <GenerateTestRecordsDialog disabled={isLoading} />
              </ListItem>
            </List>
          </Card>
        )}

        {canChangeProjectStatus && (
          <Card>
            <ProjectStatusDialog projectId={projectId} />
          </Card>
        )}

        {canChangeArchive && (
          <Card>
            <List className="flex flex-col gap-2 space-y-0">
              <ListItem className="flex flex-col items-start gap-2">
                <ListLabel className="block">
                  Archive {config.notebookNameCapitalized}
                </ListLabel>
                <ListDescription>
                  {projectIsClosed
                    ? `Archiving a ${config.notebookName} disables data collection, and removes it from active devices. Ensure all data is exported before archiving.`
                    : `To archive, you must close the ${config.notebookName} first`}
                </ListDescription>
                <ArchiveProjectDialog
                  projectId={projectId}
                  disabled={!projectIsClosed}
                />
              </ListItem>
            </List>
          </Card>
        )}
      </ActionsGrid>
      <DesignerDialog open={overlay.editorOpen} {...overlay.dialogProps} />
    </>
  );
};

export default ProjectActions;
