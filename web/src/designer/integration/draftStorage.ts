// SPDX-License-Identifier: Apache-2.0

/**
 * @file Origin-private designer draft storage keyed by user, resource kind, and id.
 */

import {stableStringify} from '@faims3/data-model';
import {openDB, type DBSchema, type IDBPDatabase} from 'idb';
import type {Notebook} from '../state/initial';

/** Host resource collection used in draft keys and React Query cache keys. */
export type DesignerResourceKind = 'projects' | 'templates';

/** Identity that must be unique per signed-in user and resource. */
export type DesignerDraftKey = {
  userId: string;
  resourceKind: DesignerResourceKind;
  resourceId: string;
};

/** Success means the IndexedDB transaction has committed. */
export type DraftWriteResult = {ok: true} | {ok: false; error: string};

/** Persisted working copy plus the last successfully published snapshot. */
export type DesignerDraftRecord = {
  version: 1;
  draft: Notebook;
  published: Notebook;
  savedAt: number;
  /** `uiSpecProperties.hash` of the live design this draft was based on. */
  publishedHash: string;
};

const DRAFT_RECORD_VERSION = 1;
/** IndexedDB database name and cross-tab BroadcastChannel for designer drafts. */
export const DRAFT_CHANNEL = 'faims3-designer-drafts';

interface DraftDatabase extends DBSchema {
  drafts: {key: string; value: DesignerDraftRecord};
}

let connection: Promise<IDBPDatabase<DraftDatabase>> | undefined;

/**
 * Share one IndexedDB connection across draft operations. A failed open or
 * closed connection clears the cache so the next operation can retry.
 */
function database() {
  return (connection ??= openDB<DraftDatabase>(DRAFT_CHANNEL, 1, {
    /** Create the draft store when the database is first opened. */
    upgrade(db) {
      db.createObjectStore('drafts');
    },
    /** Release this tab's connection so another tab can upgrade the database. */
    blocking(_old, _next, event) {
      (event.target as IDBDatabase).close();
      connection = undefined;
    },
    /** Forget a connection unexpectedly closed by the browser. */
    terminated() {
      connection = undefined;
    },
  }).catch(error => {
    connection = undefined;
    throw error;
  }));
}

/**
 * Shared IndexedDB and legacy localStorage key. Encodes each segment so user ids
 * and resource ids cannot collide across `:` or other reserved characters.
 */
export function designerDraftStorageKey(key: DesignerDraftKey): string {
  return [
    'faims3',
    'designer-draft',
    `v${DRAFT_RECORD_VERSION}`,
    encodeURIComponent(key.userId),
    encodeURIComponent(key.resourceKind),
    encodeURIComponent(key.resourceId),
  ].join(':');
}

export {stableStringify};

/**
 * True when the draft export is not deep-equal to the last published snapshot.
 */
export function isUnpublishedDraft(
  draft: unknown,
  published: unknown
): boolean {
  return stableStringify(draft) !== stableStringify(published);
}

function defaultStorage(): Storage | undefined {
  try {
    if (typeof localStorage === 'undefined') {
      return undefined;
    }
    return localStorage;
  } catch {
    return undefined;
  }
}

function isQuotaError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return (
      error.name === 'QuotaExceededError' ||
      error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      error.code === 22
    );
  }
  return false;
}

function writeErrorMessage(error: unknown): string {
  if (isQuotaError(error)) {
    return 'Browser storage is full; the local draft could not be saved.';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'The local draft could not be saved.';
}

function isDraftRecord(value: unknown): value is DesignerDraftRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Partial<DesignerDraftRecord>;
  return (
    record.version === DRAFT_RECORD_VERSION &&
    typeof record.draft === 'object' &&
    record.draft !== null &&
    typeof record.published === 'object' &&
    record.published !== null &&
    typeof record.publishedHash === 'string' &&
    record.publishedHash.length > 0
  );
}

/**
 * Read a stored draft for this user and resource, or `undefined` if missing.
 * Migrate on first access. Check and insert in one transaction so another
 * tab's newer IndexedDB draft always wins. Never remove an uncommitted copy.
 */
export async function getDraft(
  key: DesignerDraftKey
): Promise<DesignerDraftRecord | undefined> {
  const db = await database();
  const id = designerDraftStorageKey(key);
  let legacy: unknown;
  try {
    const raw = defaultStorage()?.getItem(id);
    if (raw) legacy = JSON.parse(raw);
  } catch {
    // Invalid or inaccessible legacy storage must not prevent IndexedDB reads.
  }
  if (!isDraftRecord(legacy)) {
    const record = await db.get('drafts', id);
    return isDraftRecord(record) ? record : undefined;
  }
  const tx = db.transaction('drafts', 'readwrite');
  const [record] = await Promise.all([
    tx.store.get(id).then(async stored => {
      if (stored) return stored;
      // A discard may have committed while this transaction was queued.
      if (!defaultStorage()?.getItem(id)) return undefined;
      await tx.store.add(legacy, id);
      return legacy;
    }),
    tx.done,
  ]);
  removeLegacy(id);
  return record;
}

