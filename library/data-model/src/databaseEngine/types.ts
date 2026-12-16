// SPDX-License-Identifier: Apache-2.0
import {z} from 'zod';
import {INPUT_LIMITS} from '../inputLimits';

// ============================================================================
// Common Schemas
// ============================================================================

const newPouchDBDocumentSchema = z.object({
  _id: z.string(),
});

const pouchDBDocumentSchema = newPouchDBDocumentSchema.extend({
  _rev: z.string().optional(),
});

const existingPouchDBDocumentSchema = newPouchDBDocumentSchema.extend({
  _rev: z.string(),
});

export type ExistingPouchDocument = z.infer<
  typeof existingPouchDBDocumentSchema
>;
export type NewPouchDocument = z.infer<typeof newPouchDBDocumentSchema>;

// ============================================================================
// Record Document
// ============================================================================
// Schema versions track DATA ACL support (migrations target v3).
// On-disk `record_format_version` remains a numeric format marker; ACL fields
// are added by DATA v2→v3 and on write (`_design/faims_acl_shape` validates
// child inheritance).
//
// `acl:creator` / `acl:inherit` stay **optional on parse** even for the
// post-ACL shape. Write paths always populate them via `recordAclFields` /
// `childAclFields`. With `ACL_REQUIRE_CREATOR=true`, the proxy `_design/acl`
// validate_doc_update rejects non-admin creates without `acl:creator` — but
// read schemas must still accept:
//   - pre-migration fixtures and server docs mid-migrate
//   - leftover IndexedDB docs on clients that synced before proxy adoption
// Making these required would throw in engine `.parse()` on those leftovers.
// See docs/developer/docs/source/markdown/Authorisation/SyncAccessControl.md.

/** Pre-ACL record fields (no couch-auth-proxy `acl:creator`). */
export const v1RecordDBFieldsSchema = z
  .object({
    record_format_version: z.number(),
    created: z.iso.datetime(),
    created_by: z.string(),
    /** When the current head was last created, replaced, or finish/flush-stamped. */
    updatedAt: z.iso.datetime(),
    revisions: z.array(z.string()),
    heads: z.array(z.string()),
    type: z.string(),
    // Optional plan reference for records created as part of a plan execution (e.g., List of Records)
    // Might need to be an array if a record can be part of multiple plans in the future but for
    // now we'll keep it simple and allow only one plan reference per record.
    planReference: z.string().optional(),
  })
  .strict();

export type V1RecordDBFields = z.infer<typeof v1RecordDBFieldsSchema>;

/**
 * Post-ACL record fields. Keep in sync with DATA v2→v3 migration /
 * `recordAclFields`. `acl:creator` optional on parse — see module note above.
 */
export const v2RecordDBFieldsSchema = v1RecordDBFieldsSchema.extend({
  /** couch-auth-proxy ACL owner (r/w/d). Set on write; optional on read. */
  'acl:creator': z.string().min(1).optional(),
});

export type V2RecordDBFields = z.infer<typeof v2RecordDBFieldsSchema>;
export type RecordDBFields = V2RecordDBFields;
export const recordDBFieldsSchema = v2RecordDBFieldsSchema;

export const newRecordDocumentSchema = newPouchDBDocumentSchema.merge(
  v2RecordDBFieldsSchema
);

export const recordDocumentSchema = pouchDBDocumentSchema.merge(
  v2RecordDBFieldsSchema
);

export const existingRecordDocumentSchema = existingPouchDBDocumentSchema.merge(
  v2RecordDBFieldsSchema
);

export type NewRecordDBDocument = z.infer<typeof newRecordDocumentSchema>;
export type RecordDBDocument = z.infer<typeof recordDocumentSchema>;
export type ExistingRecordDBDocument = z.infer<
  typeof existingRecordDocumentSchema
>;

// ============================================================================
// Revision Document
// ============================================================================

export const relationshipInstanceSchema = z.object({
  record_id: z.string(),
  field_id: z.string(),
  relation_type_vocabPair: z.tuple([z.string(), z.string()]).or(z.tuple([])),
});
export type RelationshipInstance = z.infer<typeof relationshipInstanceSchema>;

/**
 * One RelatedRecordSelector link as stored in an AVP `data` value (revision field map).
 * Same shape as {@link relationshipInstanceSchema} except `field_id` is omitted (that
 * appears on `revision.relationship` for the inverse link, not in the forward field blob).
 */
export const relatedRecordFieldAvpEntrySchema = relationshipInstanceSchema
  .omit({field_id: true})
  .extend({
    project_id: z.string().optional(),
  })
  .passthrough();
export type RelatedRecordFieldAvpEntry = z.infer<
  typeof relatedRecordFieldAvpEntrySchema
