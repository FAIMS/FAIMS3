// SPDX-License-Identifier: Apache-2.0

import 'fake-indexeddb/auto';
import {renderHook, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {sampleNotebook} from '../test-notebook';
import {discardDraft, setDraft, type DesignerDraftKey} from './draftStorage';
import {
  useDesignerDraftHostStatus,
  useHasUnpublishedDesignerDraft,
} from './useHasUnpublishedDesignerDraft';

const key: DesignerDraftKey = {
  userId: 'user-1',
  resourceKind: 'projects',
  resourceId: 'proj-1',
};

const publishedHash = 'a'.repeat(64);

afterEach(async () => {
  localStorage.clear();
  await discardDraft(key);
});

describe('useHasUnpublishedDesignerDraft', () => {
  it('becomes true after a draft is stored and false after discard on refresh', async () => {
    const {result, rerender} = renderHook(
      ({refresh}: {refresh: number}) =>
        useHasUnpublishedDesignerDraft(key, refresh),
      {initialProps: {refresh: 0}}
    );
    await waitFor(() => expect(result.current).toBe(false));

    const edited = structuredClone(sampleNotebook);
    edited.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'Unpublished';
    await setDraft(key, {
      draft: edited,
      published: structuredClone(sampleNotebook),
      publishedHash,
    });
    rerender({refresh: 1});
    await waitFor(() => expect(result.current).toBe(true));

    await discardDraft(key);
    rerender({refresh: 2});
    await waitFor(() => expect(result.current).toBe(false));
  });

  it('updates when another tab writes the matching storage key', async () => {
    const {result} = renderHook(() => useHasUnpublishedDesignerDraft(key));
    await waitFor(() => expect(result.current).toBe(false));

    const edited = structuredClone(sampleNotebook);
    edited.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'From other tab';
    await setDraft(key, {
      draft: edited,
      published: structuredClone(sampleNotebook),
      publishedHash,
    });
    await waitFor(() => expect(result.current).toBe(true));
  });
});

describe('useDesignerDraftHostStatus', () => {
  it('marks unpublished drafts stale when the live hash has moved', async () => {
    const edited = structuredClone(sampleNotebook);
    edited.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'Old draft';
    await setDraft(key, {
      draft: edited,
      published: structuredClone(sampleNotebook),
      publishedHash: 'a'.repeat(64),
    });

    const {result, rerender} = renderHook(
      ({hash}: {hash: string}) =>
        useDesignerDraftHostStatus(key, {uiSpecHash: hash}),
      {initialProps: {hash: 'a'.repeat(64)}}
    );
    await waitFor(() =>
      expect(result.current).toEqual({unpublished: true, stale: false})
    );

    rerender({hash: 'b'.repeat(64)});
    await waitFor(() =>
      expect(result.current).toEqual({unpublished: true, stale: true})
    );
  });
});