/**
 * Read a draft for download without writing or deleting. Used when {@link getDraft}
 * fails, so a legacy copy or an existing IndexedDB record can still be saved as a file.
 * When both are readable, the newer `savedAt` is returned.
 */
export async function readLocalDraftBackup(
  key: DesignerDraftKey
): Promise<DesignerDraftRecord | undefined> {
  const id = designerDraftStorageKey(key);
  let legacy: DesignerDraftRecord | undefined;
  try {
    const raw = defaultStorage()?.getItem(id);
    const parsed = raw ? JSON.parse(raw) : undefined;
    if (isDraftRecord(parsed)) legacy = parsed;
  } catch {
    // Unreadable legacy storage still leaves IndexedDB as a backup source.
  }
  let stored: DesignerDraftRecord | undefined;
  try {
    const record = await (await database()).get('drafts', id);
    if (isDraftRecord(record)) stored = record;
  } catch {
    // IndexedDB may be the reason the normal read failed.
  }
  if (legacy && stored) {
    return savedAt(legacy) >= savedAt(stored) ? legacy : stored;
  }
  return stored ?? legacy;
}

function savedAt(record: DesignerDraftRecord): number {
  return typeof record.savedAt === 'number' ? record.savedAt : 0;
}

/**
 * True when this user and resource have a stored draft that differs from the
 * last published snapshot.
 */
export async function hasUnpublishedDesignerDraft(
  key: DesignerDraftKey
): Promise<boolean> {
  return (await getDesignerDraftHostStatus(key)).unpublished;
}

/** Live design hash used to detect a draft based on an older published design. */
export type DesignerLiveDesignRef = {
  uiSpecHash?: string;
};

/**
 * True when the stored last-published hash is not the current live design.
 */
export function isStoredDraftStaleVsLive(
  stored: DesignerDraftRecord,
  live?: DesignerLiveDesignRef
): boolean {
  if (!live?.uiSpecHash) {
    return false;
  }
  return stored.publishedHash !== live.uiSpecHash;
}

/** Unpublished local draft, and whether the live design has moved since. */
export type DesignerDraftHostStatus = {
  unpublished: boolean;
  stale: boolean;
};

/** Read unpublished/stale status for this user and resource. */
export async function getDesignerDraftHostStatus(
  key: DesignerDraftKey,
  live?: DesignerLiveDesignRef
): Promise<DesignerDraftHostStatus> {
  const stored = await getDraft(key);
  if (!stored || !isUnpublishedDraft(stored.draft, stored.published)) {
    return {unpublished: false, stale: false};
  }
  return {
    unpublished: true,
    stale: isStoredDraftStaleVsLive(stored, live),
  };
}

/** Remove the legacy localStorage copy after the IndexedDB transaction commits. */
function removeLegacy(id: string) {
  try {
    defaultStorage()?.removeItem(id);
  } catch {
    // IndexedDB is authoritative once committed.
  }
}

/**
 * Save the record, or delete the draft when no record is supplied.
 * Notify listeners only after commit and return any storage failure to the caller.
 */
async function writeDraft(
  key: DesignerDraftKey,
  record?: DesignerDraftRecord
): Promise<DraftWriteResult> {
  const id = designerDraftStorageKey(key);
  try {
    const db = await database();
    if (record) await db.put('drafts', record, id);
    else await db.delete('drafts', id);
  } catch (error) {
    return {ok: false, error: writeErrorMessage(error)};
  }
  removeLegacy(id);
  try {
    const channel = new BroadcastChannel(DRAFT_CHANNEL);
    channel.postMessage(id);
    channel.close();
  } catch {
    // Hosts also refresh on editor close if messaging is unavailable.
  }
  return {ok: true};
}

/** Save a timestamped working copy alongside its last published snapshot and hash. */
export function setDraft(
  key: DesignerDraftKey,
  record: {draft: Notebook; published: Notebook; publishedHash: string}
): Promise<DraftWriteResult> {
  return writeDraft(key, {
    version: DRAFT_RECORD_VERSION,
    draft: record.draft,
    published: record.published,
    savedAt: Date.now(),
    publishedHash: record.publishedHash,
  });
}

/**
 * Remove the stored draft for this user and resource.
 */
export function discardDraft(key: DesignerDraftKey): Promise<DraftWriteResult> {
  return writeDraft(key);
}
