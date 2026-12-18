// SPDX-License-Identifier: Apache-2.0

import {useEffect, useState} from 'react';
import {
  DRAFT_CHANNEL,
  designerDraftStorageKey,
  getDesignerDraftHostStatus,
  type DesignerDraftHostStatus,
  type DesignerDraftKey,
  type DesignerLiveDesignRef,
} from './draftStorage';

/**
 * Unpublished / stale-vs-live status for the Actions-tab editor card.
 * Re-reads when `refreshToken` changes and when another tab writes the key.
 */
export function useDesignerDraftHostStatus(
  key: DesignerDraftKey,
  live?: DesignerLiveDesignRef,
  refreshToken?: unknown
): DesignerDraftHostStatus {
  const [status, setStatus] = useState({unpublished: false, stale: false});

  useEffect(() => {
    let generation = 0;
    /** Ignore results superseded by a newer lookup or effect cleanup. */
    const read = async () => {
      const current = ++generation;
      const next = await getDesignerDraftHostStatus(key, live).catch(() => ({
        unpublished: false,
        stale: false,
      }));
      if (current === generation) setStatus(next);
    };
    read();
    const channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(DRAFT_CHANNEL)
        : undefined;
    channel?.addEventListener('message', event => {
      if (event.data === designerDraftStorageKey(key)) read();
    });
    return () => {
      generation++;
      channel?.close();
    };
  }, [
    key.resourceId,
    key.resourceKind,
    key.userId,
    live?.uiSpecHash,
    refreshToken,
  ]);

  return status;
}

/**
 * Whether this user and resource have an unpublished local draft.
 */
export function useHasUnpublishedDesignerDraft(
  key: DesignerDraftKey,
  refreshToken?: unknown
): boolean {
  return useDesignerDraftHostStatus(key, undefined, refreshToken).unpublished;
}