>;

/** AVP payload for a RelatedRecord field: a single link or a list of links. */
export const relatedRecordFieldAvpValueSchema = z.union([
  z.array(relatedRecordFieldAvpEntrySchema),
  relatedRecordFieldAvpEntrySchema,
]);
export type RelatedRecordFieldAvpValue = z.infer<
  typeof relatedRecordFieldAvpValueSchema
>;

/**
 * Flattens a RelatedRecord AVP value ({@link relatedRecordFieldAvpValueSchema}:
 * a single link or a list of links) into a list of entries.
 */
export function relatedRecordAvpEntries<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value];
}

// Revision relationship field can be either a list or singleton entry
export const relationshipSchema = z.object({
  parent: z
    .union([relationshipInstanceSchema, z.array(relationshipInstanceSchema)])
    .optional(),
  linked: z
    .union([relationshipInstanceSchema, z.array(relationshipInstanceSchema)])
    .optional(),
});
export type RecordRelationship = z.infer<typeof relationshipSchema>;

/** Pre-ACL revision fields (no couch-auth-proxy `acl:creator` / `acl:inherit`). */
export const v1RevisionDBFieldsSchema = z
  .object({
    revision_format_version: z.number(),
    avps: z.record(z.string(), z.string()),
    record_id: z.string(),
    parents: z.array(z.string()),
    created: z.iso.datetime(),
    created_by: z.string(),
    /** When this revision document was last written (AVP map or in-place bump). */
    updatedAt: z.iso.datetime(),
    type: z.string(),
    ugc_comment: z.string().optional(),
    relationship: relationshipSchema.optional(),
    deleted: z.boolean().optional(),
  })
  .strict();

export type V1RevisionDBFields = z.infer<typeof v1RevisionDBFieldsSchema>;

/**
 * Post-ACL revision fields. Keep in sync with DATA v2→v3 migration /
 * `childAclFields`. ACL fields optional on parse — see record schema note.
 */
export const v2RevisionDBFieldsSchema = v1RevisionDBFieldsSchema.extend({
  /** couch-auth-proxy ACL creator. Set on write; optional on read. */
  'acl:creator': z.string().min(1).optional(),
  /**
   * couch-auth-proxy ACL inherit-from doc id (record doc id). Distinct from
   * `parents` (revision DAG) and `relationship.parent` (form links). Optional
   * on read.
   */
  'acl:inherit': z.string().min(1).optional(),
});

export type V2RevisionDBFields = z.infer<typeof v2RevisionDBFieldsSchema>;
export type RevisionDBFields = V2RevisionDBFields;
export const revisionDBFieldsSchema = v2RevisionDBFieldsSchema;

export const newRevisionDocumentSchema = newPouchDBDocumentSchema.merge(
  v2RevisionDBFieldsSchema
);

export const revisionDocumentSchema = pouchDBDocumentSchema.merge(
  v2RevisionDBFieldsSchema
);

export const existingRevisionDocumentSchema =
  existingPouchDBDocumentSchema.merge(v2RevisionDBFieldsSchema);

export type NewRevisionDBDocument = z.infer<typeof newRevisionDocumentSchema>;
export type RevisionDBDocument = z.infer<typeof revisionDocumentSchema>;
export type ExistingRevisionDBDocument = z.infer<
  typeof existingRevisionDocumentSchema
>;

// ============================================================================
// AVP (Attribute-Value-Pair) Document
// ============================================================================

export const annotationsSchema = z.object({
  annotation: z.string(),
  uncertainty: z.boolean(),
});

export type RecordAnnotations = z.infer<typeof annotationsSchema>;

