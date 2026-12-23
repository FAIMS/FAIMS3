// SPDX-License-Identifier: Apache-2.0
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('../appRouter', () => ({
  navigateToNotebookListIfViewingProject: vi.fn(),
}));

import {navigateToNotebookListIfViewingProject} from '../appRouter';
import {queryClient} from '../queryClient';
import {
  buildHydrateKeys,
  buildRecordAuditKey,
  PROJECT_SCOPED_PREFIXES,
  QUERY_KEY_PREFIX,
} from '../queryKeys';
import {
  cancelProjectQueries,
  handleRemoteProjectRemoved,
} from './remoteProjectRemoval';

const cachedKeys = () =>
  queryClient
    .getQueryCache()
    .getAll()
    .map(query => query.queryKey);

describe('remote project removal', () => {
  afterEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
  });

  it('removes every project-scoped query for the removed project', () => {
    for (const prefix of PROJECT_SCOPED_PREFIXES) {
      queryClient.setQueryData([prefix, 'removed', 'detail'], 'data');
    }

    cancelProjectQueries('removed');

    expect(cachedKeys()).toEqual([]);
  });

  it('removes hydration queries that carry user segments', () => {
    queryClient.setQueryData(
      [
        ...buildHydrateKeys({
          projectId: 'removed',
          recordId: 'record-1',
          revisionId: 'rev-1',
        }),
        'user',
        ['role'],
        {},
      ],
      'data'
    );

    cancelProjectQueries('removed');

    expect(cachedKeys()).toEqual([]);
  });

  it("keeps another project's queries and unscoped queries", () => {
    const otherProject = [QUERY_KEY_PREFIX.recordList, 'kept'];
    const unscoped = [QUERY_KEY_PREFIX.impersonationUsers, 'server', 'admin'];
    queryClient.setQueryData(otherProject, []);
    queryClient.setQueryData(unscoped, []);
    queryClient.setQueryData([QUERY_KEY_PREFIX.recordList, 'removed'], []);

    cancelProjectQueries('removed');

    expect(cachedKeys()).toEqual([otherProject, unscoped]);
  });

  it('sweeps the cache and leaves the removed notebook route', () => {
    queryClient.setQueryData(
      buildRecordAuditKey({
        projectId: 'removed',
        listingId: 'server',
        username: 'user',
      }),
      'data'
    );

    handleRemoteProjectRemoved('removed');

    expect(cachedKeys()).toEqual([]);
    expect(navigateToNotebookListIfViewingProject).toHaveBeenCalledWith(
      'removed'
    );
  });
});
