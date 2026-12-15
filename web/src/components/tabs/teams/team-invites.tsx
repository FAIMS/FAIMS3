// SPDX-License-Identifier: Apache-2.0
import {DataTable} from '@/components/data-table/data-table';
import {CreateTeamInvite} from '@/components/dialogs/teams/create-team-invite';
import {useGetTeamInviteColumns} from '@/components/tables/team-invites';
import {config} from '@/constants';
import {useIsAuthorisedTo, useRequiredUser} from '@/hooks/auth-hooks';
import {useGetTeam, usePagedTeamInvites} from '@/hooks/queries';
import {removeInviteForTeam} from '@/hooks/teams-hooks';
import {Action} from '@faims3/data-model';

/**
 * ProjectInvites component renders a table of invites for a project.
 * It displays the project name, email, and role for each invite.
 *
 * @param {string} projectId - The unique identifier of the project.
 * @returns {JSX.Element} The rendered ProjectInvites component.
 */
const TeamInvites = ({teamId}: {teamId: string}) => {
  const user = useRequiredUser();

  const {invites, tableLoading, pageSize, serverPagination} =
    usePagedTeamInvites({
      user,
      teamId,
      redirect: `${config.webUrl}/teams/${teamId}`,
    });
  const {data: team} = useGetTeam({user, teamId});
  const archived = team?.archived === true;

  const columns = useGetTeamInviteColumns({
    teamId,
    deleteInviteHandler: async inviteId => {
      return await removeInviteForTeam({teamId, inviteId, user});
    },
  });

  // can we create team invites?
  const canInviteMemberToTeam = useIsAuthorisedTo({
    action: Action.CREATE_MEMBER_TEAM_INVITE,
    effectiveRoles: team?.effectiveRoles,
  });
  const canInviteManagerToTeam = useIsAuthorisedTo({
    action: Action.CREATE_MANAGER_TEAM_INVITE,
    effectiveRoles: team?.effectiveRoles,
  });
  const canInviteAdminToTeam = useIsAuthorisedTo({
    action: Action.CREATE_ADMIN_TEAM_INVITE,
    effectiveRoles: team?.effectiveRoles,
  });

  const canAddSomeUser =
    canInviteAdminToTeam || canInviteManagerToTeam || canInviteMemberToTeam;

  return (
    <DataTable
      columns={columns}
      data={invites}
      loading={tableLoading}
      defaultRowsPerPage={pageSize}
      serverPagination={serverPagination}
      button={
        canAddSomeUser && !archived && <CreateTeamInvite teamId={teamId} />
      }
    />
  );
};

export default TeamInvites;
