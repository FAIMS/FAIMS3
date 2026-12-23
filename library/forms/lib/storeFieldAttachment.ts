// SPDX-License-Identifier: Apache-2.0
import {attachmentSaveTrace, type IAttachmentService} from '@faims3/data-model';
import {
  isBlockedAttachmentContentType,
  isBlockedAttachmentSource,
} from './utils';

/** A file for a field to store, given as either `blob` or `base64`. */
export interface AddAttachmentInput {
  blob?: Blob;
  base64?: string;
  contentType: string;
  type: 'photo' | 'file';
  fileFormat: string;
}

/**
 * Checks, names and stores a file captured by a field. Every field's files go
 * through here, whether its form is open or a background task is saving with
 * the form closed, so active content types are never stored.
 *
 * @param getRevisionId Called only once the file has passed its checks, as it
 *   may create a revision.
 * @returns The entry to add to the field's `attachments`.
 */
export async function storeFieldAttachment({
  file: {blob, base64, contentType, type, fileFormat},
  service,
  recordId,
  createdBy,
  getRevisionId,
}: {
  file: AddAttachmentInput;
  service: IAttachmentService;
  recordId: string;
  createdBy: string;
  getRevisionId: () => Promise<string>;
}) {
  if (!blob && !base64) {
    throw new Error('Either blob or base64 data must be provided');
  }

  // Same type / extension / leading-byte checks as the field UIs; mirrors the
  // CouchDB validate_doc_update list.
  const blocked =
    isBlockedAttachmentContentType(contentType) ||
    (blob !== undefined &&
      (await isBlockedAttachmentSource({
        blob,
        filename: `${type}.${fileFormat}`,
        format: fileFormat,
      })));
  if (blocked) {
    throw new Error(
      `Attachments of type ${contentType} are not allowed (SVG and HTML files cannot be uploaded).`
    );
  }

  const revisionId = await getRevisionId();
  if (!revisionId) {
    throw new Error('No working revision available for attachment');
  }

  const created = new Date().toISOString();
  const metadata = {
    attachmentDetails: {
      filename: `${type}_${created}.${fileFormat}`,
      contentType,
    },
    recordContext: {recordId, revisionId, created, createdBy},
  };
  attachmentSaveTrace('storeFieldAttachment:before-store', {
    recordId,
    revisionId,
    source: base64 ? 'base64' : 'blob',
  });
  const stored = base64
    ? await service.storeAttachmentFromBase64({base64, metadata})
    : await service.storeAttachmentFromBlob({blob: blob!, metadata});
  attachmentSaveTrace('storeFieldAttachment:after-store', {
    recordId,
    attachmentId: stored.identifier.id,
  });

  return {
    attachmentId: stored.identifier.id,
    filename: stored.metadata.filename,
    fileType: stored.metadata.contentType,
  };
}
