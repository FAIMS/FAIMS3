// SPDX-License-Identifier: Apache-2.0
import {attachmentSaveTrace} from '../logging';
import {isEqualFAIMS} from '../datamodel';
import {DatabaseInterface} from '../types';
import {
  CompiledNotebookUiSpec,
  fieldIdsForViewset,
  getHridFieldMap,
  HridFieldMap,
  relatedRecordSelectorComponentParamsSchema,
  RELATED_RECORD_SELECTOR,
} from '../uiSpecification';
import {differenceSets, randomUuid} from '../utils';
import {
  DerivedCoreReads,
  DerivedFormReads,
  DerivedHydratedReads,
  DerivedReadCache,
  DerivedReadEngine,
} from './derivedRead';
import * as Exceptions from './exceptions';
import {
  AvpDBDocument,
  AvpUpdateMode,
  DataDocument,
  ExistingAttachmentDBDocument,
  existingAttachmentDocumentSchema,
  ExistingAvpDBDocument,
  existingAvpDocumentSchema,
  ExistingPouchDocument,
  ExistingRecordDBDocument,
  existingRecordDocumentSchema,
  ExistingRevisionDBDocument,
  existingRevisionDocumentSchema,
  FormDataEntry,
  FormRelationship,
  FormUpdateData,
  HydratedDataField,
  HydratedListHydrationError,
  HydratedListRecord,
  HydratedListRecordResult,
  HydratedRecord,
  HydratedRecordQueryResult,
  HydratedRevisionDocument,
  HydrationResult,
  InitialFormData,
  MinimalRecordMetadata,
  MinimalRecordMetadataResult,
  MinimalRevisionMetadata,
  MinimalRevisionMetadataInternal,
  NewAvpDBDocument,
  newAvpDocumentSchema,
  NewFormRecord,
  newFormRecordSchema,
  NewPendingAttachmentDBDocument,
  NewPouchDocument,
  NewRecordDBDocument,
  newRecordDocumentSchema,
  NewRevisionDBDocument,
  newRevisionDocumentSchema,
  pendingAttachmentDocumentSchema,
  RecordDBDocument,
  recordDocumentSchema,
  RecordQueryResult,
  RecordSearchResult,
  revisionHistoryEntry,
  RevisionHistoryEntry,
  RevisionMetadataQueryResult,
  TimestampBumpOptions,
  toMinimalRevisionMetadata,
  RelatedRecordFieldAvpEntry,
  RelatedRecordFieldAvpValue,
} from './types';
import {
  normalizeRelationshipInstances,
  readRelatedLinks,
  relatedLinkParts,
  toDbRelationshipInstances,
  withRelatedEdge,
  withRelatedLink,
} from './utils';
import {childAclFields, recordAclFields} from '../data_storage/dataDB/acl';
import {
  hasUpdatedTimeFilter,
  queryRecordIdsByUpdated,
} from '../data_storage/updatedTimeFilter';
import {resolveComputedValues} from '../derivedFields/resolveComputedValues';

// =======
// HELPERS
// =======

/** ISO-8601 UTC timestamp for `created` / `updatedAt` writes. */
function getCurrentTimestamp(): string {
  return new Date().toISOString();
}

/**
 * Generate a unique Record ID with the 'rec-' prefix
 *
 * @returns A new UUID-based record ID
 */
export function generateRecordID(): string {
  return 'rec-' + randomUuid();
}

/**
 * Generate a unique revision ID with the 'frev-' prefix
 *
 * @returns A new UUID-based revision ID
 */
export function generateRevisionID(): string {
  return 'frev-' + randomUuid();
}

/**
 * Generate a unique AVP (Attribute-Value-Pair) ID with the 'avp-' prefix
 *
 * @returns A new UUID-based AVP ID
 */
export function generateAvpID(): string {
  return 'avp-' + randomUuid();
}

/**
 * Generate a unique attachment ID with the 'att-' prefix
 *
 * @returns A new UUID-based Attachment ID
 */
export function generateAttID(): string {
  return 'att-' + randomUuid();
}

/**
 * Apply `mapFn` to each field of a hydrated data map, preserving keys.
 *
 * @param data - Hydrated field map
 * @param mapFn - Transform for each field
 * @returns A new object with the same keys
 */
export function dataMap<T>({
  data,
  mapFn,
}: {
  data: Record<string, HydratedDataField>;
  mapFn: (data: HydratedDataField) => T;
}): Record<string, T> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, mapFn(value)])
  );
}

/** Split `items` into contiguous chunks of at most `size`. */
function chunkArray<T>(items: T[], size: number): T[][] {
  if (size < 1) return [items];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Run `mapper` over `items` with at most `concurrency` promises in flight.
 * Result order matches input order.
 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = Array.from({length: items.length});
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(items[index], index);
    }
  };
  await Promise.all(
    Array.from({length: Math.min(concurrency, items.length)}, () => worker())
  );
  return results;
}

/**
 * Map a {@link HydratedRecord} into {@link InitialFormData} — the payload
 * used to load a form (`data[field]` is `{data, annotation, attachments}`).
 */
function initialFormDataFromHydrated(
  hydrated: HydratedRecord
): InitialFormData {
  return {
    revisionId: hydrated.revision._id,
    formId: hydrated.record.formId,
    data: dataMap({
      data: hydrated.data,
      mapFn: d => ({
        annotation: d.annotations,
        attachments: d.faimsAttachments,
        data: d.data,
      }),
    }),
    // Additional context
    context: {
      record: hydrated.record,
      revision: hydrated.revision,
      hrid: hydrated.hrid,
    },
  };
}

/**
 * Build revision-history entries by diffing each revision's AVP map against
 * its parents. Unchanged fields reuse the parent's AVP id. Does not touch
 * the database.
 */
function revisionHistoryEntriesFromDocs(
  revisions: ExistingRevisionDBDocument[]
): RevisionHistoryEntry[] {
  const revisionsById = new Map(revisions.map(rev => [rev._id, rev]));
  const history = revisions.map((revision): RevisionHistoryEntry => {
    return {
      revisionId: revision._id,
      created: revision.created,
      createdBy: revision.created_by,
      deleted: revision.deleted,
      changedFields:
        revision.parents.length === 0
          ? {root: Object.keys(revision.avps).sort()}
          : Object.fromEntries(
              revision.parents.map(parentId => {
                const parent = revisionsById.get(parentId);
                const parentAvps = parent?.avps ?? {};

                const changed = new Set<string>();
                for (const [field, avpId] of Object.entries(revision.avps)) {
                  if (parentAvps[field] !== avpId) {
                    changed.add(field);
                  }
                }
                for (const field of Object.keys(parentAvps)) {
                  if (!(field in revision.avps)) {
                    changed.add(field);
                  }
                }
                return [parentId, Array.from(changed).sort()];
              })
            ),
    };
  });
  return revisionHistoryEntry.array().parse(history);
}

// =========
// CONSTANTS
// =========

/** Default when resolving multiple heads ({@link ConflictBehaviour}). */
const DEFAULT_CONFLICT_BEHAVIOUR = 'pickFirst';
/** Field `type` when the UI spec has no `type-returned` for that field. */
export const UNKNOWN_TYPE_FALLBACK = '??:??';

/** Parent or link hops a read resolves computed values across; records
 * further out contribute their stored values. */
const MAX_DERIVED_DEPTH = 10;
/** CouchDB `allDocs({keys})` batch size — keeps the keys body modest. */
const ALL_DOCS_KEY_CHUNK = 200;
/** In-flight `allDocs` chunks. Node's per-host socket pool is small (~15). */
const ALL_DOCS_CHUNK_CONCURRENCY = 4;

// ============================================================================
// Configuration Schemas and Types
// ============================================================================

type AvpStrategy =
  | 'reuse_current' // Use existing AVP from current revision
  | 'reuse_parent' // Use AVP from parent revision (revert case)
  | 'create_new' // Create a brand new AVP
  | 'update_inplace'; // Update existing AVP in-place

/**
 * Couch data DB plus the compiled notebook UI spec for this project.
 */
export interface DataEngineConfig {
  /** Pouch/Couch interface for the project data database. */
  dataDb: DatabaseInterface<DataDocument>;
  /** Compiled UI spec (HRID fields, field types, …). */
  uiSpec: CompiledNotebookUiSpec;
}

/**
 * How to choose a head when a record has more than one.
 * - `'throw'` — raise a conflict error
 * - `'pickFirst'` / `'pickLast'` — use `heads[0]` or the last head
 */
export type ConflictBehaviour = 'throw' | 'pickFirst' | 'pickLast';

/** Options for {@link HydratedOperations.getHydratedRecord}. */
export interface HydratedRecordConfig {
  conflictBehaviour: ConflictBehaviour;
}

// ===========
// DataEngine
// ===========

/**
 * Unified data engine providing typed API for all database operations. Includes
 * embedded Core, Hydrated, and Form submodules for different access patterns.
 */
export class DataEngine implements DerivedReadEngine {
  // The PouchDB interface
  public readonly db: DatabaseInterface;

  /**
   * Core database operations - direct CRUD on typed documents
   */
  public readonly core: CoreOperations;

  /**
   * Hydrated record operations - fetch records with all relationships loaded
   */
  public readonly hydrated: HydratedOperations;

  /**
   * Form record operations - high-level create/update from form data
   */
  public readonly form: FormOperations;

  /**
   * UI Specification
   * NOTE: Currently unused, but placeholder for future where we may validate.
   */
  public readonly uiSpec: CompiledNotebookUiSpec;

  /**
   * Query operations - optimised bulk data retrieval using views
   */
  public readonly query: QueryOperations;

  /**
   * Create a new DataEngine instance and wire Core, Hydrated, Query, and Form
   * submodules against the same data DB.
   *
   * @param config - Project data DB and compiled UI spec
   */
  constructor(config: DataEngineConfig) {
    this.db = config.dataDb;
    this.uiSpec = config.uiSpec;
    this.core = new CoreOperations(this.db);
    this.hydrated = new HydratedOperations(this.core, this.uiSpec);
    this.query = new QueryOperations(this.db);
    this.form = new FormOperations(
      this.core,
      this.hydrated,
      this.query,
      this.uiSpec
    );
  }

  /**
   * Soft-delete a record by appending a new head revision with `deleted` set.
   * Field data and relationship are copied from `baseRevisionId`.
   *
   * @param recordId - Record to delete
   * @param baseRevisionId - Head to fork the deleted revision from
   * @param userId - Marked as creator of the deleted revision
   * @returns The new head revision id
   */
  async deleteRecord({
    recordId,
    baseRevisionId,
    userId,
  }: {
    recordId: string;
    baseRevisionId: string;
    userId: string;
  }): Promise<string> {
    return this.form.deleteRecord({recordId, baseRevisionId, userId});
  }
}

// ============================================================================
// Core Operations - Direct Database CRUD
// ============================================================================

/**
 * Core database operations providing type-safe CRUD for all document types.
 * This is the lowest-level API for direct database access.
 */
export class CoreOperations implements DerivedCoreReads {
  public readonly db: DatabaseInterface;

  constructor(db: DatabaseInterface) {
    this.db = db;
  }

  // ============================================================================
  // Generic Helper Methods
  // ============================================================================

  /**
   * Generic get operation with type checking and validation
   *
   * @param id - The document ID to retrieve
   * @param validator - Parse/validate the raw document (typically a Zod `.parse`)
   * @returns The validated document with `_rev`
   * @throws DocumentNotFoundError if document doesn't exist
   * @throws DocumentValidationError if the document fails `validator`
   */
  private async getDocumentOfType<T>(
    id: string,
    validator: (doc: unknown) => T
  ): Promise<T> {
    // Fetch doc
    let doc;
    try {
      doc = await this.db.get(id);
    } catch (err: any) {
      if (err.status === 404) {
        throw new Exceptions.DocumentNotFoundError(id);
      }
      throw err;
    }
    // Validate doc
    try {
      return validator(doc);
    } catch (e) {
      throw new Exceptions.DocumentValidationError({
        recordId: id,
        doc,
        validationErr: e,
        operation: 'get (core.getDocumentOfType)',
      });
    }
  }

  /**
   * Generic create operation with validation
   *
   * @param doc - The document to create (without `_rev`)
   * @param validator - Parse/validate before write (typically a Zod `.parse`)
   * @returns The created document with `_rev`
   * @throws DocumentValidationError if `doc` fails `validator`
   * @throws Error if the put is not `ok`
   */
  private async createDocument<T extends NewPouchDocument>(
    doc: T,
    validator: (doc: T) => T
  ): Promise<T & {_rev: string}> {
    let validated: T;

    // Validate doc
    try {
      validated = validator(doc);
    } catch (e) {
      throw new Exceptions.DocumentValidationError({
        recordId: doc._id,
        doc,
        validationErr: e,
        operation: 'create (core.createDocument)',
      });
    }

    const response = await this.db.put(validated);

    if (!response.ok) {
      throw new Error(`Failed to create document: ${response}`);
    }

    return {
      ...validated,
      _rev: response.rev,
    };
  }

