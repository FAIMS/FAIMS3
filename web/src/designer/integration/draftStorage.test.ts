// SPDX-License-Identifier: Apache-2.0

import 'fake-indexeddb/auto';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {sampleNotebook} from '../test-notebook';
import {
  designerDraftStorageKey,
  discardDraft,
  getDesignerDraftHostStatus,
  getDraft,
  hasUnpublishedDesignerDraft,
  isUnpublishedDraft,
  readLocalDraftBackup,
  setDraft,
  type DesignerDraftKey,
} from './draftStorage';

const key: DesignerDraftKey = {
  userId: 'user-1',
  resourceKind: 'projects',
  resourceId: 'proj-1',
};

const published = structuredClone(sampleNotebook);
const edited = structuredClone(sampleNotebook);
edited.uiSpec.fields['New-Text-Field']['component-parameters'].label =
  'Edited label';
const publishedHash = 'a'.repeat(64);

afterEach(async () => {
  localStorage.clear();
  await discardDraft(key);
  vi.restoreAllMocks();
});

describe('draftStorage', () => {
  it('migrates a legacy draft on first read and preserves its timestamp', async () => {
    const id = designerDraftStorageKey(key);
    const legacy = {
      version: 1,
      draft: edited,
      published,
      publishedHash,
      savedAt: 123,
    };
    localStorage.setItem(id, JSON.stringify(legacy));
    expect(await getDraft(key)).toEqual(legacy);
    expect(localStorage.getItem(id)).toBeNull();
    expect(await getDraft(key)).toEqual(legacy);
  });

  it('reads a legacy draft for download when migration fails', async () => {
    const id = designerDraftStorageKey(key);
    const legacy = {
      version: 1 as const,
      draft: edited,
      published,
      publishedHash,
      savedAt: 123,
    };
    localStorage.setItem(id, JSON.stringify(legacy));
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => {
      throw new DOMException('Out of space', 'QuotaExceededError');
    });
    await expect(getDraft(key)).rejects.toThrow('Out of space');
    expect(await readLocalDraftBackup(key)).toEqual(legacy);
    expect(localStorage.getItem(id)).toBe(JSON.stringify(legacy));
  });

  it('returns the newer readable copy when legacy and IndexedDB both exist', async () => {
    const id = designerDraftStorageKey(key);
    await setDraft(key, {draft: edited, published, publishedHash});
    const newer = {
      version: 1 as const,
      draft: edited,
      published,
      publishedHash,
      savedAt: Date.now() + 60_000,
    };
    localStorage.setItem(id, JSON.stringify(newer));
    expect((await readLocalDraftBackup(key))?.savedAt).toBe(newer.savedAt);
  });

  it('keeps the legacy copy when migration fails', async () => {
    const id = designerDraftStorageKey(key);
    const raw = JSON.stringify({
      version: 1,
      draft: edited,
      published,
      publishedHash,
      savedAt: 123,
    });
    localStorage.setItem(id, raw);
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => {
      throw new DOMException('Out of space', 'QuotaExceededError');
    });
    await expect(getDraft(key)).rejects.toThrow('Out of space');
    expect(localStorage.getItem(id)).toBe(raw);
  });

  it('saves a draft larger than localStorage without writing to it', async () => {
    const large = structuredClone(edited);
    large.uiSpec.fields['New-Text-Field']['component-parameters'].label =
      'x'.repeat(6 * 1024 * 1024);
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    expect(
      await setDraft(key, {draft: large, published, publishedHash})
    ).toEqual({ok: true});
    expect((await getDraft(key))?.draft).toEqual(large);
    expect(spy).not.toHaveBeenCalled();
  });

  it('round-trips a draft and published snapshot', async () => {
    const result = await setDraft(key, {
      draft: edited,
      published,
      publishedHash,
    });
    expect(result).toEqual({ok: true});
    const stored = await getDraft(key);
    expect(
      stored?.draft.uiSpec.fields['New-Text-Field']['component-parameters']
        .label
    ).toBe('Edited label');
    expect(
      stored?.published.uiSpec.fields['New-Text-Field']['component-parameters']
        .label
    ).toBe('Location Description');
  });

  it('isolates keys by user, resource kind, and resource id', async () => {
    await setDraft(key, {draft: edited, published, publishedHash});
    expect(await getDraft({...key, userId: 'user-2'})).toBeUndefined();
    expect(await getDraft({...key, resourceKind: 'templates'})).toBeUndefined();
    expect(await getDraft({...key, resourceId: 'proj-2'})).toBeUndefined();
    expect(await getDraft(key)).toBeDefined();
    expect(designerDraftStorageKey(key)).not.toBe(
      designerDraftStorageKey({...key, userId: 'user-2'})
    );
  });

  it('discard deletes the storage key', async () => {
    await setDraft(key, {draft: edited, published, publishedHash});
    await discardDraft(key);
    expect(await getDraft(key)).toBeUndefined();
    expect(localStorage.getItem(designerDraftStorageKey(key))).toBeNull();
  });

  it('compare-to-published is true after an edit and false after aligning', () => {
    expect(isUnpublishedDraft(published, published)).toBe(false);
    expect(isUnpublishedDraft(edited, published)).toBe(true);
    expect(isUnpublishedDraft(edited, edited)).toBe(false);
  });

  it('hasUnpublishedDesignerDraft is true only for a stored unpublished draft', async () => {
    expect(await hasUnpublishedDesignerDraft(key)).toBe(false);
    await setDraft(key, {draft: edited, published, publishedHash});
    expect(await hasUnpublishedDesignerDraft(key)).toBe(true);
    await setDraft(key, {draft: published, published, publishedHash});
    expect(await hasUnpublishedDesignerDraft(key)).toBe(false);
  });

  it('ignores a stored record that has no publishedHash', async () => {
    localStorage.setItem(
      designerDraftStorageKey(key),
      JSON.stringify({
        version: 1,
        draft: edited,
        published,
        savedAt: Date.now(),
      })
    );
    expect(await getDraft(key)).toBeUndefined();
  });

  it('marks a draft stale when the live uiSpec hash has moved', async () => {
    await setDraft(key, {
      draft: edited,
      published,
      publishedHash,
    });
    expect(
      (await getDesignerDraftHostStatus(key, {uiSpecHash: 'a'.repeat(64)}))
        .stale
    ).toBe(false);
    expect(
      (await getDesignerDraftHostStatus(key, {uiSpecHash: 'b'.repeat(64)}))
        .stale
    ).toBe(true);
  });

  it('surfaces a mocked quota put failure instead of swallowing it', async () => {
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException(
        'The quota has been exceeded.',
        'QuotaExceededError'
      );
    });
    const result = await setDraft(key, {
      draft: edited,
      published,
      publishedHash,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/full|quota/i);
    }
    expect(await getDraft(key)).toBeUndefined();
  });
});
