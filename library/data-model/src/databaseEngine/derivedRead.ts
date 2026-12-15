// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: derivedRead.ts
 * Description:
 *   The engine reads that derived-value resolution uses. The engine's
 *   operation classes implement these interfaces, so the resolvers depend on
 *   this file and not on the engine, which calls them.
 */

import {CompiledNotebookUiSpec} from '../uiSpecification';
import {
  ExistingRecordDBDocument,
  ExistingRevisionDBDocument,
  HydratedRecord,
  InitialFormData,
} from './types';

/**
 * Records resolved during one list or export run, keyed by record ID, each
 * with the depth it was resolved at. Holds finished results only, so a read
 * never waits on another.
 */
export type DerivedReadCache = Map<
  string,
  {depth: number; result: InitialFormData}
>;

/** Record and revision document reads. */
export interface DerivedCoreReads {
  getRecord(id: string): Promise<ExistingRecordDBDocument>;
  getRevision(id: string): Promise<ExistingRevisionDBDocument>;
}

/** Raw reads of a record's stored values. */
export interface DerivedHydratedReads {
  getHydratedRecord(args: {recordId: string}): Promise<HydratedRecord>;
  getFieldValues(args: {
    revisionId: string;
    fields: string[];
  }): Promise<Record<string, unknown>>;
}

/** The form read, which resolves computed values. */
export interface DerivedFormReads {
  getExistingFormData(args: {
    recordId: string;
    derivedDepth?: number;
    derivedCache?: DerivedReadCache;
  }): Promise<InitialFormData>;
}

/** The engine as derived-value resolution sees it. */
export interface DerivedReadEngine {
  uiSpec: CompiledNotebookUiSpec;
  core: DerivedCoreReads;
  hydrated: DerivedHydratedReads;
  form: DerivedFormReads;
}