  /**
   * Generic update operation with validation and automatic conflict resolution
   *
   * @param doc - The document to update, must include _id and _rev
   * @param config - The document type configuration for validation
   * @param writeOnClash - If true, resolves conflicts by retrying with the latest _rev.
   *                       If false, returns undefined when a conflict is detected.
   *                       Default: true
   * @param maxRetries - Maximum number of retry attempts when conflicts occur.
   *                     Only applies when writeOnClash is true.
   *                     Default: 5
   * @returns The updated document with new _rev, or undefined if conflict occurs and writeOnClash is false
   * @throws Error if update fails (non-conflict error or max retries exceeded)
   */
  private async updateDocument<T extends ExistingPouchDocument>(
    doc: T,
    validator: (doc: T) => T,
    writeOnClash = true,
    maxRetries = 5
  ): Promise<T | undefined> {
    let validated: T;

    // Validate doc
    try {
      validated = validator(doc);
    } catch (e) {
      throw new Exceptions.DocumentValidationError({
        recordId: doc._id,
        doc,
        validationErr: e,
        operation: 'update (core.updateDocument)',
      });
    }

    // Try to put directly - if no clash, succeeds immediately
    try {
      const response = await this.db.put(validated);
      if (!response.ok) {
        throw new Error(
          `Failed to update document with id ${validated._id}: ${response}`
        );
      }
      return {
        ...validated,
        _rev: response.rev,
      };
    } catch (err: any) {
      // If 409 - that's a conflict - handle based on writeOnClash setting
      if (err.status === 409) {
        if (writeOnClash) {
          // Retry logic: fetch latest _rev and attempt write again
          let attempts = 0;
          while (attempts < maxRetries) {
            try {
              const existingRecord = await this.db.get<T>(doc._id);
              // Update _rev with latest version, revalidate, and retry the write
              const updatedDoc = validator({
                ...validated,
                _rev: existingRecord._rev,
              });
              const response = await this.db.put(updatedDoc);
              if (!response.ok) {
                throw new Error(
                  `Failed to update document with id ${updatedDoc._id}: ${response}`
                );
              }
              return {
                ...updatedDoc,
                _rev: response.rev,
              };
            } catch (retryErr: any) {
              attempts++;
              // If it's another 409 and we haven't hit max retries, continue loop
              if (retryErr.status === 409 && attempts < maxRetries) {
                continue;
              }
              // Either hit max retries or encountered a different error
              throw new Error(
                `Failed to update document after ${attempts} attempt(s). ` +
                  `Error: ${retryErr}`
              );
            }
          }
          // This shouldn't be reached, but just in case
          throw new Error(
            `Failed to update document after ${maxRetries} retries`
          );
        } else {
          // Conflict occurred but writeOnClash is false - return undefined
          return undefined;
        }
      } else {
        // Non-conflict error occurred - log and throw
        console.log(err);
        throw new Error(`Failed to update document - non 409 error: ${err}`);
      }
    }
  }

  // ============================================================================
  // GET Operations
  // ============================================================================

  /**
   * Get a record document by ID
   *
   * @param id - The record document ID
   * @returns The existing record document with metadata
   * @throws DocumentNotFoundError if record doesn't exist
   */
  async getRecord(id: string): Promise<ExistingRecordDBDocument> {
    return this.getDocumentOfType(id, existingRecordDocumentSchema.parse);
  }

  /**
   * Get a revision document by ID
   *
   * @param id - The revision document ID
   * @returns The existing revision document with AVP references
   * @throws DocumentNotFoundError if revision doesn't exist
   */
  async getRevision(id: string): Promise<ExistingRevisionDBDocument> {
    return this.getDocumentOfType(id, existingRevisionDocumentSchema.parse);
  }

  /**
   * Get an AVP (Attribute-Value-Pair) document by ID
   *
   * @param id - The AVP document ID
   * @returns The existing AVP document with field data
   * @throws DocumentNotFoundError if AVP doesn't exist
   */
  async getAvp(id: string): Promise<ExistingAvpDBDocument> {
    return this.getDocumentOfType(id, existingAvpDocumentSchema.parse);
  }

  /**
   * Get an attachment document by ID
   *
   * @param id - The attachment document ID
   * @returns The existing attachment document
   * @throws DocumentNotFoundError if attachment doesn't exist
   */
  async getAttachment(id: string): Promise<ExistingAttachmentDBDocument> {
    return this.getDocumentOfType(id, existingAttachmentDocumentSchema.parse);
  }