export const attachmentSchema = z.object({
  attachment_id: z.string(),
  filename: z.string(),
  file_type: z.string(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** Pre-ACL AVP fields (no couch-auth-proxy `acl:creator` / `acl:inherit`). */
export const v1AvpDBFieldsSchema = z
  .object({
    avp_format_version: z.number(),
    type: z.string(),
    data: z.unknown(),
    revision_id: z.string(),
    record_id: z.string(),
    annotations: annotationsSchema.optional(),
    created: z.iso.datetime(),
    created_by: z.string(),
    faims_attachments: z.array(attachmentSchema).optional(),
  })
  .strict();

export type V1AvpDBFields = z.infer<typeof v1AvpDBFieldsSchema>;

/**
 * Post-ACL AVP fields. Keep in sync with DATA v2→v3 migration /
 * `childAclFields`. ACL fields optional on parse — see record schema note.
 */
export const v2AvpDBFieldsSchema = v1AvpDBFieldsSchema.extend({
  /** couch-auth-proxy ACL creator. Set on write; optional on read. */
  'acl:creator': z.string().min(1).optional(),
  /** couch-auth-proxy ACL inherit-from doc id (record doc id). Optional on read. */
  'acl:inherit': z.string().min(1).optional(),
});

export type V2AvpDBFields = z.infer<typeof v2AvpDBFieldsSchema>;
export type AvpDBFields = V2AvpDBFields;
export const avpDBFieldsSchema = v2AvpDBFieldsSchema;

export const newAvpDocumentSchema =
  newPouchDBDocumentSchema.merge(v2AvpDBFieldsSchema);

export const avpDocumentSchema =
  pouchDBDocumentSchema.merge(v2AvpDBFieldsSchema);

export const existingAvpDocumentSchema =
  existingPouchDBDocumentSchema.merge(v2AvpDBFieldsSchema);

export type NewAvpDBDocument = z.infer<typeof newAvpDocumentSchema>;
export type AvpDBDocument = z.infer<typeof avpDocumentSchema>;
export type ExistingAvpDBDocument = z.infer<typeof existingAvpDocumentSchema>;

// ============================================================================
// Attachment Schemas
// ============================================================================

// Encoded attachment (stub version - as stored in CouchDB after upload)
export const encodedAttachmentSchema = z.object({
  content_type: z.string(),
  revpos: z.number(),
  digest: z.string(),
  length: z.number(),
  stub: z.literal(true),
});
export type EncodedAttachment = z.infer<typeof encodedAttachmentSchema>;

// Pending attachment (with data - for PUT operations)
export const pendingAttachmentSchema = z.object({
  content_type: z.string(),
  // Base64 encoded data
  data: z.string(),
});
export type PendingAttachment = z.infer<typeof pendingAttachmentSchema>;

// ============================================================================
// Attachment Document Base
// ============================================================================

/** Pre-ACL attachment base fields (no couch-auth-proxy ACL fields). */
const v1AttachmentDBFieldsBaseSchema = z.object({
  attach_format_version: z.number(),
  // This is optional - old records know this, but new ones don't need to. It's
  // exposing too much information about the AVP layer storage mechanism and
  // makes fields which require storing attachments very tricky to cleanly
  // implement.
  avp_id: z.string().optional(),
  revision_id: z.string(),
  record_id: z.string(),
  created: z.iso.datetime(),
  created_by: z.string(),
  filename: z.string(),
});

/**
 * Post-ACL attachment base. Keep in sync with DATA v2→v3 migration /
 * `childAclFields`. ACL fields optional on parse — see record schema note.
 */
const v2AttachmentDBFieldsBaseSchema = v1AttachmentDBFieldsBaseSchema.extend({
  /** couch-auth-proxy ACL creator. Set on write; optional on read. */
  'acl:creator': z.string().min(1).optional(),
  /** couch-auth-proxy ACL inherit-from doc id (record doc id). Optional on read. */
  'acl:inherit': z.string().min(1).optional(),
});

/** Pre-ACL encoded attachment document fields. */
export const v1AttachmentDBFieldsSchema = v1AttachmentDBFieldsBaseSchema
  .extend({
    _attachments: z.record(z.string(), encodedAttachmentSchema),
  })
  .strict();
export type V1AttachmentDBFields = z.infer<typeof v1AttachmentDBFieldsSchema>;

/** Post-ACL encoded attachment document fields. */
export const v2AttachmentDBFieldsSchema = v2AttachmentDBFieldsBaseSchema
  .extend({
    _attachments: z.record(z.string(), encodedAttachmentSchema),
  })
  .strict();
export type V2AttachmentDBFields = z.infer<typeof v2AttachmentDBFieldsSchema>;
export type AttachmentDBFields = V2AttachmentDBFields;
export const attachmentDBFieldsSchema = v2AttachmentDBFieldsSchema;

/** Pre-ACL pending attachment document fields. */
export const v1PendingAttachmentDBFieldsSchema = v1AttachmentDBFieldsBaseSchema
  .extend({
    _attachments: z.record(z.string(), pendingAttachmentSchema),
  })
  .strict();
export type V1PendingAttachmentDBFields = z.infer<
  typeof v1PendingAttachmentDBFieldsSchema
>;

/** Post-ACL pending attachment document fields. */
export const v2PendingAttachmentDBFieldsSchema = v2AttachmentDBFieldsBaseSchema
  .extend({
    _attachments: z.record(z.string(), pendingAttachmentSchema),
  })
  .strict();
export type V2PendingAttachmentDBFields = z.infer<
  typeof v2PendingAttachmentDBFieldsSchema
>;
export type PendingAttachmentDBFields = V2PendingAttachmentDBFields;
export const pendingAttachmentDBFieldsSchema =
  v2PendingAttachmentDBFieldsSchema;

// New attachments are pending (current = v2)
export const newAttachmentDocumentSchema = newPouchDBDocumentSchema.merge(
  v2PendingAttachmentDBFieldsSchema
);

// Documents are generally already encoded (current = v2)
export const attachmentDocumentSchema = pouchDBDocumentSchema.merge(
  v2AttachmentDBFieldsSchema
);

// Existing attachments are encoded (current = v2)
export const existingAttachmentDocumentSchema =
  existingPouchDBDocumentSchema.merge(v2AttachmentDBFieldsSchema);

export type NewAttachmentDBDocument = z.infer<
  typeof newAttachmentDocumentSchema
>;
export type AttachmentDBDocument = z.infer<typeof attachmentDocumentSchema>;
export type ExistingAttachmentDBDocument = z.infer<
  typeof existingAttachmentDocumentSchema
>;

// Pending attachment documents (for PUT operations) — current = v2
export const newPendingAttachmentDocumentSchema =
  newPouchDBDocumentSchema.merge(v2PendingAttachmentDBFieldsSchema);
export const pendingAttachmentDocumentSchema = pouchDBDocumentSchema.merge(
  v2PendingAttachmentDBFieldsSchema
);
export const existingPendingAttachmentDocumentSchema =
  existingPouchDBDocumentSchema.merge(v2PendingAttachmentDBFieldsSchema);

export type NewPendingAttachmentDBDocument = z.infer<
  typeof newPendingAttachmentDocumentSchema
>;
export type PendingAttachmentDBDocument = z.infer<
  typeof pendingAttachmentDocumentSchema
>;
export type ExistingPendingAttachmentDBDocument = z.infer<
  typeof existingPendingAttachmentDocumentSchema
>;
// ============================================================================
// Union Types for All Data Documents
// ============================================================================

export const newDataDocumentSchema = z.union([
  newRecordDocumentSchema,
  newRevisionDocumentSchema,
  newAvpDocumentSchema,
  newAttachmentDocumentSchema,
]);

export const dataDocumentSchema = z.union([
  recordDocumentSchema,
  revisionDocumentSchema,
  avpDocumentSchema,
  attachmentDocumentSchema,
]);

export const existingDataDocumentSchema = z.union([
  existingRecordDocumentSchema,
  existingRevisionDocumentSchema,
  existingAvpDocumentSchema,
  existingAttachmentDocumentSchema,
]);

export type DataDocument =
  | RecordDBDocument
  | RevisionDBDocument
  | AvpDBDocument
  | AttachmentDBDocument;

export type NewDataDocument =
  | NewRecordDBDocument
  | NewRevisionDBDocument
  | NewAvpDBDocument
  | NewAttachmentDBDocument;

export type ExistingDataDocument =
  | ExistingRecordDBDocument
  | ExistingRevisionDBDocument
  | ExistingAvpDBDocument
  | ExistingAttachmentDBDocument;

// ============================================================================
// Type Guards
// ============================================================================

export function isRecordDocument(doc: unknown): doc is RecordDBDocument {
  return (
    doc !== null && typeof doc === 'object' && 'record_format_version' in doc
  );
}

export function isRevisionDocument(doc: unknown): doc is RevisionDBDocument {
  return (
    doc !== null && typeof doc === 'object' && 'revision_format_version' in doc
  );
}

export function isAvpDocument(doc: unknown): doc is AvpDBDocument {
  return doc !== null && typeof doc === 'object' && 'avp_format_version' in doc;
}

export function isAttachmentDocument(
  doc: unknown
): doc is AttachmentDBDocument {
  return (
    doc !== null && typeof doc === 'object' && 'attach_format_version' in doc
  );
}

export function isExistingRecordDocument(
  doc: unknown
): doc is ExistingRecordDBDocument {
  return isRecordDocument(doc) && '_rev' in doc && typeof doc._rev === 'string';
}

export function isExistingRevisionDocument(
  doc: unknown
): doc is ExistingRevisionDBDocument {
  return (
    isRevisionDocument(doc) && '_rev' in doc && typeof doc._rev === 'string'
  );
}

export function isExistingAvpDocument(
  doc: unknown
): doc is ExistingAvpDBDocument {
  return isAvpDocument(doc) && '_rev' in doc && typeof doc._rev === 'string';
}

export function isExistingAttachmentDocument(
  doc: unknown
): doc is ExistingAttachmentDBDocument {
  return (
    isAttachmentDocument(doc) && '_rev' in doc && typeof doc._rev === 'string'
  );
}

// ============================================================================
// Utility Functions
// ============================================================================

export function getDocumentType(
  doc: unknown
): 'record' | 'revision' | 'avp' | 'attachment' | 'unknown' {
  if (isRecordDocument(doc)) return 'record';
  if (isRevisionDocument(doc)) return 'revision';
  if (isAvpDocument(doc)) return 'avp';
  if (isAttachmentDocument(doc)) return 'attachment';
  return 'unknown';
}

// ============================================================================
// Validation Functions
// ============================================================================

// ===============
// NEW OR EXISTING
// ===============

export function validateRecordDocument(data: unknown): RecordDBDocument {
  return recordDocumentSchema.parse(data);
}

export function validateRevisionDocument(data: unknown): RevisionDBDocument {
  return revisionDocumentSchema.parse(data);
}

export function validateAvpDocument(data: unknown): AvpDBDocument {
  return avpDocumentSchema.parse(data);
}

export function validateAttachmentDocument(
  data: unknown
): AttachmentDBDocument {
  return attachmentDocumentSchema.parse(data);
}

export function validateDataDocument(data: unknown): DataDocument {
  return dataDocumentSchema.parse(data);
}

// ===============
// NEW
// ===============

export function validateNewRecordDocument(data: unknown): NewRecordDBDocument {
  return newRecordDocumentSchema.parse(data);
}

export function validateNewRevisionDocument(
  data: unknown
): NewRevisionDBDocument {
  return newRevisionDocumentSchema.parse(data);
}

export function validateNewAvpDocument(data: unknown): NewAvpDBDocument {
  return newAvpDocumentSchema.parse(data);
}

export function validateNewAttachmentDocument(
  data: unknown
): NewAttachmentDBDocument {
  return newAttachmentDocumentSchema.parse(data);
}

export function validateNewDataDocument(data: unknown): NewDataDocument {
  return newDataDocumentSchema.parse(data);
}

// ===============
// EXISTING
// ===============

export function validateExistingRecordDocument(
  data: unknown
): ExistingRecordDBDocument {
  return existingRecordDocumentSchema.parse(data);
}

export function validateExistingRevisionDocument(
  data: unknown
): ExistingRevisionDBDocument {
  return existingRevisionDocumentSchema.parse(data);
}

export function validateExistingAvpDocument(
  data: unknown
): ExistingAvpDBDocument {
  return existingAvpDocumentSchema.parse(data);
}

export function validateExistingAttachmentDocument(
  data: unknown
): ExistingAttachmentDBDocument {
  return existingAttachmentDocumentSchema.parse(data);
}

export function validateExistingDataDocument(
  data: unknown
): ExistingDataDocument {
  return existingDataDocumentSchema.parse(data);
}

// ============================================================================
// High level Engine IO schemas
// ============================================================================

/**
 * Schema for file attachments associated with a field.
 */
export const faimsAttachmentSchema = z.object({
  /** Unique identifier for the attachment document - corresponds to
   * an att- prefixed attachment document */
  attachmentId: z.string().max(INPUT_LIMITS.ID_MAX_LENGTH),
  /** Original filename of the attachment */
  filename: z.string().max(INPUT_LIMITS.SHORT_TEXT_MAX_LENGTH),
  /** MIME type of the file */
  fileType: z.string().max(INPUT_LIMITS.ID_MAX_LENGTH),
});
export type FaimsAttachment = z.infer<typeof faimsAttachmentSchema>;

// and we use an array of these for multiple attachments
export const faimsAttachmentsSchema = z.array(faimsAttachmentSchema).optional();
export type FaimsAttachments = z.infer<typeof faimsAttachmentsSchema>;

/**
 * Schema for an annotation on a form field.
 * Annotations provide additional context and metadata about field values.
 */
export const formAnnotationSchema = z.object({
  /** Human-readable annotation text describing the field value */
  annotation: z.string().max(INPUT_LIMITS.LONG_TEXT_MAX_LENGTH),
  /** Flag indicating if there is uncertainty about this field's value */
  uncertainty: z.boolean(),
});

const formAnnotations = z.record(z.string(), formAnnotationSchema.optional());
export type FormAnnotations = z.infer<typeof formAnnotations>;
export type FormAnnotation = z.infer<typeof formAnnotationSchema>;

// Form data
export const formDataEntrySchema = z.object({
  // Optional: an empty `{}` entry is valid (field present but not yet set).
  // Prefer `.optional()` over `.nullable()` so the key may be absent; callers
  // that store an explicit empty still use `undefined`/`null` in `data` itself
  // (see completion checks). `.nullish()` would also allow `data: null`.
  data: z.unknown().optional(),
  // NOTE: do we want to use the internal representation
  annotation: formAnnotationSchema.optional(),
  // NOTE: do we want to use the internal representation?
  attachments: faimsAttachmentsSchema,
});
export type FormDataEntry = z.infer<typeof formDataEntrySchema>;
export const formUpdateDataSchema = z.record(z.string(), formDataEntrySchema);
export type FormUpdateData = z.infer<typeof formUpdateDataSchema>;

/**
 * Opt-in stamps when updating a revision or AVP. Defaults are false so callers
 * (especially the form autosave path) can choose how often to rewrite the
 * shared record document.
 */
export type TimestampBumpOptions = {
  /** Set `updatedAt` on the parent record (get-by-id + put). */
  bumpRecordUpdatedAt?: boolean;
  /** Set `updatedAt` on the revision being written, or the AVP's revision. */
  bumpRevisionUpdatedAt?: boolean;
};

// AVP update modes
export type AvpUpdateMode = 'new' | 'parent';

/**
 * Schema for a relationship between records.
 * Used when a record is related to another record through a specific field.
 */
export const formRelationshipInstanceSchema = z.object({
  /** The ID of the parent record this record is related to */
  recordId: z.string(),
  /** The field ID in the parent record that defines this relationship */
  fieldId: z.string(),
  /** The relationship type as a vocabulary pair */
  relationTypeVocabPair: z.tuple([z.string(), z.string()]),
});
export type FormRelationshipInstance = z.infer<
  typeof formRelationshipInstanceSchema
>;
export const formRelationshipSchema = z.object({
  parent: z.array(formRelationshipInstanceSchema).optional(),
  linked: z.array(formRelationshipInstanceSchema).optional(),
});

export type FormRelationship = z.infer<typeof formRelationshipSchema>;

/**
 * For submitting data from forms, this is the starting point
 */
const baseFormRecordSchema = z.object({
  /** The ID of the form/viewset this record is an instance of */
  formId: z.string().max(INPUT_LIMITS.ID_MAX_LENGTH),
  /** An initial form update, can contain data/annotations/attachments for the initial record */
  initial: formUpdateDataSchema.optional(),
  /** Username of the user who created this record */
  createdBy: z.string().max(INPUT_LIMITS.ID_MAX_LENGTH),
  /** Optional relationship information if this is a related/child record */
  relationship: formRelationshipSchema.optional(),
  /** Optional plan reference for records created as part of a plan execution (e.g., List of Records) */
  planReference: z.string().optional(),
});

/**
 * Schema for a new form record being created.
 * Contains all necessary information to create a new record in the system.
 */
export const newFormRecordSchema = baseFormRecordSchema;

export type NewFormRecord = z.infer<typeof newFormRecordSchema>;

export const hydratedDataFieldSchema = z.object({
  /** Unique identifier for this AVP document */
  _id: z.string(),
  /** Current revision string from PouchDB */
  _rev: z.string(),
  /** Type identifier for this field */
  type: z.string(),
  /** The actual field value (can be any valid JSON type) */
  data: z.unknown(),
  /** The revision ID this AVP belongs to */
  revisionId: z.string(),
  /** The record ID this AVP belongs to */
  recordId: z.string(),
  /** Optional annotations for this field value */
  annotations: formAnnotationSchema.optional(),
  /** ISO datetime when this AVP was created */
  created: z.iso.datetime(),
  /** User who created this AVP */
  createdBy: z.string(),
  /** Optional array of file attachments associated with this field */
  faimsAttachments: z.array(faimsAttachmentSchema).optional(),
});

export type HydratedDataField = z.infer<typeof hydratedDataFieldSchema>;

/**
 * Schema for the core record document containing record-level metadata.
 */
export const hydratedRecordDocumentSchema = z.object({
  /** Unique identifier for this record */
  _id: z.string(),
  /** Current revision string from PouchDB */
  _rev: z.string(),
  /** ISO 8601 datetime when the record was created */
  created: z.iso.datetime(),
  /** User who created the record */
  createdBy: z.string(),
  /** ISO 8601 datetime when the current head was last created or replaced */
  updatedAt: z.iso.datetime(),
  /** Array of all revision IDs that make up this record's history */
  revisions: z.array(z.string()),
  /** Array of current head revision IDs (usually one, multiple if conflicted) */
  heads: z.array(z.string()),
  /** Form identifier for this document */
  formId: z.string(),
  /** Optional deleted property, true if the latest revision of this record is 'deleted' */
  deleted: z.boolean().optional(),
});

export type HydratedRecordDocument = z.infer<
  typeof hydratedRecordDocumentSchema
>;

/**
 * Schema for a revision document containing field values at a point in time.
 */
export const hydratedRevisionDocumentSchema = z.object({
  /** Unique identifier for this revision */
  _id: z.string(),
  /** Current revision string from PouchDB */
  _rev: z.string(),
  /** Attribute-value pairs mapping field IDs to AVP document IDs */
  avps: z.record(z.string(), z.string()),
  /** The record ID this revision belongs to */
  recordId: z.string(),
  /** Array of parent revision IDs (for tracking revision history) */
  parents: z.array(z.string()),
  /** ISO datetime when this revision was created */
  created: z.iso.datetime(),
  /** ISO datetime when this revision document was last written */
  updatedAt: z.iso.datetime(),
  /** User who created this revision */
  createdBy: z.string(),
  /** Type identifier for this form */
  formId: z.string(),
  /** Optional relationship information if this is a related record */
  relationship: formRelationshipSchema.optional(),
  /** Optional deleted property, true if this revision is 'deleted' */
  deleted: z.boolean().optional(),
  /** Optional user-generated comment for this revision - reporting */
  ugcComment: z.string().optional(),
});

export type HydratedRevisionDocument = z.infer<
  typeof hydratedRevisionDocumentSchema
>;

/**
 * Schema for metadata about record retrieval and conflict resolution.
 */
export const hydratedRecordMetadataSchema = z.object({
  /** Whether this record had conflicting heads when retrieved */
  hadConflict: z.boolean(),
  /** The strategy used to resolve conflicts, if any were present */
  conflictResolution: z.enum(['throw', 'pickFirst', 'pickLast']).optional(),
  /** All head revision IDs that existed before conflict resolution */
  allHeads: z.array(z.string()),
});

export type HydratedRecordMetadata = z.infer<
  typeof hydratedRecordMetadataSchema
>;

/**
 * Schema for a fully hydrated record with all related data.
 * This represents a complete record retrieved from the database with all
 * its components and metadata assembled together.
 */
export const hydratedRecordSchema = z.object({
  /** The core record document containing record-level metadata */
  record: hydratedRecordDocumentSchema,
  /** The current revision document containing the latest field values */
  revision: hydratedRevisionDocumentSchema,
  /** Map of field IDs to their complete AVP (Attribute-Value-Pair) documents */
  data: z.record(z.string(), hydratedDataFieldSchema),
  /** Metadata about the record retrieval and conflict resolution */
  metadata: hydratedRecordMetadataSchema,
  /** What is the HRID of this record? */
  hrid: z.string(),
});

export type HydratedRecord = z.infer<typeof hydratedRecordSchema>;

// A packet of data needed to create a editable form
const initialFormData = z.object({
  revisionId: z.string(),
  formId: z.string(),
  data: formUpdateDataSchema,
  context: z.object({
    hrid: z.string(),
    record: hydratedRecordDocumentSchema,
    revision: hydratedRevisionDocumentSchema,
  }),
});

export type InitialFormData = z.infer<typeof initialFormData>;

/**
 * A single entry in a record's revision history, for displaying an audit
 * trail of who changed a record and when. Carries the revision identity,
 * authorship, and the IDs of the fields that changed relative to the
 * revision's parent (added, value-changed, or removed fields).
 */
export const revisionHistoryEntry = z.object({
  revisionId: z.string(),
  created: z.iso.datetime(),
  createdBy: z.string(),
  changedFields: z.record(z.string(), z.array(z.string())),
  deleted: z.boolean().optional(),
});

export type RevisionHistoryEntry = z.infer<typeof revisionHistoryEntry>;

/**
 * A record's revision history together with the history of the records
 * hanging off it, so the whole story of a parent can be read in one place.
 * Children a reader cannot resolve are dropped rather than failing the tree,
 * as in the recursive status report.
 */
export interface RecursiveRecordHistory {
  recordId: string;
  /** The record's own human-readable id, for labelling a child node. */
  hrid: string;
  formId: string;
  /** This record's own revisions, newest handling left to the caller. */
  entries: RevisionHistoryEntry[];
  /** One entry per Child-type field that links to at least one included child. */
  childFields: RecursiveRecordHistoryChildField[];
}

/** One Child-type field, and the histories of the records it links to. */
export interface RecursiveRecordHistoryChildField {
  fieldId: string;
  children: RecursiveRecordHistory[];
}

/**
 * Query result for paginated record listing
 */
export interface RecordQueryResult {
  /** Array of record summaries for this page */
  records: RecordDBDocument[];
  /** Whether there are more records after this page */
  hasMore: boolean;
  /** Bookmark for fetching the next page (pass as `startKey` in next call) */
  nextStartKey?: string;
}

/**
 * Result of attempting to hydrate a single record - handles errors gracefully
 */
export type HydrationResult =
  | {success: true; record: HydratedRecord}
  | {success: false; recordId: string; error: Error};

/**
 * Query result for paginated record listing (hydrated)
 */
export interface HydratedRecordQueryResult {
  /** Array of record summaries for this page */
  records: HydrationResult[];
  /** Whether there are more records after this page */
  hasMore: boolean;
  /** Bookmark for fetching the next page (pass as `startKey` in next call) */
  nextStartKey?: string;
}

// ============================================================================
// Minimal Revision Metadata (for optimised view queries)
// ============================================================================

/**
 * Internal representation (snake_case) - as stored in CouchDB view values
 */
export const minimalRevisionMetadataInternalSchema = z.object({
  _id: z.string(),
  created: z.iso.datetime(),
  created_by: z.string(),
  deleted: z.boolean().optional(),
  relationship: relationshipSchema.optional(),
});

export type MinimalRevisionMetadataInternal = z.infer<
  typeof minimalRevisionMetadataInternalSchema
>;

/**
 * External representation (camelCase) - for application use
 */
export const minimalRevisionMetadataSchema = z.object({
  created: z.iso.datetime(),
  createdBy: z.string(),
  deleted: z.boolean().optional(),
  relationship: formRelationshipSchema.optional(),
});

export type MinimalRevisionMetadata = z.infer<
  typeof minimalRevisionMetadataSchema
>;

// ============================================================================
// Conversion utilities
// ============================================================================

export function toMinimalRevisionMetadata(
  internal: MinimalRevisionMetadataInternal
): MinimalRevisionMetadata {
  return {
    created: internal.created,
    createdBy: internal.created_by,
    deleted: internal.deleted,
    relationship: internal.relationship
      ? {
          parent: internal.relationship.parent
            ? (Array.isArray(internal.relationship.parent)
                ? internal.relationship.parent
                : [internal.relationship.parent]
              ).map(p => ({
                recordId: p.record_id,
                fieldId: p.field_id,
                relationTypeVocabPair: p.relation_type_vocabPair as [
                  string,
                  string,
                ],
              }))
            : undefined,
          linked: internal.relationship.linked
            ? (Array.isArray(internal.relationship.linked)
                ? internal.relationship.linked
                : [internal.relationship.linked]
              ).map(l => ({
                recordId: l.record_id,
                fieldId: l.field_id,
                relationTypeVocabPair: l.relation_type_vocabPair as [
                  string,
                  string,
                ],
              }))
            : undefined,
        }
      : undefined,
  };
}

/**
 * Result from querying revision metadata
 */
export interface RevisionMetadataQueryResult {
  /** Array of revision metadata with document IDs */
  revisions: Array<MinimalRevisionMetadata & {_id: string}>;
  /** Total count of revisions returned */
  count: number;
}

// ============================================================================
// Minimal Record Metadata Types
// ============================================================================

/**
 * Minimal record metadata for listing pages.
 * Does not include hydrated data, AVPs, or HRID.
 */
export interface MinimalRecordMetadata {
  projectId: string;
  recordId: string;
  revisionId: string;
  created: Date;
  createdBy: string;
  /** Record `updatedAt` (when the current head was last created, replaced, or finish/flush-stamped). */
  updated: Date;
  updatedBy: string;
  conflicts: boolean;
  deleted: boolean;
  type: string;
  relationship?: FormRelationship;
  planReference?: string;
}

/**
 * Result from listing minimal record metadata
 */
export interface MinimalRecordMetadataResult {
  /** Array of minimal record metadata */
  records: MinimalRecordMetadata[];
  /** Total count of records returned */
  count: number;
  /** Count of records skipped due to errors */
  errorCount: number;
  /** When paginating, pass this as startKey for the next page (only set when more results exist) */
  nextStartKey?: string;
}

/**
 * One row of a paginated hydrated list: metadata stub plus hydrated form data.
 * `data[fieldId]` is `{ data, annotation?, attachments? }`, not a raw value.
 */
export type HydratedListRecord = MinimalRecordMetadata & {
  formId: string;
  data: FormUpdateData;
  context: InitialFormData['context'];
};

/** One row that listed as metadata but failed to hydrate. */
export type HydratedListHydrationError = {
  recordId: string;
  revisionId: string;
};

/**
 * Result from listing hydrated records. Failed hydrates are omitted (not a
 * page-level error); `errorCount` includes those skips and `errors` lists
 * `{recordId, revisionId}` for each failed hydrate.
 */
export interface HydratedListRecordResult {
  records: HydratedListRecord[];
  count: number;
  errorCount: number;
  errors?: HydratedListHydrationError[];
  nextStartKey?: string;
}

// ============================================================================
// Search Types
// ============================================================================

/**
 * Result from searching records by regex
 */
export interface RecordSearchResult extends MinimalRecordMetadataResult {
  /** The regex pattern that was searched */
  searchPattern: string;
  /** Number of AVP matches found (before deduplication to records) */
  avpMatchCount: number;
}
