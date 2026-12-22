// SPDX-License-Identifier: Apache-2.0
import {PostCreateNotebookResponse} from '@faims3/data-model';
import {
  QueryClient,
  QueryFunctionContext,
  useMutation,
  UseMutationOptions,
  useQuery,
} from '@tanstack/react-query';
import {buildRecordAuditKey} from '../../queryKeys';
import {createNotebookFromTemplate} from '../apiOperations/notebooks';
import {tryLocalGetDataDb} from '../database';
import {checkAllRequired} from '../helpers';
import {RecordStatus, validateSyncStatus} from '../recordAudit';
export interface UseCreateNotebookFromTemplateProps {
  // Template to create notebook from
  templateId?: string;
  // Name of the project
  name?: string;
  // Root survey description (required by API; not taken from template)
  description?: string;
  // Listing to create in
  listingId: string;
  // Username we are working in
  username: string;
  // Other options to pass through to react query mutation
  options?: UseMutationOptions<PostCreateNotebookResponse>;
}
export const useCreateNotebookFromTemplate = (
  props: UseCreateNotebookFromTemplateProps
) => {
  /**
    Hook: useCreateNotebookFromTemplate

    Mutation manager to create a new notebook from existing template.

    Only returns a mutation if values are provided
  */

  // do we have all required values?
  const requiredValues = checkAllRequired([props.templateId, props.name]);

  // Always provide the mutation even if not returned
  const mutation = useMutation<PostCreateNotebookResponse>({
    mutationFn: async () => {
      return await createNotebookFromTemplate({
        templateId: props.templateId!,
        username: props.username,
        name: props.name!,
        description: props.description!,
        listingId: props.listingId,
      });
    },
    ...(props.options ?? {}),
  });

  // If not ready, do not expose the mutation operation
  if (!requiredValues) {
    return {ready: false};
  }

  return {
    ready: true,
    mutation,
  };
};

/**
 * Query hook to get the sync status of a set of records
 * from a project
 */
export const useRecordAudit = ({
  projectId,
  listingId,
  username,
  enabled = true,
}: {
  projectId: string;
  listingId: string;
  username: string | undefined;
  enabled?: boolean;
}) => {
  const N = 2; // refetch time in minutes - maybe configure in env?
  const queryKey = buildRecordAuditKey({projectId, listingId, username});
  const hasLocalDb = !!tryLocalGetDataDb(projectId);
  return useQuery({
    queryKey,
    enabled: enabled && hasLocalDb && !!username,
    queryFn: async (context: QueryFunctionContext) => {
      const currentStatus: RecordStatus | undefined =
        context.client.getQueryData(queryKey);
      return await validateSyncStatus({
        projectId,
        listingId,
        username,
        currentStatus,
      });
    },
    // always try even if we're offline
    networkMode: 'always',
    // refetch every N minutes
    refetchInterval: N * 60000,
  });
};

/**
 * Invalidate the record audit cache to force a re-fetch
 * of the record audit status.
 * Pass a QueryClient from `useQueryClient()` at the call site.
 * TODO find where to call this when we save a record
 */
export const invalidateRecordAudit = ({
  queryClient,
  projectId,
  listingId,
  username,
}: {
  queryClient: QueryClient;
  projectId: string;
  listingId: string;
  username: string;
}) => {
  const queryKey = buildRecordAuditKey({projectId, listingId, username});
  return queryClient.invalidateQueries({queryKey});
};
