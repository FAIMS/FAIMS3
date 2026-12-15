// SPDX-License-Identifier: Apache-2.0
/**
 * Loads the teams a team picker offers, without downloading every team.
 *
 * GET /api/teams is paginated and accepts an optional `action` filter so both
 * global creators (unfiltered) and team-scoped creators (`action=CREATE_*_IN_TEAM`)
 * load matching teams page-by-page with server-side search.
 */
import type {User} from '@/context/auth-provider';
import {get} from '@/hooks/api-fetch';
import {useListSearch} from '@/hooks/paged-list';
import {useInfiniteTeams} from '@/hooks/queries';
import {
  resourceCanDo,
  type Action,
  type GetTeamByIdResponse,
} from '@faims3/data-model';
import {useQuery} from '@tanstack/react-query';
import {useMemo} from 'react';
import {
  getPossibleTeamsForAction,
  type TeamOption,
  type TeamPickerMore,
} from './template-team-field';

/**
 * Teams for a picker.
 *
 * @param action When set, asks `GET /api/teams?action=...` for only the teams
 *   where the user is authorised to perform `action`.
 * @param ensureTeamId A team to offer even when it is not on a loaded page,
 *   such as the resource's current owner, so it can be the default value.
 *
 * `teams` is never narrowed by the picker's search: callers derive defaults
 * from it. Search results are returned separately in `more.search.results`.
 */
export function useTeamOptions({
  user,
  action,
  ensureTeamId,
}: {
  user: User | null;
  action?: Action;
  ensureTeamId?: string;
}): {
  teams: TeamOption[];
  /** True until the options (and `ensureTeamId`) are ready to choose from. */
  isLoading: boolean;
  /** Paging state for the picker; absent when the options are complete. */
  more?: TeamPickerMore;
} {
  const list = useInfiniteTeams({user, action});

  const search = useListSearch();
  const typed = search.input.trim();
  const searching = typed !== '';
  // False while the text typed is ahead of the search requested.
  const searchSettled = search.q === typed;
  const matches = useInfiniteTeams({
    user,
    action,
    enabled: searching && search.q !== '',
    q: search.q || undefined,
  });
  const matchingTeams = useMemo(
    () =>
      matches.items.map(({_id, name, effectiveRoles}) => ({
        _id,
        name,
        effectiveRoles,
      })),
    [matches.items]
  );

  // Same key as `useGetTeam`, so team pages and pickers share one cache.
  const ensured = useQuery({
    queryKey: ['teams', ensureTeamId],
    queryFn: () =>
      get<GetTeamByIdResponse>(`/api/teams/${ensureTeamId}`, user),
    enabled: !!user && !!ensureTeamId,
    retry: false,
  });

  const ensuredTeam: TeamOption | null = useMemo(() => {
    const data = ensured.data;
    if (!data || data.archived) {
      return null;
    }
    if (
      action &&
      !resourceCanDo({effectiveRoles: data.effectiveRoles, action})
    ) {
      return null;
    }
    return {
      _id: data._id,
      name: data.name,
      effectiveRoles: data.effectiveRoles,
    };
  }, [ensured.data, action]);

  const teams = useMemo(() => {
    const loaded: TeamOption[] = list.items.map(
      ({_id, name, effectiveRoles}) => ({_id, name, effectiveRoles})
    );
    if (
      ensuredTeam &&
      !loaded.some(other => other._id === ensuredTeam._id)
    ) {
      return [ensuredTeam, ...loaded];
    }
    return loaded;
  }, [ensuredTeam, list.items]);

  const fetchedPending = Boolean(ensureTeamId) && ensured.isPending;

  return {
    teams,
    isLoading: list.isPending || fetchedPending,
    more: {
      paged: (list.data?.pages.length ?? 0) > 1 || list.hasNextPage,
      hasNextPage: searching
        ? searchSettled && matches.hasNextPage
        : list.hasNextPage,
      isFetchingNextPage: searching
        ? matches.isFetchingNextPage
        : list.isFetchingNextPage,
      fetchNextPage: () => void (searching ? matches : list).fetchNextPage(),
      search: {
        value: search.input,
        onChange: search.setInput,
        ...(searching
          ? {
              results: {
                teams: searchSettled ? matchingTeams : [],
                isPending: !searchSettled || matches.isPending,
                isError: searchSettled && matches.isError,
              },
            }
          : {}),
      },
    },
  };
}

/**
 * Teams the user may put a new resource in.
 *
 * A global creator may use any visible team (paged, with Get more). A
 * team-scoped creator requests `GET /api/teams?action=<createInTeamAction>`
 * so the server returns only eligible teams.
 */
export function usePossibleTeamsForAction({
  user,
  canCreateGlobally,
  createInTeamAction,
  ensureTeamId,
}: {
  user: User;
  canCreateGlobally: boolean;
  createInTeamAction:
    | Action.CREATE_TEMPLATE_IN_TEAM
    | Action.CREATE_PROJECT_IN_TEAM
    | Action.CREATE_MAP_ASSET_IN_TEAM;
  ensureTeamId?: string;
}) {
  const {teams, isLoading, more} = useTeamOptions({
    user,
    action: canCreateGlobally ? undefined : createInTeamAction,
    ensureTeamId,
  });
  const possibleTeams = useMemo(
    () =>
      getPossibleTeamsForAction({
        teams,
        canCreateGlobally,
        createInTeamAction,
      }),
    [teams, canCreateGlobally, createInTeamAction]
  );
  return {possibleTeams, isLoading, more};
}