  /**
   * Fetch many documents in chunked `allDocs({keys})` calls (one HTTP request
   * per chunk, bounded concurrency) instead of one `get` per id.
   *
   * Missing rows, Couch errors, and documents that fail `validator` are
   * omitted (invalid docs are logged). Duplicate and empty ids are ignored.
   *
   * @param ids - Document ids to fetch
   * @param validator - Parse/validate each raw doc (typically a Zod `.parse`)
   * @returns Map of id → validated document for rows that succeeded
   */
  async getDocumentsByIds<T>(
    ids: readonly string[],
    validator: (doc: unknown) => T
  ): Promise<Map<string, T>> {
    const unique = [...new Set(ids.filter(id => id.length > 0))];
    const found = new Map<string, T>();
    if (unique.length === 0) return found;

    const chunks = chunkArray(unique, ALL_DOCS_KEY_CHUNK);
    const chunkResults = await mapWithConcurrency(
      chunks,
      ALL_DOCS_CHUNK_CONCURRENCY,
      chunk =>
        this.db.allDocs({
          keys: chunk,
          include_docs: true,
        })
    );

    for (const result of chunkResults) {
      for (const row of result.rows) {
        if ('error' in row || !('doc' in row) || !row.doc) continue;
        const id = row.id ?? (row as {key?: string}).key;
        if (!id) continue;
        try {
          found.set(id, validator(row.doc));
        } catch (err) {
          console.warn(
            `[getDocumentsByIds] skipping invalid document ${id}:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }
    return found;
  }

  // ============================================================================
  // CREATE Operations
  // ============================================================================

  /**
   * Create a new record document
   *
   * @param record - The record document to create (without _rev)
   * @returns The created record with _rev
   * @throws Error if creation fails
   */
  async createRecord(
    record: NewRecordDBDocument
  ): Promise<ExistingRecordDBDocument> {
    return this.createDocument(record, newRecordDocumentSchema.parse);
  }

  /**
   * Create a new revision document
   *
   * @param revision - The revision document to create (without _rev)
   * @returns The created revision with _rev
   * @throws Error if creation fails
   */
  async createRevision(
    revision: NewRevisionDBDocument
  ): Promise<ExistingRevisionDBDocument> {
    return this.createDocument(revision, newRevisionDocumentSchema.parse);
  }

  /**
   * Create a new AVP document
   *
   * @param avp - The AVP document to create (without _rev)
   * @returns The created AVP with _rev
   * @throws Error if creation fails
   */
  async createAvp(avp: NewAvpDBDocument): Promise<ExistingAvpDBDocument> {
    return this.createDocument(avp, newAvpDocumentSchema.parse);
  }

  /**
   * Create a new attachment document
   *
   * NOTE: this is a special case as Couch converts behind the scenes pending ->
   * attached. So you get a different object out than in.
   *
   * @param attachment - The attachment document to create (without _rev)
   * @returns The created attachment with _rev
   * @throws Error if creation fails
   */
  async createAttachment(
    attachment: NewPendingAttachmentDBDocument
  ): Promise<ExistingAttachmentDBDocument> {
    attachmentSaveTrace('core.createAttachment:start', {
      id: attachment._id,
      recordId: attachment.record_id,
      revisionId: attachment.revision_id,
    });
    await this.createDocument(
      attachment,
      pendingAttachmentDocumentSchema.parse
    );

    attachmentSaveTrace('core.createAttachment:before-getAttachment', {
      id: attachment._id,
    });
    // Fetch it back out to get the existing version (where it should be encoded nicely)
    const result = await this.getAttachment(attachment._id);
    attachmentSaveTrace('core.createAttachment:complete', {id: attachment._id});
    return result;
  }

  // ============================================================================
  // UPDATE Operations
  // ============================================================================

  /**
   * Update an existing record document
   *
   * @param record - The record document to update (must include _id and _rev)
   * @returns The updated record with new _rev
   * @throws Error if update fails or document doesn't exist
   */
  async updateRecord(
    record: ExistingRecordDBDocument
  ): Promise<ExistingRecordDBDocument> {
    // This will throw - not be undefined
    return (await this.updateDocument(
      record,
      existingRecordDocumentSchema.parse
    ))!;
  }

  /**
   * Write `updatedAt` on a record (fetch-then-put).
   *
   * @param recordId - Record to stamp
   * @param timestamp - ISO timestamp (defaults to now)
   * @returns The updated record
   */
  async stampRecordUpdatedAt(
    recordId: string,
    timestamp: string = getCurrentTimestamp()
  ): Promise<ExistingRecordDBDocument> {
    const record = await this.getRecord(recordId);
    return this.updateRecord({...record, updatedAt: timestamp});
  }

  /**
   * Write `updatedAt` on a revision (fetch-then-put).
   *
   * @param revisionId - Revision to stamp
   * @param timestamp - ISO timestamp (defaults to now)
   * @returns The updated revision
   */
  async stampRevisionUpdatedAt(
    revisionId: string,
    timestamp: string = getCurrentTimestamp()
  ): Promise<ExistingRevisionDBDocument> {
    const revision = await this.getRevision(revisionId);
    return (await this.updateDocument(
      {...revision, updatedAt: timestamp},
      existingRevisionDocumentSchema.parse
    ))!;
  }

  /**
   * Update an existing revision document
   *
   * @param revision - The revision document to update (must include _id and _rev)
   * @param options - Optional stamps for this revision and/or its parent record
   * @returns The updated revision with new _rev
   * @throws Error if update fails or document doesn't exist
   */
  async updateRevision(
    revision: ExistingRevisionDBDocument,
    options: TimestampBumpOptions = {}
  ): Promise<ExistingRevisionDBDocument> {
    const timestamp = getCurrentTimestamp();
    const toWrite = options.bumpRevisionUpdatedAt
      ? {...revision, updatedAt: timestamp}
      : revision;
    const updated = (await this.updateDocument(
      toWrite,
      existingRevisionDocumentSchema.parse
    ))!;
    if (options.bumpRecordUpdatedAt) {
      await this.stampRecordUpdatedAt(revision.record_id, timestamp);
    }
    return updated;
  }

  /**
   * Update an existing AVP document
   *
   * @param avp - The AVP document to update (must include _id and _rev)
   * @param options - Optional stamps for the AVP's record and/or revision
   *   (IDs are taken from the AVP)
   * @returns The updated AVP with new _rev
   * @throws Error if update fails or document doesn't exist
   */
  async updateAvp(
    avp: ExistingAvpDBDocument,
    options: TimestampBumpOptions = {}
  ): Promise<ExistingAvpDBDocument> {
    const updated = (await this.updateDocument(
      avp,
      existingAvpDocumentSchema.parse
    ))!;
    if (options.bumpRevisionUpdatedAt || options.bumpRecordUpdatedAt) {
      const timestamp = getCurrentTimestamp();
      if (options.bumpRevisionUpdatedAt) {
        await this.stampRevisionUpdatedAt(avp.revision_id, timestamp);
      }
      if (options.bumpRecordUpdatedAt) {
        await this.stampRecordUpdatedAt(avp.record_id, timestamp);
      }
    }
    return updated;
  }

  /**
   * Update an existing attachment document
   *
   * @param attachment - The attachment document to update (must include _id and _rev)
   * @returns The updated attachment with new _rev
   * @throws Error if update fails or document doesn't exist
   */
  async updateAttachment(
    attachment: ExistingAttachmentDBDocument
  ): Promise<ExistingAttachmentDBDocument> {
    return (await this.updateDocument(
      // This will throw - not be undefined
      attachment,
      existingAttachmentDocumentSchema.parse
    ))!;
  }

  // ============================================================================
  // DELETE Operations
  // ============================================================================

  /**
   * Delete a document by ID and revision
   *
   * @param id - The document ID to delete
   * @param rev - The current document revision
   * @throws Error if deletion fails
   */
  async deleteDocument(id: string, rev: string): Promise<void> {
    const response = await this.db.remove(id, rev);

    if (!response.ok) {
      throw new Error(`Failed to delete document: ${response}`);
    }
  }

  /**
   * Delete a record document
   *
   * @param record - The record document to delete
   * @throws Error if deletion fails
   */
  async deleteRecord(record: ExistingRecordDBDocument): Promise<void> {
    await this.deleteDocument(record._id, record._rev);
  }

  /**
   * Delete a revision document
   *
   * @param revision - The revision document to delete
   * @throws Error if deletion fails
   */
  async deleteRevision(revision: ExistingRevisionDBDocument): Promise<void> {
    await this.deleteDocument(revision._id, revision._rev);
  }

  /**
   * Delete an AVP document
   *
   * @param avp - The AVP document to delete
   * @throws Error if deletion fails
   */
  async deleteAvp(avp: ExistingAvpDBDocument): Promise<void> {
    await this.deleteDocument(avp._id, avp._rev);
  }

  /**
   * Delete an attachment document
   *
   * @param attachment - The attachment document to delete
   * @throws Error if deletion fails
   */
  async deleteAttachment(
    attachment: ExistingAttachmentDBDocument
  ): Promise<void> {
    await this.deleteDocument(attachment._id, attachment._rev);
  }

  /**
   * Resolve which head revision to use when multiple heads exist (conflict)
   *
   * @param recordId - The record ID experiencing conflict
   * @param heads - Array of conflicting head revision IDs
   * @param behavior - Strategy for resolving conflicts
   * @returns The selected head ID and whether a conflict was detected
   * @throws NoHeadsError if heads array is empty
   * @throws RecordConflictError if behavior is 'throw' and multiple heads exist
   */
  resolveHead({
    recordId,
    heads,
    behavior,
  }: {
    recordId: string;
    heads: string[];
    behavior: ConflictBehaviour;
  }): {selectedHead: string; hadConflict: boolean} {
    if (heads.length === 0) {
      throw new Exceptions.NoHeadsError(recordId);
    }

    if (heads.length === 1) {
      return {
        selectedHead: heads[0],
        hadConflict: false,
      };
    }

    // Multiple heads - conflict detected
    switch (behavior) {
      case 'throw':
        throw new Exceptions.RecordConflictError(recordId, heads);
      // Take the first one
      case 'pickFirst':
        return {
          selectedHead: heads[0],
          hadConflict: true,
        };
      // Take the last one
      case 'pickLast':
        return {
          selectedHead: heads[heads.length - 1],
          hadConflict: true,
        };
    }
  }
}

// ============================================================================
// Hydrated Operations - Records with Full Relationships
// ============================================================================

/**
 * Load records with their chosen revision and all AVPs assembled into
 * {@link HydratedRecord}. Single-record path: {@link getHydratedRecord}.
 * Listing-page path: {@link hydrateListedRecords} (two bulk waves).
 */
class HydratedOperations implements DerivedHydratedReads {
  private readonly hridFieldMap: HridFieldMap;

  /** Build the formId → HRID field map from `uiSpec`. */
  constructor(
    private readonly core: CoreOperations,
    private readonly uiSpec: CompiledNotebookUiSpec
  ) {
    this.hridFieldMap = getHridFieldMap(this.uiSpec);
  }

  /**
   * Bulk-fetch AVPs for a revision via {@link CoreOperations.getDocumentsByIds}.
   *
   * @param avpIds - Field name → AVP document id
   * @returns Field name → loaded AVP document
   * @throws DocumentNotFoundError if any AVP id is missing from the bulk fetch
   */
  private async fetchAvps(
    avpIds: Record<string, string>
  ): Promise<Record<string, ExistingAvpDBDocument>> {
    const entries = Object.entries(avpIds);
    const docs = await this.core.getDocumentsByIds(
      entries.map(([, avpId]) => avpId),
      existingAvpDocumentSchema.parse
    );

    const data: Record<string, ExistingAvpDBDocument> = {};
    for (const [fieldName, avpId] of entries) {
      const avp = docs.get(avpId);
      if (!avp) {
        throw new Exceptions.DocumentNotFoundError(avpId);
      }
      data[fieldName] = avp;
    }

    return data;
  }

  /**
   * Assemble an already-fetched record, revision, and AVP set into a
   * {@link HydratedRecord}. Does not touch the database.
   *
   * Maps snake_case DB fields to the public camelCase shape, normalizes
   * parent/linked relationships, derives HRID from the UI-spec HRID field
   * (falls back to the record id), and attaches conflict metadata. Used by
   * {@link getHydratedRecord} and {@link hydrateListedRecords}.
   *
   * @param record - Record document
   * @param revision - Revision to expose (already chosen; heads are not resolved here)
   * @param avps - Field name → AVP document (every `revision.avps` entry)
   * @param hadConflict - Whether the record had multiple heads at fetch time
   * @param conflictBehaviour - Recorded in metadata when `hadConflict` is true
   * @returns Public hydrated record (field values, attachment metadata, HRID)
   */
  private assembleHydratedRecord({
    record,
    revision,
    avps,
    hadConflict,
    conflictBehaviour,
  }: {
    record: ExistingRecordDBDocument;
    revision: ExistingRevisionDBDocument;
    avps: Record<string, ExistingAvpDBDocument>;
    hadConflict: boolean;
    conflictBehaviour?: ConflictBehaviour;
  }): HydratedRecord {
    // Public field shape: camelCase + attachment metadata (no blobs).
    const mappedData: Record<string, HydratedDataField> = {};
    for (const [fieldName, val] of Object.entries(avps)) {
      mappedData[fieldName] = {
        _id: val._id,
        _rev: val._rev,
        created: val.created,
        createdBy: val.created_by,
        recordId: val.record_id,
        revisionId: val.revision_id,
        type: val.type,
        annotations: val.annotations,
        data: val.data,
        faimsAttachments: val.faims_attachments
          ? val.faims_attachments.map(att => ({
              attachmentId: att.attachment_id,
              filename: att.filename,
              fileType: att.file_type,
            }))
          : undefined,
      };
    }

    // DB stores snake_case relationship instances; clients want camelCase.
    const relationship = revision.relationship;
    const formRelationship: FormRelationship | undefined =
      relationship && ('linked' in relationship || 'parent' in relationship)
        ? {
            ...(relationship.linked
              ? {linked: normalizeRelationshipInstances(relationship.linked)}
              : {}),
            ...(relationship.parent
              ? {parent: normalizeRelationshipInstances(relationship.parent)}
              : {}),
          }
        : undefined;

    // Prefer the configured HRID field when it is a non-empty string.
    const hridFieldName = this.hridFieldMap[revision.type];
    const rawHridData = hridFieldName ? avps[hridFieldName]?.data : undefined;
    let finalHrid = record._id;
    if (rawHridData && typeof rawHridData === 'string') {
      finalHrid = rawHridData;
    }

    return {
      hrid: finalHrid,
      record: {
        _id: record._id,
        _rev: record._rev,
        created: record.created,
        createdBy: record.created_by,
        updatedAt: record.updatedAt,
        formId: record.type,
        heads: record.heads,
        revisions: record.revisions,
        deleted: revision.deleted ?? false,
      },
      revision: {
        _id: revision._id,
        _rev: revision._rev,
        avps: revision.avps,
        created: revision.created,
        createdBy: revision.created_by,
        updatedAt: revision.updatedAt,
        formId: revision.type,
        parents: revision.parents,
        recordId: revision.record_id,
        relationship: formRelationship,
        deleted: revision.deleted ?? false,
        ugcComment: revision.ugc_comment,
      },
      data: mappedData,
      metadata: {
        hadConflict,
        conflictResolution: hadConflict ? conflictBehaviour : undefined,
        allHeads: record.heads,
      },
    };
  }

  /**
   * Assemble {@link InitialFormData} from already-fetched record, revision,
   * and AVP documents. Throws if an AVP id is missing from `avpDocs`.
   */
  private formDataFromFetchedParts({
    record,
    revision,
    avpDocs,
    hadConflict,
  }: {
    record: ExistingRecordDBDocument;
    revision: ExistingRevisionDBDocument;
    avpDocs: Map<string, ExistingAvpDBDocument>;
    hadConflict: boolean;
  }): InitialFormData {
    const avps: Record<string, ExistingAvpDBDocument> = {};
    for (const [fieldName, avpId] of Object.entries(revision.avps)) {
      const avp = avpDocs.get(avpId);
      if (!avp) {
        throw new Exceptions.DocumentNotFoundError(avpId);
      }
      avps[fieldName] = avp;
    }
    return initialFormDataFromHydrated(
      this.assembleHydratedRecord({
        record,
        revision,
        avps,
        hadConflict,
        conflictBehaviour: 'pickFirst',
      })
    );
  }

  /**
   * Bulk-hydrate a page of {@link MinimalRecordMetadata} stubs into the same
   * {@link InitialFormData} shape as {@link getExistingFormData}.
   *
   * Two `allDocs({keys})` waves, not one GET per record or field:
   * 1. All record + revision documents in parallel. Each stub already names
   *    the revision to use (listing resolved the head).
   * 2. Every AVP id referenced by those revisions.
   *
   * Each stub is then assembled independently. Conflict metadata comes from
   * `stub.conflicts`; resolution is always `'pickFirst'` because the revision
   * is already chosen. This does **not** re-resolve heads.
   *
   * Failures are per-row, never page-level: a missing record, revision, or
   * AVP (or a parse error) yields `{ok: false, recordId, revisionId}` so a
   * listing cursor can still advance. See {@link listHydratedRecords}.
   *
   * @param stubs - Listing stubs in page order. Empty input returns `[]`.
   * @returns One result per stub, same order: `{ok: true, stub, formData}` or
   * `{ok: false, recordId, revisionId}`.
   */
  async hydrateListedRecords(
    stubs: MinimalRecordMetadata[]
  ): Promise<
    Array<
      | {ok: true; stub: MinimalRecordMetadata; formData: InitialFormData}
      | {ok: false; recordId: string; revisionId: string}
    >
  > {
    if (stubs.length === 0) return [];

    const [records, revisions] = await Promise.all([
      this.core.getDocumentsByIds(
        stubs.map(s => s.recordId),
        existingRecordDocumentSchema.parse
      ),
      this.core.getDocumentsByIds(
        stubs.map(s => s.revisionId),
        existingRevisionDocumentSchema.parse
      ),
    ]);

    const avpIds: string[] = [];
    for (const stub of stubs) {
      const revision = revisions.get(stub.revisionId);
      if (!revision) continue;
      avpIds.push(...Object.values(revision.avps));
    }

    const avpDocs = await this.core.getDocumentsByIds(
      avpIds,
      existingAvpDocumentSchema.parse
    );

    return stubs.map(stub => {
      try {
        const record = records.get(stub.recordId);
        const revision = revisions.get(stub.revisionId);
        if (!record || !revision) {
          throw new Error('record or revision missing from bulk fetch');
        }
        return {
          ok: true as const,
          stub,
          formData: this.formDataFromFetchedParts({
            record,
            revision,
            avpDocs,
            hadConflict: stub.conflicts,
          }),
        };
      } catch (err) {
        console.warn(
          `[hydrateListedRecords] skipping ${stub.recordId}:`,
          err instanceof Error ? err.message : err
        );
        return {
          ok: false as const,
          recordId: stub.recordId,
          revisionId: stub.revisionId,
        };
      }
    });
  }

  /**
   * Hydrate many records by id in bulk `allDocs({keys})` waves, the same
   * shape as {@link getExistingFormData}. Prefer this over one GET per
   * record when the revision id is not known yet (child-tree generations).
   *
   * 1. All record documents.
   * 2. Each record's resolved head revision (pickFirst, like the record page).
   * 3. Every AVP id referenced by those revisions.
   *
   * Failures are per-id: a missing record, empty heads, missing revision or
   * AVP, or a parse error yields `{ok: false, recordId, error}` so a tree
   * walk can skip that child and still return the rest.
   *
   * @param recordIds - Record ids to hydrate. Empty input returns `[]`.
   *   Duplicates are fetched once; results stay in input order.
   */
  async hydrateRecordsByIds(
    recordIds: string[]
  ): Promise<
    Array<
      | {ok: true; recordId: string; formData: InitialFormData}
      | {ok: false; recordId: string; error: unknown}
    >
  > {
    if (recordIds.length === 0) return [];

    const records = await this.core.getDocumentsByIds(
      recordIds,
      existingRecordDocumentSchema.parse
    );

    const resolved: Array<{
      recordId: string;
      record: ExistingRecordDBDocument;
      revisionId: string;
      hadConflict: boolean;
    }> = [];
    const earlyFailure = new Map<string, unknown>();

    for (const recordId of new Set(recordIds.filter(id => id.length > 0))) {
      const record = records.get(recordId);
      if (!record) {
        earlyFailure.set(
          recordId,
          new Exceptions.DocumentNotFoundError(recordId)
        );
        continue;
      }
      try {
        const {selectedHead, hadConflict} = this.core.resolveHead({
          recordId,
          heads: record.heads,
          behavior: DEFAULT_CONFLICT_BEHAVIOUR,
        });
        resolved.push({
          recordId,
          record,
          revisionId: selectedHead,
          hadConflict,
        });
      } catch (err) {
        earlyFailure.set(recordId, err);
      }
    }

    const revisions = await this.core.getDocumentsByIds(
      resolved.map(item => item.revisionId),
      existingRevisionDocumentSchema.parse
    );

    const avpIds: string[] = [];
    for (const item of resolved) {
      const revision = revisions.get(item.revisionId);
      if (!revision) continue;
      avpIds.push(...Object.values(revision.avps));
    }

    const avpDocs = await this.core.getDocumentsByIds(
      avpIds,
      existingAvpDocumentSchema.parse
    );

    const byId = new Map<
      string,
      | {ok: true; recordId: string; formData: InitialFormData}
      | {ok: false; recordId: string; error: unknown}
    >();
    for (const item of resolved) {
      try {
        const revision = revisions.get(item.revisionId);
        if (!revision) {
          throw new Exceptions.DocumentNotFoundError(item.revisionId);
        }
        byId.set(item.recordId, {
          ok: true,
          recordId: item.recordId,
          formData: this.formDataFromFetchedParts({
            record: item.record,
            revision,
            avpDocs,
            hadConflict: item.hadConflict,
          }),
        });
      } catch (err) {
        byId.set(item.recordId, {
          ok: false,
          recordId: item.recordId,
          error: err,
        });
      }
    }

    return recordIds.map(recordId => {
      const early = earlyFailure.get(recordId);
      if (early !== undefined) {
        return {ok: false as const, recordId, error: early};
      }
      return (
        byId.get(recordId) ?? {
          ok: false as const,
          recordId,
          error: new Exceptions.DocumentNotFoundError(recordId),
        }
      );
    });
  }

  /**
   * Fetch one record, resolve its head (unless `revisionId` is given), load
   * that revision's AVPs, and assemble a {@link HydratedRecord}.
   *
   * Prefer {@link hydrateListedRecords} when hydrating a listing page — this
   * path is one GET per record plus one bulk AVP fetch per record.
   *
   * @param recordId - The record to hydrate
   * @param revisionId - Specific revision; omitted → resolve from `record.heads`
   * @param config - Conflict behaviour used when resolving heads (`pickFirst` default)
   * @returns Hydrated record with field data and conflict metadata
   * @throws DocumentNotFoundError if the record, revision, or an AVP is missing
   * @throws RecordConflictError if conflict behaviour is `'throw'` and multiple
   * heads exist
   * @throws NoHeadsError if the record has no heads
   */
  async getHydratedRecord({
    recordId,
    revisionId,
    config = {},
  }: {
    recordId: string;
    revisionId?: string;
    config?: Partial<HydratedRecordConfig>;
  }): Promise<HydratedRecord> {
    // Step 1: Fetch the record
    const record = await this.core.getRecord(recordId);

    // Step 2: Resolve which head to use
    let targetRevisionId: string | undefined = revisionId;
    let hadConflict = false;

    // Only lookup heads if needed
    if (!targetRevisionId) {
      const {selectedHead, hadConflict: conflict} = this.core.resolveHead({
        recordId,
        heads: record.heads,
        behavior: config.conflictBehaviour ?? DEFAULT_CONFLICT_BEHAVIOUR,
      });
      targetRevisionId = selectedHead;
      hadConflict = conflict;
    }

    // Step 3: Fetch the revision
    const revision = await this.core.getRevision(targetRevisionId);

    // Step 4: Fetch AVPs, then assemble the public HydratedRecord
    const avps = await this.fetchAvps(revision.avps);
    return this.assembleHydratedRecord({
      record,
      revision,
      avps,
      hadConflict,
      conflictBehaviour: config.conflictBehaviour,
    });
  }

  /**
   * Hydrate many records via {@link getHydratedRecord}, continuing if some fail.
   * Results stay in input order. Prefer {@link hydrateListedRecords} for a
   * listing page (two bulk waves instead of one GET per record).
   *
   * @param recordIds - Record ids to hydrate
   * @param config - Conflict behaviour passed to each {@link getHydratedRecord}
   * @returns Per-id {@link HydrationResult} (success or failure) in input order
   */
  async hydrateMultipleRecords(
    recordIds: string[],
    config: Partial<HydratedRecordConfig> = {}
  ): Promise<HydrationResult[]> {
    const results = await Promise.all(
      recordIds.map(async (id): Promise<HydrationResult> => {
        try {
          const record = await this.getHydratedRecord({
            recordId: id,
            config,
          });
          return {success: true, record};
        } catch (err) {
          return {
            success: false,
            recordId: id,
            error: err instanceof Error ? err : new Error(String(err)),
          };
        }
      })
    );

    return results;
  }

  /**
   * Read the given fields' stored values from one revision, without hydrating
   * the whole record. Returns the stored values rather than the hydrated field
   * shape, since callers of this want the value and not the AVP envelope.
   *
   * A missing revision or AVP skips that record or field; any other read
   * failure is rethrown, so a systemic fault does not read as no data.
   *
   * @param revisionId - The revision to read
   * @param fields - The field names to read
   * @returns The values found, keyed by field name; a field the revision does
   * not hold is omitted, while a stored empty string or zero is returned
   */
  async getFieldValues({
    revisionId,
    fields,
  }: {
    revisionId: string;
    fields: string[];
  }): Promise<Record<string, unknown>> {
    const values: Record<string, unknown> = {};
    if (fields.length === 0) return values;

    // TODO this is not optimal for efficiency
    const revision = await this.core.getRevision(revisionId).catch(error => {
      if (!(error instanceof Exceptions.DocumentNotFoundError)) throw error;
      console.warn(`Skipping revision ${revisionId}: not found`);
      return undefined;
    });
    if (!revision) return values;

    // Not fetchAvps: it fails the whole read on a missing AVP, which
    // hydration wants and a per-field read does not.
    await Promise.all(
      fields.map(async field => {
        const avpId = revision.avps[field];
        if (!avpId) return;
        try {
          const avp = await this.core.getAvp(avpId);
          if (avp?.data !== undefined) values[field] = avp.data;
        } catch (error) {
          if (!(error instanceof Exceptions.DocumentNotFoundError)) throw error;
          console.warn(
            `Skipping field ${field} of revision ${revisionId}: AVP not found`
          );
        }
      })
    );

    return values;
  }

  /**
   * Persist a hydrated revision (camelCase) by mapping to the DB document
   * (snake_case) and writing through {@link CoreOperations.updateRevision}.
   *
   * @param revision - Hydrated revision to write (must include `_id` and `_rev`)
   * @param options - Optional record/revision `updatedAt` stamps
   * @returns The stored revision mapped back to the hydrated shape
   * @throws RecordDeletedError if the stored revision is already deleted
   */
  async updateRevision(
    revision: HydratedRevisionDocument,
    options: TimestampBumpOptions = {}
  ): Promise<HydratedRevisionDocument> {
    const existing = await this.core.getRevision(revision._id);
    if (existing.deleted === true) {
      throw new Exceptions.RecordDeletedError(revision.recordId);
    }

    // Map from hydrated -> DB format
    const dbRelationship = revision.relationship
      ? {
          ...(revision.relationship.linked
            ? {linked: toDbRelationshipInstances(revision.relationship.linked)}
            : {}),
          ...(revision.relationship.parent
            ? {parent: toDbRelationshipInstances(revision.relationship.parent)}
            : {}),
        }
      : undefined;

    const dbRevision: ExistingRevisionDBDocument = {
      _id: revision._id,
      _rev: revision._rev,
      avps: revision.avps,
      created: revision.created,
      updatedAt: revision.updatedAt,
      deleted: revision.deleted,
      created_by: revision.createdBy,
      // Always set ACL fields on the clean write path (do not preserve missing/wrong).
      ...childAclFields({
        createdBy: revision.createdBy,
        recordId: revision.recordId,
      }),
      parents: revision.parents,
      record_id: revision.recordId,
      revision_format_version: 1,
      type: revision.formId,
      relationship: dbRelationship,
      ugc_comment: revision.ugcComment,
    };

    const updated = await this.core.updateRevision(dbRevision, options);

    // Map back to hydrated format
    return this.mapRevisionToHydrated(updated);
  }

  /**
   * Map a DB revision document (snake_case, raw relationship) to the
   * public {@link HydratedRevisionDocument} shape.
   */
  private mapRevisionToHydrated(
    rev: ExistingRevisionDBDocument
  ): HydratedRevisionDocument {
    const relationship = rev.relationship;
    const formRelationship: FormRelationship | undefined =
      relationship && ('linked' in relationship || 'parent' in relationship)
        ? {
            ...(relationship.linked
              ? {linked: normalizeRelationshipInstances(relationship.linked)}
              : {}),
            ...(relationship.parent
              ? {parent: normalizeRelationshipInstances(relationship.parent)}
              : {}),
          }
        : undefined;

    return {
      _id: rev._id,
      _rev: rev._rev,
      avps: rev.avps,
      created: rev.created,
      updatedAt: rev.updatedAt,
      deleted: rev.deleted,
      createdBy: rev.created_by,
      formId: rev.type,
      parents: rev.parents,
      recordId: rev.record_id,
      relationship: formRelationship,
      ugcComment: rev.ugc_comment,
    };
  }

  /**
   * Check if a record has conflicting heads
   *
   * @param recordId - The record ID to check
   * @returns True if record has multiple heads (conflict exists)
   * @throws DocumentNotFoundError if record doesn't exist
   */
  async hasConflict(recordId: string): Promise<boolean> {
    const record = await this.core.getRecord(recordId);
    return record.heads.length > 1;
  }

  /**
   * Get all head revision IDs for a record
   *
   * @param recordId - The record ID to query
   * @returns Array of head revision IDs
   * @throws DocumentNotFoundError if record doesn't exist
   */
  async getHeads(recordId: string): Promise<string[]> {
    const record = await this.core.getRecord(recordId);
    return record.heads;
  }
}

// ============================================================================
// Form Operations - High-Level CRUD from Form Data
// ============================================================================

/**
 * Form record operations providing high-level create/update interface. Handles
 * complex logic like change detection, AVP reuse, and attachment processing.
 */
class FormOperations implements DerivedFormReads {
  constructor(
    private readonly core: CoreOperations,
    private readonly hydrated: HydratedOperations,
    private readonly query: QueryOperations,
    private readonly uiSpec: CompiledNotebookUiSpec
  ) {}

  /**
   * Return the unique head revision id for a record.
   *
   * @param recordId - The record to inspect
   * @returns The sole head revision id
   * @throws NoHeadsError if the record has no heads
   * @throws RecordConflictError if more than one head exists
   */
  async getCurrentRevisionId({recordId}: {recordId: string}): Promise<string> {
    const heads = await this.hydrated.getHeads(recordId);
    return this.getRevisionHead({heads, recordId});
  }

  /**
   * Return the sole head from a heads array. Throws if empty or conflicting —
   * unlike {@link CoreOperations.resolveHead}, this never picks a winner.
   *
   * @throws NoHeadsError if `heads` is empty
   * @throws RecordConflictError if more than one head is present
   */
  getRevisionHead({heads, recordId}: {heads: string[]; recordId: string}) {
    if (heads.length === 0) {
      throw new Exceptions.NoHeadsError(recordId);
    } else if (heads.length > 1) {
      throw new Exceptions.RecordConflictError(recordId, heads);
    }
    return heads[0];
  }

  /**
   * Head used for finish/flush stamps. One head → that id. Several heads →
   * the revision with the latest `updatedAt` (conflict: record stamp follows
   * the newest branch).
   */
  private async latestHeadRevisionId(
    record: ExistingRecordDBDocument
  ): Promise<string> {
    if (record.heads.length === 0) {
      throw new Exceptions.NoHeadsError(record._id);
    }
    if (record.heads.length === 1) {
      return record.heads[0];
    }
    const revisions = await Promise.all(
      record.heads.map(id => this.core.getRevision(id))
    );
    return revisions.reduce((latest, rev) => {
      const latestMs = Date.parse(latest.updatedAt);
      const revMs = Date.parse(rev.updatedAt);
      const latestOk = Number.isNaN(latestMs) ? 0 : latestMs;
      const revOk = Number.isNaN(revMs) ? 0 : revMs;
      return revOk >= latestOk ? rev : latest;
    })._id;
  }

  /**
   * Create a record related to `parentRecordId` through one of its
   * RelatedRecord fields, and hand back the value that field must then hold.
   * Writing it belongs to the caller: an open form writes it through the form,
   * a view without one writes a revision.
   */
  async createRelatedRecord({
    parentRecordId,
    parentFieldId,
    createdBy,
    parentFieldValue,
  }: {
    parentRecordId: string;
    parentFieldId: string;
    createdBy: string;
    /** What the parent's field holds now, so a link the field cannot take is
     * refused before a record is written rather than orphaning one. */
    parentFieldValue: unknown;
  }): Promise<{
    record: ExistingRecordDBDocument;
    revision: ExistingRevisionDBDocument;
    // Always a real pair: the op mints it rather than reading a stored one,
    // which may be the empty tuple a legacy row carries.
    link: RelatedRecordFieldAvpEntry & {
      relation_type_vocabPair: [string, string];
    };
    /** What the parent's field must hold now, in the shape it stores. */
    linked: RelatedRecordFieldAvpValue;
  }> {
    // Gate on the component before the parameters, the way every other
    // related-field scan here does: a plain field carrying a `related_type`
    // key is not a selector.
    const field = this.uiSpec.fields[parentFieldId];
    const params =
      field?.['component-namespace'] === RELATED_RECORD_SELECTOR.namespace &&
      field['component-name'] === RELATED_RECORD_SELECTOR.name
        ? relatedRecordSelectorComponentParamsSchema.safeParse(
            field['component-parameters']
          )
        : undefined;
    if (!params?.success) {
      throw new Error(
        `Field ${parentFieldId} is not a related-record field of this notebook`
      );
    }
    const {related_type, relation_type, multiple} = params.data;
    // A field that takes one link is free again once its target is deleted.
    // Only that case needs the lookup; a field that takes many never refuses.
    const deletedTargetIds = multiple
      ? undefined
      : await this.deletedLinkTargets(readRelatedLinks(parentFieldValue));
    // Both checks run before anything is written: a record created and then
    // refused its link is an orphan the parent does not list.
    // The same derivation linking an existing record uses, so creating a child
    // and linking one cannot disagree about what a link means.
    const {links, relationTypeVocabPair, edge, isChild} = relatedLinkParts({
      fieldId: parentFieldId,
      relationType: relation_type,
      parentRecordId,
      currentFieldValue: parentFieldValue,
      isMultiple: multiple,
      deletedTargetIds,
    });
    const {record, revision} = await this.createRecord({
      createdBy,
      formId: related_type,
      // No relationship to add to: the edge is this record's first.
      relationship: withRelatedEdge({relationship: undefined, edge, isChild}),
    });
    const link = {
      record_id: record._id,
      relation_type_vocabPair: relationTypeVocabPair,
    };
    return {
      record,
      revision,
      link,
      linked: withRelatedLink({links, link, isMultiple: multiple}),
    };
  }

  /**
   * Which of these links no longer hold a single-link field, read the way the
   * related records list reads them so the engine and the list agree. Both
   * creating and linking call this, so a field is judged in one place.
   *
   * A target that is not found counts as live: it may not have synced yet.
   * Any other failure to read it is reported and counts as not holding the
   * field: a target whose documents cannot be read is one the list cannot
   * show and the operator cannot detach, so refusing would leave the field
   * stuck with no way forward. Never throws.
   */
  async deletedLinkTargets(
    links: Array<{record_id: string}>
  ): Promise<Set<string>> {
    const deleted = new Set<string>();
    await Promise.all(
      links.map(async ({record_id}) => {
        try {
          const record = await this.core.getRecord(record_id);
          const {selectedHead} = this.core.resolveHead({
            recordId: record_id,
            heads: record.heads,
            behavior: 'pickLast',
          });
          const revision = await this.core.getRevision(selectedHead);
          if (revision.deleted === true) deleted.add(record_id);
        } catch (error) {
          if (error instanceof Exceptions.DocumentNotFoundError) return;
          console.warn(
            `Could not read linked record ${record_id}; its link no longer holds the field`,
            error
          );
          deleted.add(record_id);
        }
      })
    );
    return deleted;
  }

  /**
   * Create a brand new record. This does not create any AVPs/data.
   *
   * This creates
   *
   * a) Record b) Revision
   *
   * @param formRecord - Basic information about the new record to create
   * (optional `initial` data is written after the empty revision exists)
   * @returns The created record and revision documents
   * @throws Error if record or revision creation fails
   */
  async createRecord(formRecord: NewFormRecord): Promise<{
    record: ExistingRecordDBDocument;
    revision: ExistingRevisionDBDocument;
  }> {
    // Validate form record
    const validated = newFormRecordSchema.parse(formRecord);
    // Generate new record Id
    const recordId = generateRecordID();
    // Generate new revision ID
    const revisionId = generateRevisionID();
    const now = getCurrentTimestamp();

    // Step 1: Create Record document
    const recordDoc: NewRecordDBDocument = {
      _id: recordId,
      // Type marker
      record_format_version: 1,
      created: now,
      created_by: validated.createdBy,
      updatedAt: now,
      ...recordAclFields(validated.createdBy),
      // Track a single revision and this is the active head
      revisions: [revisionId],
      heads: [revisionId],
      // The type == the form ID
      type: validated.formId,
    };

    // Add the optional plan reference if provided
    if (validated.planReference) {
      recordDoc.planReference = validated.planReference;
    }

    // Create the new record
    const rec = await this.core.createRecord(recordDoc);

    // Build relationship object for storage
    const dbRelationship = validated.relationship
      ? {
          ...(validated.relationship.linked
            ? {linked: toDbRelationshipInstances(validated.relationship.linked)}
            : {}),
          ...(validated.relationship.parent
            ? {parent: toDbRelationshipInstances(validated.relationship.parent)}
            : {}),
        }
      : undefined;

    // Step 2: Create Revision document
    const revisionDoc: NewRevisionDBDocument = {
      _id: revisionId,
      revision_format_version: 1,
      avps: {},
      record_id: recordId,
      parents: [],
      created: now,
      created_by: validated.createdBy,
      updatedAt: now,
      ...childAclFields({createdBy: validated.createdBy, recordId}),
      type: validated.formId,
      // This is about annotating documents with issues - but is unused
      ugc_comment: '',
      // Convert back into relationship format for storage
      relationship: dbRelationship,
    };

    // Create the new revision
    let rev = await this.core.createRevision(revisionDoc);

    // If there is initial data, insert it at this point
    if (validated.initial) {
      rev = await this.updateRevision({
        revisionId: rev._id,
        recordId: rec._id,
        update: validated.initial,
        mode: 'new',
        updatedBy: validated.createdBy,
      });
    }

    // Return all the new data
    return {record: rec, revision: rev};
  }

  /**
   * Creates a new revision from a previous record/revision (ensure these are
   * from the same record).
   *
   * Does NOT create any new AVPs, instead seeds this new revision with a copy
   * of previous revision AVP data.
   *
   * @param recordId The parent record ID
   * @param revisionId The parent revision (from record above)
   * @param createdBy Who is creating this new revision?
   * @returns The new revision DB document
   */
  async createRevision({
    recordId,
    revisionId,
    createdBy,
  }: {
    recordId: string;
    revisionId: string;
    createdBy: string;
  }): Promise<ExistingRevisionDBDocument> {
    // Fetch the revision
    const parentRevision = await this.core.getRevision(revisionId);

    if (parentRevision.deleted === true) {
      throw new Exceptions.RecordDeletedError(recordId);
    }

    // Check that the revision record ID matches
    if (parentRevision.record_id !== recordId) {
      throw new Exceptions.RevisionMismatchError(recordId, revisionId);
    }

    // Generate a new revision ID
    const childRevisionId = generateRevisionID();
    const now = getCurrentTimestamp();

    // Creates a new revision
    const newRevision = await this.core.createRevision({
      _id: childRevisionId,
      avps: parentRevision.avps,
      created: now,
      created_by: createdBy,
      updatedAt: now,
      ...childAclFields({createdBy, recordId}),
      // Mark the parent revision ID as the parent
      parents: [revisionId],
      record_id: recordId,
      revision_format_version: 1,
      type: parentRevision.type,
      relationship: parentRevision.relationship,
      ugc_comment: parentRevision.ugc_comment,
    });

    // Now go and update the record to indicate the new head
    await this.updateRecordHeads({
      recordId,
      oldHeadId: revisionId,
      newHeadId: childRevisionId,
      updatedAt: now,
    });

    // All done
    return newRevision;
  }

  /**
   * Deletes a record by appending a new head revision marked deleted. Copies
   * AVPs, type, and relationship from {@link baseRevisionId}.
   *
   * @returns The new revision document id (head)
   */
  async deleteRecord({
    recordId,
    baseRevisionId,
    userId,
  }: {
    recordId: string;
    baseRevisionId: string;
    userId: string;
  }): Promise<string> {
    const baseRevision = await this.core.getRevision(baseRevisionId);
    if (baseRevision.record_id !== recordId) {
      throw new Exceptions.RevisionMismatchError(recordId, baseRevisionId);
    }
    if (baseRevision.deleted === true) {
      throw new Exceptions.RecordDeletedError(recordId);
    }

    const newRevisionId = generateRevisionID();
    const now = getCurrentTimestamp();
    await this.core.createRevision({
      _id: newRevisionId,
      avps: baseRevision.avps,
      created: now,
      created_by: userId,
      updatedAt: now,
      ...childAclFields({createdBy: userId, recordId}),
      parents: [baseRevisionId],
      record_id: recordId,
      revision_format_version: 1,
      type: baseRevision.type,
      relationship: baseRevision.relationship,
      ugc_comment: baseRevision.ugc_comment,
      deleted: true,
    });

    await this.updateRecordHeads({
      recordId,
      oldHeadId: baseRevisionId,
      newHeadId: newRevisionId,
      updatedAt: now,
    });

    return newRevisionId;
  }

  /**
   * Updates a revision by creating or reusing AVPs for changed fields. Updates
   * revision document only if AVPs have changed.
   *
   * mode = new - update inplace AVPs where possible, otherwise create new ones.
   * Requires that parents be empty/undefined on the revision, or will throw an
   * error.
   *
   * mode = parent - same as new, except if the parent AVP equals child AVP,
   * then a new AVP is created, rather than inplace updating. Subsequent updates
   * may be inplace. Requires that parents have a singular entry, or error is
   * thrown.
   *
   * @param revisionId - The revision to update
   * @param recordId - The parent record ID
   * @param update - Form data changes to apply
   * @param mode - AVP update mode: 'parent' (requires single parent) or 'new'
   * (no parents)
   * @param updatedBy - User identifier making the changes
   * @param config - Optional hydration config with conflict behavior
   * @param bumpRecordUpdatedAt - Also stamp the parent record (default false)
   * @param bumpRevisionUpdatedAt - Stamp this revision's updatedAt (default false)
   *
   * @returns The updated or unchanged revision document
   *
   * @throws {MalformedParentsError} If parent requirements don't match the mode
   */
  async updateRevision({
    revisionId,
    recordId,
    update,
    mode,
    updatedBy,
    config = {conflictBehaviour: DEFAULT_CONFLICT_BEHAVIOUR},
    bumpRecordUpdatedAt = false,
    bumpRevisionUpdatedAt = false,
  }: {
    revisionId: string;
    recordId: string;
    update: FormUpdateData;
    mode: AvpUpdateMode;
    updatedBy: string;
    config?: HydratedRecordConfig;
  } & TimestampBumpOptions): Promise<ExistingRevisionDBDocument> {
    // Step 1: Fetch the current revision
    const currentRevision = await this.core.getRevision(revisionId);

    if (currentRevision.deleted === true) {
      throw new Exceptions.RecordDeletedError(recordId);
    }

    // What parents does the revision have?
    const parents = currentRevision.parents;
    let parentRevisionId: string | undefined = undefined;

    // Step 2: Check parent integrity
    if (mode === 'parent') {
      if (!parents) {
        throw new Exceptions.MalformedParentsError(
          recordId,
          revisionId,
          'Parents array not present on revision where parent mode requested.'
        );
      } else if (parents.length !== 1) {
        throw new Exceptions.MalformedParentsError(
          recordId,
          revisionId,
          'Parent mode for updating a revision requires exactly one parent to be present.'
        );
      }
      // Get the first entry in the parents array
      parentRevisionId = parents[0];
    } else if (mode === 'new') {
      if (parents && parents.length > 0) {
        throw new Exceptions.MalformedParentsError(
          recordId,
          revisionId,
          'You have requested new updateRevision mode which is used for new records only - you have a parent. Erroneous AVP behaviour is likely.'
        );
      }
    }
    const parentRevision = parentRevisionId
      ? await this.core.getRevision(parentRevisionId)
      : undefined;

    // Step 2: Determine which AVPs need to be created (changed fields)
    const {avpMap, changeDetected} = await this.createOrReuseAvps({
      config,
      currentRevision,
      newData: update,
      updatedBy,
      parentRevision,
    });

    // This may have created new AVPs, or removed them - is there any change?
    const timestamp = getCurrentTimestamp();
    if (changeDetected) {
      // Change detected, rewrite the revision (same _id) with the new AVP map
      const revisionDoc: ExistingRevisionDBDocument = {
        // Change AVP map
        avps: avpMap,
        // Everything else inherited
        _id: currentRevision._id,
        _rev: currentRevision._rev,
        revision_format_version: currentRevision.revision_format_version,
        record_id: currentRevision.record_id,
        parents: currentRevision.parents,
        created: currentRevision.created,
        created_by: currentRevision.created_by,
        updatedAt: bumpRevisionUpdatedAt
          ? timestamp
          : currentRevision.updatedAt,
        // Refresh ACL fields so restore/legacy orphans cannot linger on update.
        ...childAclFields({
          createdBy: currentRevision.created_by,
          recordId: currentRevision.record_id,
        }),
        type: currentRevision.type,
        ugc_comment: currentRevision.ugc_comment,
        relationship: currentRevision.relationship,
      };
      const updated = await this.core.updateRevision(revisionDoc);
      if (bumpRecordUpdatedAt) {
        await this.core.stampRecordUpdatedAt(recordId, timestamp);
      }
      return updated;
    }

    // No AVP-map change. Still honour explicit timestamp bumps.
    let latestRevision = currentRevision;
    if (bumpRevisionUpdatedAt) {
      latestRevision = await this.core.stampRevisionUpdatedAt(
        revisionId,
        timestamp
      );
    }
    if (bumpRecordUpdatedAt) {
      await this.core.stampRecordUpdatedAt(recordId, timestamp);
    }
    return latestRevision;
  }

  /**
   * Writes one field of a record with no form open. Adds a revision on top of
   * the current head and changes that field only; its annotation and
   * attachments are kept, and derived values resolve on the next read.
   *
   * @param recordId The record to update
   * @param fieldId A field in the record's form
   * @param value The field's new value
   * @param updatedBy Who is making the change
   * @returns The new head revision
   * @throws RecordDeletedError if the record is deleted
   */
  async updateRecordField({
    recordId,
    fieldId,
    value,
    updatedBy,
  }: {
    recordId: string;
    fieldId: string;
    value: unknown;
    updatedBy: string;
  }): Promise<ExistingRevisionDBDocument> {
    const headRevisionId = await this.getCurrentRevisionId({recordId});
    const head = await this.core.getRevision(headRevisionId);
    if (
      !Array.from(fieldIdsForViewset(this.uiSpec, head.type)).includes(fieldId)
    ) {
      throw new Error(`Field "${fieldId}" is not in form "${head.type}"`);
    }

    const revision = await this.createRevision({
      recordId,
      revisionId: headRevisionId,
      createdBy: updatedBy,
    });
    // Stored values, so a computed result resolved on read is not written back
    const stored = this.extractComparableData(
      await this.hydrated.getHydratedRecord({
        recordId,
        revisionId: headRevisionId,
      })
    );
    return this.updateRevision({
      revisionId: revision._id,
      recordId,
      update: {...stored, [fieldId]: {...stored[fieldId], data: value}},
      mode: 'parent',
      updatedBy,
      bumpRevisionUpdatedAt: true,
    });
  }

  /**
   * Stamp record and revision `updatedAt` when persisted changes are newer than
   * the current stamps. Used by the form finish/flush path so a later field
   * write (for example setting location after an earlier field already stamped)
   * still moves the timestamps on.
   *
   * Newest change is the later of the revision stamp and every AVP `created`.
   * When that is ahead of either stamp, both documents are written to `now`.
   * `force` stamps even when times already match (this session wrote data).
   *
   * @returns Whether stamps were written, and the timestamp used
   */
  async stampUpdatedAtIfNewer({
    recordId,
    revisionId,
    force = false,
  }: {
    recordId: string;
    revisionId?: string;
    force?: boolean;
  }): Promise<{stamped: boolean; timestamp?: string}> {
    const record = await this.core.getRecord(recordId);
    const resolvedRevisionId =
      revisionId ?? (await this.latestHeadRevisionId(record));
    const revision = await this.core.getRevision(resolvedRevisionId);

    const avps = await Promise.all(
      Object.values(revision.avps).map(id => this.core.getAvp(id))
    );

    let newestChange = revision.updatedAt;
    for (const avp of avps) {
      if (avp.created > newestChange) {
        newestChange = avp.created;
      }
    }

    const recordStale = newestChange > record.updatedAt;
    const revisionStale = newestChange > revision.updatedAt;
    if (!force && !recordStale && !revisionStale) {
      return {stamped: false};
    }

    const timestamp = getCurrentTimestamp();
    await this.core.stampRevisionUpdatedAt(resolvedRevisionId, timestamp);
    await this.core.stampRecordUpdatedAt(recordId, timestamp);
    return {stamped: true, timestamp};
  }

  /**
   * Load a record as {@link InitialFormData} for opening an existing form
   * (`revisionId`, `formId`, field values, and record/revision context).
   *
   * Delegates to {@link getHydratedRecord} then
   * {@link initialFormDataFromHydrated}. Prefer {@link listHydratedRecords}
   * when loading a listing page.
   *
   * @param recordId - The record to load
   * @param revisionId - Specific revision; omitted → resolve head via `config`
   * @param config - Conflict behaviour for head resolution
   * @param derivedDepth - Hops already resolved to reach this record; set by
   * derived-value resolution when it reads a parent or linked record
   * @param derivedCache - Records already resolved in this list or export
   * run; set by derived-value resolution
   * @returns Form payload plus revision/form ids
   */
  async getExistingFormData({
    recordId,
    revisionId,
    config = {},
    derivedDepth = 0,
    derivedCache,
  }: {
    recordId: string;
    revisionId?: string;
    config?: Partial<HydratedRecordConfig>;
    derivedDepth?: number;
    derivedCache?: DerivedReadCache;
  }): Promise<InitialFormData> {
    // Only head reads are shared. A result resolved at this depth or
    // shallower had at least as much depth left to spend as this read.
    const shared = revisionId === undefined ? derivedCache : undefined;
    const cached = shared?.get(recordId);
    if (cached && cached.depth <= derivedDepth) {
      return cached.result;
    }
    // Grab the hydrated version
    const hydrated = await this.hydrated.getHydratedRecord({
      recordId,
      revisionId,
      config,
    });
    const formData = initialFormDataFromHydrated(hydrated);
    // A past revision shows what was saved, and stored values stand in past
    // the depth cap.
    if (
      derivedDepth > MAX_DERIVED_DEPTH ||
      !hydrated.record.heads.includes(hydrated.revision._id)
    ) {
      return formData;
    }
    const result = await this.withComputedValues({
      formData,
      recordId,
      parents: hydrated.revision.relationship?.parent ?? [],
      derivedDepth,
      derivedCache,
    });
    if (
      shared &&
      (shared.get(recordId)?.depth ?? Number.MAX_SAFE_INTEGER) > derivedDepth
    ) {
      shared.set(recordId, {depth: derivedDepth, result});
    }
    return result;
  }
  /** Form ID to HRID field; built on first use. */
  private hridFieldMap?: HridFieldMap;

  /** Overlay computed field values resolved from the record's current inputs. */
  private async withComputedValues({
    formData,
    recordId,
    parents,
    derivedDepth,
    derivedCache,
  }: {
    formData: InitialFormData;
    recordId: string;
    parents?: ReadonlyArray<{recordId: string}>;
    derivedDepth: number;
    derivedCache?: DerivedReadCache;
  }): Promise<InitialFormData> {
    const values: Record<string, unknown> = {};
    for (const [fieldName, entry] of Object.entries(formData.data)) {
      values[fieldName] = entry.data;
    }
    const updates = await resolveComputedValues({
      engine: {
        uiSpec: this.uiSpec,
        core: this.core,
        hydrated: this.hydrated,
        form: this,
      },
      recordId,
      formId: formData.formId,
      values,
      parents,
      derivedDepth,
      derivedCache,
    });
    const fieldNames = Object.keys(updates);
    if (fieldNames.length === 0) {
      return formData;
    }
    const data = {...formData.data};
    for (const fieldName of fieldNames) {
      data[fieldName] = {...data[fieldName], data: updates[fieldName]};
    }
    // The HRID follows its field, by the rule getHydratedRecord applies.
    this.hridFieldMap ??= getHridFieldMap(this.uiSpec);
    const hridFieldName = this.hridFieldMap[formData.formId];
    if (hridFieldName === undefined || !(hridFieldName in updates)) {
      return {...formData, data};
    }
    const hrid = updates[hridFieldName];
    return {
      ...formData,
      data,
      context: {
        ...formData.context,
        hrid: typeof hrid === 'string' && hrid !== '' ? hrid : recordId,
      },
    };
  }

  /**
   * Paginated list of metadata stubs plus hydrated form data.
   *
   * Uses {@link QueryOperations.listMinimalRecordMetadata} (including the
   * time index when `updatedAfter` / `updatedBefore` are set) then hydrates
   * the page with chunked `allDocs({keys})` (records + revisions, then AVPs).
   * Does **not** use {@link getHydratedRecords} (no time window) and does **not**
   * call {@link getExistingFormData} once per row (that is one GET per field).
   *
   * If one id fails to hydrate (corrupt AVP, missing revision, …), that row is
   * omitted, counted in `errorCount`, and listed in `errors` as
   * `{recordId, revisionId}`. The page still returns; `nextStartKey` comes from
   * the metadata listing so the cursor does not stall.
   *
   * @param projectId - Project id copied onto each stub
   * @param filterDeleted - Exclude soft-deleted rows (default false)
   * @param filterFunction - Optional post-join filter (e.g. permissions)
   * @param limit - Page size
   * @param startKey - Cursor from a previous `nextStartKey`
   * @param formId - Optional form/viewset filter
   * @param updatedAfter - Exclusive lower bound on `updated` (epoch ms)
   * @param updatedBefore - Exclusive upper bound on `updated` (epoch ms)
   * @returns Hydrated page; failed rows are in `errors`, cursor from the metadata list
   */
  async listHydratedRecords({
    projectId,
    filterDeleted = false,
    filterFunction,
    limit,
    startKey,
    formId,
    updatedAfter,
    updatedBefore,
  }: {
    projectId: string;
    filterDeleted?: boolean;
    filterFunction?: (rec: MinimalRecordMetadata) => boolean;
    limit?: number;
    startKey?: string;
    formId?: string;
    updatedAfter?: number;
    updatedBefore?: number;
  }): Promise<HydratedListRecordResult> {
    const listStarted = performance.now();
    const metadataResult = await this.query.listMinimalRecordMetadata({
      projectId,
      filterDeleted,
      filterFunction,
      limit,
      startKey,
      formId,
      updatedAfter,
      updatedBefore,
    });
    const listedAt = performance.now();

    // Bulk allDocs (chunked, bounded concurrency) — not N× getExistingFormData.
    // Unbounded per-record GET of every AVP saturates Couch and takes seconds.
    const hydrations = await this.hydrated.hydrateListedRecords(
      metadataResult.records
    );
    console.log(
      `[listHydratedRecords] list ${metadataResult.records.length} stubs ${(
        listedAt - listStarted
      ).toFixed(0)}ms, hydrate ${(performance.now() - listedAt).toFixed(0)}ms`
    );

    const records: HydratedListRecord[] = [];
    const errors: HydratedListHydrationError[] = [];
    // One cache for the page: a parent or linked record shared by many rows
    // is resolved once.
    const derivedCache: DerivedReadCache = new Map();
    for (const result of hydrations) {
      if (!result.ok) {
        errors.push({
          recordId: result.recordId,
          revisionId: result.revisionId,
        });
        continue;
      }
      // One row at a time: parallel parent reads would saturate Couch.
      const formData = await this.withComputedValues({
        formData: result.formData,
        recordId: result.stub.recordId,
        parents: result.formData.context.revision.relationship?.parent ?? [],
        derivedDepth: 0,
        derivedCache,
      });
      records.push({
        ...result.stub,
        formId: formData.formId,
        data: formData.data,
        context: formData.context,
        revisionId: result.stub.revisionId,
      });
    }

    return {
      records,
      count: records.length,
      errorCount: metadataResult.errorCount + errors.length,
      ...(errors.length > 0 ? {errors} : {}),
      ...(metadataResult.nextStartKey !== undefined
        ? {nextStartKey: metadataResult.nextStartKey}
        : {}),
    };
  }

  /**
   * Given a record ID, return its revision history: who created each revision,
   * when, and which fields changed in each revision. Useful for showing an
   * audit trail of changes to a record.
   *
   * The changed fields are computed by diffing each revision's AVP map against
   * its parent's: unchanged fields reuse the parent's AVP ID, so any field
   * whose AVP ID differs (or which was added or removed) is a changed field.
   *
   * @param recordId The record ID to query
   * @param record Already-loaded record (from a tree walk). When set, skips
   *   a GET and batch-fetches `record.revisions` via
   *   {@link CoreOperations.getDocumentsByIds}
   * @returns Array of revision history entries (revisionId, created,
   * createdBy, changedFields)
   */
  async getHistoryData({
    recordId,
    record,
  }: {
    recordId: string;
    record?: {revisions: readonly string[]};
  }): Promise<RevisionHistoryEntry[]> {
    const revisionIds = (record ?? (await this.core.getRecord(recordId)))
      .revisions;
    const docs = await this.core.getDocumentsByIds(
      revisionIds,
      existingRevisionDocumentSchema.parse
    );
    const revisions = revisionIds.map(id => {
      const doc = docs.get(id);
      if (!doc) {
        throw new Exceptions.DocumentNotFoundError(id);
      }
      return doc;
    });
    return revisionHistoryEntriesFromDocs(revisions);
  }

  /**
   * Paginated record list via {@link QueryOperations.getRecords}, then
   * {@link hydrateMultipleRecords} (per-record GET). No time window — use
   * {@link listHydratedRecords} when you need `updatedAfter` / `updatedBefore`.
   *
   * @param formId - Optional form type to filter by (e.g. `'SurveyArea'`)
   * @param limit - Maximum number of records to return (default 25)
   * @param startKey - Pagination cursor from a previous `nextStartKey`
   * @returns Paginated hydration results (`HydrationResult` per id)
   */
  async getHydratedRecords({
    formId,
    limit = 25,
    startKey,
  }: {
    formId?: string;
    limit?: number;
    startKey?: string;
  }): Promise<HydratedRecordQueryResult> {
    const documents = await this.query.getRecords({
      formId,
      limit,
      startKey,
    });

    return {
      hasMore: documents.hasMore,
      nextStartKey: documents.nextStartKey,
      records: await this.hydrated.hydrateMultipleRecords(
        documents.records.map(d => d._id)
      ),
    };
  }

  /**
   * For each field in `newData`, reuse, revert, create, or in-place update the
   * AVP so unchanged values keep their existing document id.
   *
   * @param currentRevision - Revision being written
   * @param newData - Incoming form field map
   * @param parentRevision - Parent revision when mode is `'parent'` (revert / first-divergence)
   * @param updatedBy - Marked as creator on newly created AVPs
   * @param config - Passed through to hydration when comparing current vs parent
   * @returns The new field → AVP id map, and whether the revision's AVP map changed
   */
  private async createOrReuseAvps({
    currentRevision,
    newData,
    parentRevision,
    updatedBy,
    config,
  }: {
    newData: FormUpdateData;
    currentRevision: ExistingRevisionDBDocument;
    parentRevision?: ExistingRevisionDBDocument;
    updatedBy: string;
    config: HydratedRecordConfig;
  }): Promise<{avpMap: Record<string, string>; changeDetected: boolean}> {
    // ===== Setup: Fetch hydrated data and prepare comparison structures =====

    const {current, parent} = await this.fetchHydratedData(
      currentRevision,
      parentRevision,
      config
    );

    // These types of strategies flag a change
    const changeStrategies: AvpStrategy[] = ['create_new', 'reuse_parent'];

    // ===== Process each field and determine AVP strategy =====

    const avpsToCreate: Array<NewAvpDBDocument> = [];
    const avpsToUpdate: Array<ExistingAvpDBDocument> = [];
    const outputAvpMap: Record<string, string> = {};
    let changeDetected = false;

    for (const [fieldname, newFieldData] of Object.entries(newData)) {
      const strategy = await this.determineAvpStrategy({
        fieldname,
        newFieldData,
        current,
        parent,
        currentRevision,
        parentRevision,
      });

      // change check
      if (changeStrategies.includes(strategy)) {
        changeDetected = true;
      }

      await this.applyAvpStrategy({
        strategy,
        fieldname,
        newFieldData,
        currentRevision,
        parentRevision,
        updatedBy,
        avpsToCreate,
        avpsToUpdate,
        outputAvpMap,
      });
    }

    // ===== Persist all AVP changes =====

    await this.bulkPutAvps(avpsToCreate);
    await this.bulkPutAvps(avpsToUpdate);

    // In-place AVP updates do not flip changeDetected. Still treat a removed
    // field (key on the old revision, absent from newData) as a change.
    if (!changeDetected) {
      // Build sets of the old/new keys
      const oldKeys = new Set(Object.keys(currentRevision.avps));
      const newKeys = new Set(Object.keys(newData));

      if (differenceSets(oldKeys, newKeys).size > 0) {
        // There is a field in the old data no longer in the new data
        changeDetected = true;
      }
    }

    return {avpMap: outputAvpMap, changeDetected};
  }

  /**
   * Hydrate current (and optional parent) revisions and flatten each into
   * `{data, annotation, attachments}` per field for equality checks.
   */
  private async fetchHydratedData(
    currentRevision: ExistingRevisionDBDocument,
    parentRevision: ExistingRevisionDBDocument | undefined,
    config: HydratedRecordConfig
  ) {
    const currentRevisionHydrated = await this.hydrated.getHydratedRecord({
      recordId: currentRevision.record_id,
      revisionId: currentRevision._id,
      config,
    });

    const parentRevisionHydrated = parentRevision
      ? await this.hydrated.getHydratedRecord({
          recordId: parentRevision.record_id,
          revisionId: parentRevision._id,
          config,
        })
      : undefined;

    const current = this.extractComparableData(currentRevisionHydrated);
    const parent = parentRevisionHydrated
      ? this.extractComparableData(parentRevisionHydrated)
      : undefined;

    return {current, parent};
  }

  /**
   * Flatten a hydrated record's fields into {@link FormDataEntry}s for
   * {@link isEqualFormData}.
   */
  private extractComparableData(
    hydratedRecord: any
  ): Record<string, FormDataEntry> {
    return dataMap({
      data: hydratedRecord.data,
      mapFn: d => ({
        data: d.data,
        annotation: d.annotations,
        attachments: d.faimsAttachments,
      }),
    });
  }

  /**
   * Determine the appropriate AVP strategy for a field based on comparing
   * new data against current and parent revisions.
   */
  private async determineAvpStrategy({
    fieldname,
    newFieldData,
    current,
    parent,
    currentRevision,
    parentRevision,
  }: {
    fieldname: string;
    newFieldData: FormDataEntry;
    current: Record<string, FormDataEntry>;
    parent?: Record<string, FormDataEntry>;
    currentRevision: ExistingRevisionDBDocument;
    parentRevision?: ExistingRevisionDBDocument;
  }): Promise<AvpStrategy> {
    const existsInCurrent = fieldname in current;
    const existsInParent = parent && fieldname in parent;

    // Case 1: Field is new (not in current revision)
    if (!existsInCurrent) {
      return this.handleNewField(
        newFieldData,
        existsInParent ? parent[fieldname] : undefined
      );
    }

    // Case 2: Field exists in current revision
    const currentFieldData = current[fieldname];
    const hasChanged = !(await this.isEqualFormData(
      currentFieldData,
      newFieldData
    ));

    if (!hasChanged) {
      // Field unchanged - reuse existing AVP
      return 'reuse_current';
    }

    // Field has changed - determine how to handle the change
    return this.handleChangedField({
      newFieldData,
      currentRevision,
      parentRevision,
      parentFieldData: existsInParent ? parent[fieldname] : undefined,
      fieldname,
    });
  }

  /**
   * Determine strategy for a field that doesn't exist in the current revision.
   */
  private async handleNewField(
    newFieldData: FormDataEntry,
    parentFieldData?: FormDataEntry
  ): Promise<AvpStrategy> {
    // If no parent or field doesn't exist in parent, create new AVP
    if (!parentFieldData) {
      return 'create_new';
    }

    // If parent has identical data, reuse parent's AVP (user is "reverting")
    if (await this.isEqualFormData(parentFieldData, newFieldData)) {
      return 'reuse_parent';
    }

    // Parent has different data, create new AVP
    return 'create_new';
  }

  /**
   * Determine strategy for a field that exists in current revision but has changed.
   */
  private async handleChangedField({
    newFieldData,
    currentRevision,
    parentRevision,
    parentFieldData,
    fieldname,
  }: {
    newFieldData: FormDataEntry;
    currentRevision: ExistingRevisionDBDocument;
    parentRevision?: ExistingRevisionDBDocument;
    parentFieldData?: FormDataEntry;
    fieldname: string;
  }): Promise<AvpStrategy> {
    // If new data matches parent, reuse parent's AVP (user is "reverting")
    if (
      parentFieldData &&
      (await this.isEqualFormData(parentFieldData, newFieldData))
    ) {
      return 'reuse_parent';
    }

    // Determine if we need a new AVP or can update in-place
    const shouldCreateNew = await this.shouldCreateNewAvp(
      currentRevision,
      parentRevision,
      fieldname
    );

    if (shouldCreateNew) {
      return 'create_new';
    } else {
      return 'update_inplace';
    }
  }

  /**
   * Determine if we should create a new AVP or update the existing one in-place.
   *
   * We create a new AVP when:
   * - There's no parent revision (first edit), OR
   * - The current AVP ID matches the parent's AVP ID (not yet diverged)
   *
   * We update in-place when:
   * - The current AVP ID differs from parent's (already diverged in a previous edit)
   */
  private async shouldCreateNewAvp(
    currentRevision: ExistingRevisionDBDocument,
    parentRevision: ExistingRevisionDBDocument | undefined,
    fieldname: string
  ): Promise<boolean> {
    if (!parentRevision) {
      // No parent - we can update in-place
      return false;
    }

    const currentAvpId = currentRevision.avps[fieldname];
    const parentAvpId = parentRevision.avps[fieldname];

    // If AVP IDs match, this is the first divergence - create new AVP
    // If AVP IDs differ, we've already diverged - update in-place
    return currentAvpId === parentAvpId;
  }

  /**
   * Mutate `outputAvpMap` / the create-or-update batches according to
   * {@link AvpStrategy}. Does not persist; {@link bulkPutAvps} runs after.
   */
  private async applyAvpStrategy({
    strategy,
    fieldname,
    newFieldData,
    currentRevision,
    parentRevision,
    updatedBy,
    avpsToCreate,
    avpsToUpdate,
    outputAvpMap,
  }: {
    strategy: AvpStrategy;
    fieldname: string;
    newFieldData: FormDataEntry;
    currentRevision: ExistingRevisionDBDocument;
    parentRevision?: ExistingRevisionDBDocument;
    updatedBy: string;
    avpsToCreate: Array<NewAvpDBDocument>;
    avpsToUpdate: Array<ExistingAvpDBDocument>;
    outputAvpMap: Record<string, string>;
  }) {
    if (strategy === 'reuse_current') {
      // No changes needed, just reference the existing AVP
      outputAvpMap[fieldname] = currentRevision.avps[fieldname];
    } else if (strategy === 'reuse_parent') {
      if (!parentRevision) {
        throw new Error(
          'Cannot apply the reuse_parent AVP strategy when parentRevision is not provided.'
        );
      }
      // Reference the parent's AVP (user reverted to previous version)
      outputAvpMap[fieldname] = parentRevision.avps[fieldname];
    } else if (strategy === 'create_new') {
      // Create a new AVP document
      const newAvp = this.buildNewAvp(
        fieldname,
        newFieldData,
        currentRevision,
        updatedBy
      );
      avpsToCreate.push(newAvp);
      outputAvpMap[fieldname] = newAvp._id;
    } else if (strategy === 'update_inplace') {
      // Update existing AVP in-place
      const currentAvpId = currentRevision.avps[fieldname];
      const updatedAvp = await this.buildUpdatedAvp(currentAvpId, newFieldData);
      avpsToUpdate.push(updatedAvp);
      outputAvpMap[fieldname] = currentAvpId;
    }
  }

  /**
   * Allocate a new AVP id and populate it from form data. Field `type` comes
   * from the UI spec (`type-returned`), or {@link UNKNOWN_TYPE_FALLBACK}.
   */
  private buildNewAvp(
    fieldname: string,
    data: FormDataEntry,
    currentRevision: ExistingRevisionDBDocument,
    updatedBy: string
  ): NewAvpDBDocument {
    const fieldType =
      this.uiSpec.fields[fieldname]?.['type-returned'] ?? UNKNOWN_TYPE_FALLBACK;

    return {
      _id: generateAvpID(),
      avp_format_version: 1,
      created: getCurrentTimestamp(),
      created_by: updatedBy,
      ...childAclFields({
        createdBy: updatedBy,
        recordId: currentRevision.record_id,
      }),
      record_id: currentRevision.record_id,
      revision_id: currentRevision._id,
      type: fieldType,
      annotations: data.annotation,
      data: data.data,
      faims_attachments: data.attachments?.map(a => ({
        filename: a.filename,
        attachment_id: a.attachmentId,
        file_type: a.fileType,
      })),
    };
  }

  /**
   * Fetch an existing AVP and apply new value/annotation/attachments.
   * Refreshes `created` so finish/flush can see this write as newer than
   * the last record/revision stamp.
   */
  private async buildUpdatedAvp(
    avpId: string,
    newData: FormDataEntry
  ): Promise<ExistingAvpDBDocument> {
    const currentAvp = await this.core.getAvp(avpId);

    return {
      ...currentAvp,
      // In-place writes keep the AVP id; refresh created so finish/flush can
      // see this change as newer than the last record/revision stamp.
      created: getCurrentTimestamp(),
      // Refresh ACL fields on in-place AVP updates (clean path; repairs orphans).
      ...childAclFields({
        createdBy: currentAvp.created_by,
        recordId: currentAvp.record_id,
      }),
      annotations: newData.annotation,
      data: newData.data,
      faims_attachments: newData.attachments?.map(a => ({
        attachment_id: a.attachmentId,
        file_type: a.fileType,
        filename: a.filename,
      })),
    };
  }

  /**
   * Deep-compare two form field entries (value, annotation, and attachments)
   * via {@link isEqualFAIMS}.
   */
  private async isEqualFormData(
    a: FormDataEntry,
    b: FormDataEntry
  ): Promise<boolean> {
    return (
      (await isEqualFAIMS(a.data, b.data)) &&
      (await isEqualFAIMS(a.annotation, b.annotation)) &&
      (await isEqualFAIMS(a.attachments, b.attachments))
    );
  }

  /**
   * Bulk create AVPs
   *
   * @param avps - Array of AVP documents to create
   * @throws Error if bulk operation fails
   */
  private async bulkPutAvps(avps: Array<AvpDBDocument>): Promise<void> {
    if (avps.length === 0) {
      return;
    }

    // Use PouchDB bulkDocs for efficiency
    const db = this.core.db;
    await db.bulkDocs(avps);
  }

  /**
   * Update Record document's heads and revisions arrays after creating new
   * revision. Removes old head, adds new head, and maintains complete revision
   * history.
   *
   * @param params.recordId - The record ID to update
   * @param params.oldHeadId - The old head revision ID to remove
   * @param params.newHeadId - The new head revision ID to add
   * @throws Error if record update fails
   */
  private async updateRecordHeads({
    recordId,
    oldHeadId,
    newHeadId,
    updatedAt,
  }: {
    recordId: string;
    oldHeadId: string;
    newHeadId: string;
    /** When omitted, stamped as now. Always written — this is a head fork. */
    updatedAt?: string;
  }): Promise<void> {
    const record = await this.core.getRecord(recordId);

    // Add new head, remove old head
    const heads = new Set(record.heads);
    heads.add(newHeadId);
    heads.delete(oldHeadId);

    // Add new revision to complete history
    const revisions = new Set(record.revisions);
    revisions.add(newHeadId);

    // Sort for consistency
    const updatedRecord: ExistingRecordDBDocument = {
      ...record,
      heads: Array.from(heads).sort(),
      revisions: Array.from(revisions).sort(),
      updatedAt: updatedAt ?? getCurrentTimestamp(),
    };

    await this.core.updateRecord(updatedRecord);
  }
}

/**
 * Query operations for efficient bulk data retrieval.
 * Uses optimised views that emit only necessary fields to avoid full document fetches.
 */
class QueryOperations {
  constructor(private readonly db: DatabaseInterface) {}

  /**
   * List revision metadata using the optimised `index/revisionMetadata` view.
   * Returns only essential fields (created, createdBy, deleted, relationship)
   * without fetching full revision documents.
   *
   * When `keys` is set, those revision ids are fetched and range/`limit` are
   * ignored (used to join a page of record heads).
   *
   * @param options.startKey - Optional start key for pagination
   * @param options.endKey - Optional end key for filtering
   * @param options.limit - Maximum number of results (default: no limit)
   * @param options.descending - Whether to return results in descending order (default: false)
   * @param options.keys - Fetch only these revision ids (e.g. a page of heads)
   * @returns Minimal revision metadata for the matched rows
   */
  async listRevisionMetadata(
    options: {
      startKey?: string;
      endKey?: string;
      limit?: number;
      descending?: boolean;
      /** When set, fetch only these revision IDs (e.g. for a page of records). */
      keys?: string[];
    } = {}
  ): Promise<RevisionMetadataQueryResult> {
    const {
      startKey,
      endKey,
      limit,
      descending = false,
      keys: keysOpt,
    } = options;

    const viewResult = await this.db.query<MinimalRevisionMetadataInternal>(
      'index/revisionMetadata',
      {
        include_docs: true,
        ...(keysOpt !== undefined && keysOpt.length > 0
          ? {keys: keysOpt}
          : {
              ...(startKey !== undefined ? {startkey: startKey} : {}),
              ...(endKey !== undefined ? {endkey: endKey} : {}),
              ...(limit !== undefined ? {limit} : {}),
              descending,
            }),
      }
    );

    const revisions = viewResult.rows.map(row => ({
      _id: row.id,
      ...toMinimalRevisionMetadata(row.value),
    }));

    return {
      revisions,
      count: revisions.length,
    };
  }

  /**
   * Query records with optional filtering by form type and pagination.
   * Uses the `index/record` view. `formId` is applied after the page is
   * fetched, so a filtered page can be shorter than `limit`.
   *
   * @param formId - Optional form type to filter by (e.g. `'SurveyArea'`)
   * @param limit - Maximum number of records to return (default 25)
   * @param startKey - Pagination cursor from a previous `nextStartKey`
   * @returns Paginated record documents (`hasMore` / `nextStartKey` from the unfiltered page)
   */
  async getRecords({
    formId,
    limit = 25,
    startKey,
  }: {
    formId?: string;
    limit?: number;
    startKey?: string;
  }): Promise<RecordQueryResult> {
    // Query the record index view
    const viewResult = await this.db.query<RecordDBDocument>('index/record', {
      include_docs: true,
      attachments: false,
      // Fetch more than we need to determine if more records
      limit: limit + 1,
      ...(startKey ? {startkey: startKey, skip: 1} : {}),
    });

    // Determine pagination (if we got more than the requested limit)
    const hasMore = viewResult.rows.length > limit;

    // Strip off the final if needed
    let pageRows = hasMore ? viewResult.rows.slice(0, -1) : viewResult.rows;

    // Filter by formId if specified
    if (formId) {
      pageRows = pageRows.filter(row => row.doc?.type === formId);
    }

    const nextStartKey = hasMore
      ? viewResult.rows[viewResult.rows.length - 1].id
      : undefined;

    // Build record summaries
    const records: RecordQueryResult['records'] = [];

    for (const row of pageRows) {
      try {
        records.push(recordDocumentSchema.parse(row.doc));
      } catch (e) {
        // Fall back to record ID if hydration fails
        console.error(
          'Failed record validation for record with ID',
          row.id,
          'Error',
          e
        );
        // skipping
        continue;
      }
    }

    return {
      records,
      hasMore,
      nextStartKey,
    };
  }

  /**
   * List minimal record metadata for listing pages.
   * Uses optimised views to avoid fetching full documents where possible.
   *
   * When limit or startKey are provided, paginates at the DB: only a page of
   * records and their revision metadata is fetched. Otherwise fetches all
   * records and all revision metadata (legacy behaviour).
   *
   * `updated` comes from the record's `updatedAt` (no date join). The revision
   * metadata fetch is kept for deleted, relationship, and updatedBy.
   *
   * @param projectId - The project identifier
   * @param options.recordIds - Optional array of specific record IDs to retrieve
   * @param options.filterDeleted - Whether to exclude deleted records (default: false)
   * @param options.filterFunction - Custom optional filter function e.g. permissions
   * @param options.limit - Max records to return (DB-level pagination when used with startKey)
   * @param options.startKey - Cursor for next page (recordId, or JSON [updatedMs, recordId] when time-filtered)
   * @param options.formId - Optional form type filter (applied after join when paginating)
   * @param options.updatedAfter - Exclusive lower bound on record.updatedAt (epoch ms)
   * @param options.updatedBefore - Exclusive upper bound on record.updatedAt (epoch ms)
   *
   * @returns Minimal record metadata for listing pages; nextStartKey set when more results exist
   */
  async listMinimalRecordMetadata({
    projectId,
    recordIds,
    filterDeleted = false,
    filterFunction,
    limit,
    startKey,
    formId,
    updatedAfter,
    updatedBefore,
  }: {
    projectId: string;
    recordIds?: string[];
    filterDeleted?: boolean;
    filterFunction?: (rec: MinimalRecordMetadata) => boolean;
    limit?: number;
    startKey?: string;
    formId?: string;
    updatedAfter?: number;
    updatedBefore?: number;
  }): Promise<MinimalRecordMetadataResult> {
    let errorCount = 0;
    const usePagination =
      ((limit !== undefined && limit !== null) ||
        (startKey !== undefined && startKey !== '')) &&
      recordIds === undefined;
    const timeFilter = {updatedAfter, updatedBefore};
    const useTimeIndex = hasUpdatedTimeFilter(timeFilter);

    const startTime = performance.now();

    // Fetch a page (or all) of records, then only those records' head revision metadata.
    let recordViewResult: PouchDB.Query.Response<RecordDBDocument>;
    let revisionMetadataResult: RevisionMetadataQueryResult;
    let timeNextStartKey: string | undefined;

    if (useTimeIndex) {
      const pageSize = usePagination ? (limit ?? 25) : undefined;
      const timed = await queryRecordIdsByUpdated({
        dataDb: this.db,
        updatedAfter,
        updatedBefore,
        limit: pageSize,
        startKey: usePagination ? startKey : undefined,
      });
      timeNextStartKey = timed.nextStartKey;
      let timedIds = timed.recordIds;
      if (recordIds) {
        const allowed = new Set(recordIds);
        timedIds = timedIds.filter(id => allowed.has(id));
      }
      recordViewResult =
        timedIds.length > 0
          ? await this.db.query<RecordDBDocument>('index/record', {
              include_docs: true,
              keys: timedIds,
            })
          : {rows: [], total_rows: 0, offset: 0};
      const ordered = new Map(
        recordViewResult.rows.map(row => [row.id, row] as const)
      );
      recordViewResult = {
        ...recordViewResult,
        rows: timedIds
          .map(id => ordered.get(id))
          .filter((row): row is (typeof recordViewResult.rows)[number] =>
            Boolean(row)
          ),
      };
      const headRevisionIds = recordViewResult.rows
        .map(row => row.doc?.heads?.[0])
        .filter((id): id is string => id !== undefined && id !== null);
      revisionMetadataResult =
        headRevisionIds.length > 0
          ? await this.listRevisionMetadata({keys: headRevisionIds})
          : {revisions: [], count: 0};
    } else if (usePagination) {
      // Pagination path: fetch only a page of records, then revision metadata for those heads only
      const pageSize = limit ?? 25;
      recordViewResult = await this.db.query<RecordDBDocument>('index/record', {
        include_docs: true,
        limit: pageSize + 1,
        ...(startKey !== undefined && startKey !== ''
          ? {startkey: startKey, skip: 1}
          : {}),
      });
      const headRevisionIds = recordViewResult.rows
        .map(row => row.doc?.heads?.[0])
        .filter((id): id is string => id !== undefined && id !== null);
      revisionMetadataResult = await this.listRevisionMetadata({
        keys: headRevisionIds,
      });
    } else {
      // Legacy path: fetch records (all or by keys), then only their revision metadata
      recordViewResult = await this.db.query<RecordDBDocument>('index/record', {
        include_docs: true,
        ...(recordIds ? {keys: recordIds} : {}),
      });
      const headRevisionIds = recordViewResult.rows
        .map(row => row.doc?.heads?.[0])
        .filter((id): id is string => id !== undefined && id !== null);
      revisionMetadataResult =
        headRevisionIds.length > 0
          ? await this.listRevisionMetadata({keys: headRevisionIds})
          : {revisions: [], count: 0};
    }

    console.log(
      `[listMinimalRecordMetadata] revision/record query ${(
        performance.now() - startTime
      ).toFixed(2)}ms`
    );

    // Step 3: Build revision metadata lookup map
    const revisionMetadataMap = new Map<string, MinimalRevisionMetadata>();
    for (const rev of revisionMetadataResult.revisions) {
      revisionMetadataMap.set(rev._id, rev);
    }

    // Step 4: Join records with revision metadata
    const records: MinimalRecordMetadata[] = [];

    for (const row of recordViewResult.rows) {
      const record = row.doc;

      if (!record) {
        errorCount++;
        continue;
      }

      // Get head revision ID
      const revisionId = record.heads[0];
      if (!revisionId) {
        console.warn(`Record ${record._id} has no heads[0], skipping`);
        errorCount++;
        continue;
      }

      // Look up revision metadata
      const revisionMeta = revisionMetadataMap.get(revisionId);
      if (!revisionMeta) {
        console.warn(
          `Revision ${revisionId} not found for record ${record._id}, skipping`
        );
        errorCount++;
        continue;
      }

      // Apply deleted filter
      if (filterDeleted && revisionMeta.deleted) {
        continue;
      }

      records.push({
        projectId,
        recordId: record._id,
        revisionId,
        created: new Date(record.created),
        createdBy: record.created_by,
        updated: new Date(record.updatedAt),
        updatedBy: revisionMeta.createdBy,
        conflicts: record.heads.length > 1,
        deleted: revisionMeta.deleted ?? false,
        type: record.type,
        relationship: revisionMeta.relationship,
        planReference: record.planReference,
      });
    }

    let filteredRecords = filterFunction
      ? records.filter(filterFunction)
      : records;

    if (formId) {
      filteredRecords = filteredRecords.filter(r => r.type === formId);
    }

    // Id-index order matches emit(doc._id). Time-index cursor is JSON [ms, id].
    let nextStartKey: string | undefined;
    if (useTimeIndex) {
      nextStartKey = timeNextStartKey;
    } else if (
      usePagination &&
      limit !== undefined &&
      limit !== null &&
      recordViewResult.rows.length > limit
    ) {
      nextStartKey = recordViewResult.rows[limit].id;
    }
    const pageRecords =
      !useTimeIndex &&
      usePagination &&
      limit !== undefined &&
      limit !== null &&
      filteredRecords.length > limit
        ? filteredRecords.slice(0, limit)
        : filteredRecords;

    return {
      records: pageRecords,
      count: pageRecords.length,
      errorCount,
      ...(nextStartKey !== undefined ? {nextStartKey} : {}),
    };
  }

  /**
   * Search for records where AVP data matches a regular expression.
   * Returns minimal record metadata for matching records.
   *
   * This:
   * 1. Queries AVP documents where data matches the regex
   * 2. Deduplicates to unique record IDs
   * 3. Fetches minimal metadata for those records
   *
   * @param projectId - The project identifier
   * @param options.regex - Regular expression pattern to match against AVP data
   * @param options.filterDeleted - Whether to exclude deleted records (default: false)
   * @param options.filterFunction - Custom optional filter function e.g. permissions
   * @param options.batchSize - Batch size for AVP queries (default: 100)
   * @param options.caseInsensitive - Whether the regex match is case insensitive (default: false)
   *
   * @returns Search results with minimal record metadata
   */
  async searchRecordsByRegex({
    projectId,
    regex,
    filterDeleted = false,
    filterFunction,
    batchSize = 100,
    caseInsensitive = false,
  }: {
    projectId: string;
    regex: string;
    filterDeleted?: boolean;
    filterFunction?: (rec: MinimalRecordMetadata) => boolean;
    batchSize?: number;
    caseInsensitive?: boolean;
  }): Promise<RecordSearchResult> {
    const startTime = performance.now();

    // Step 1: Find AVP documents with matching data
    const matchingRecordIds = await this.findAvpRecordIdsByRegex({
      regex,
      batchSize,
      caseInsensitive,
    });

    console.log(
      `[searchRecordsByRegex] search query ${(
        performance.now() - startTime
      ).toFixed(2)}ms`
    );

    // Step 2: If no matches, return early
    if (matchingRecordIds.recordIds.length === 0) {
      return {
        records: [],
        count: 0,
        errorCount: 0,
        searchPattern: regex,
        avpMatchCount: 0,
      };
    }

    // Step 3: Get minimal metadata for matching records
    const metadataResult = await this.listMinimalRecordMetadata({
      projectId,
      recordIds: matchingRecordIds.recordIds,
      filterDeleted,
      filterFunction,
    });

    return {
      ...metadataResult,
      searchPattern: regex,
      avpMatchCount: matchingRecordIds.avpMatchCount,
    };
  }

  /**
   * Find record IDs from AVP documents where data matches a regex.
   * Handles pagination internally and deduplicates results.
   *
   * @param options.regex - Regular expression pattern to match
   * @param options.batchSize - Batch size for queries (default: 100)
   * @param options.caseInsensitive - Compile the regex with the 'i' flag (default: false)
   *
   * @returns Deduplicated record IDs and match count
   */
  private async findAvpRecordIdsByRegex({
    regex,
    batchSize = 100,
    caseInsensitive = false,
  }: {
    regex: string;
    batchSize?: number;
    caseInsensitive?: boolean;
  }): Promise<{recordIds: string[]; avpMatchCount: number}> {
    const recordIdSet = new Set<string>();
    let skip = 0;
    let totalAvpMatches = 0;
    let batchCount: number;

    const pattern = new RegExp(regex, caseInsensitive ? 'i' : undefined);

    // pouchdb can't match a regex case insensitively
    //  so we perform client-side filtering of the records.
    const matchesData = (value: unknown): boolean => {
      if (typeof value === 'string') {
        return pattern.test(value);
      }
      if (Array.isArray(value)) {
        return value.some(
          entry => typeof entry === 'string' && pattern.test(entry)
        );
      }
      return false;
    };

    // Query in batches since find requires a limit argument
    do {
      const result = await (
        this.db as DatabaseInterface<
          Pick<ExistingAvpDBDocument, 'record_id' | 'data'>
        >
      ).find({
        selector: {
          avp_format_version: 1,
        },
        // Fetch both fields so matching can happen client-side.
        fields: ['record_id', 'data'],
        limit: batchSize,
        skip,
      });

      batchCount = result.docs.length;

      for (const doc of result.docs) {
        const avp = doc;
        if (!matchesData(avp.data)) continue;
        totalAvpMatches += 1;
        if (avp.record_id) {
          recordIdSet.add(avp.record_id);
        }
      }

      skip += batchSize;
    } while (
      // Keep looping until we find a batch with < requested limit
      batchCount === batchSize
    );

    return {
      recordIds: Array.from(recordIdSet),
      avpMatchCount: totalAvpMatches,
    };
  }
}
