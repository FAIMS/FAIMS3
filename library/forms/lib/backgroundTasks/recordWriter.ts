// SPDX-License-Identifier: Apache-2.0
/**
 * @file Saves what background tasks capture. A record's saves go through its
 * form while that is open, and straight to the database while it is not.
 */
import {createAsyncMutex, type FormDataEntry} from '@faims3/data-model';
import {storeFieldAttachment} from '../storeFieldAttachment';
import type {
  BackgroundTaskServices,
  DetachedRecordLease,
  FormSessionHandle,
  TaskFieldAdapter,
} from './types';

/** What a `RecordWriter` needs from the task store. */
interface RecordWriterOptions {
  getServices: () => BackgroundTaskServices | undefined;
  /** Whether a task may still save to this record once its form has closed */
  needsLease: (recordId: string) => boolean;
  /** Given a record's current HRID, whenever a save happens to read it */
  onRecordLabel: (recordId: string, recordLabel: string | undefined) => void;
  /** Called when a record's form opens or closes */
  onChange: () => void;
}

/** Held up while a form loads. See `RecordWriter.prepareForAttach`. */
interface AttachBarrier {
  promise: Promise<void>;
  release: () => void;
}

/**
 * Writes to records on behalf of tasks, one write at a time for each record,
 * and hands a record's working revision between its form and its tasks.
 */
export class RecordWriter {
  /** Open forms, by record ID */
  private readonly sessions = new Map<string, FormSessionHandle>();
  /** Revisions being saved to while their forms are closed, by record ID */
  private readonly leases = new Map<string, DetachedRecordLease>();
  /** Records whose form is loading, by record ID */
  private readonly barriers = new Map<string, AttachBarrier>();
  private readonly mutexes = new Map<
    string,
    ReturnType<typeof createAsyncMutex>
  >();

  constructor(private readonly options: RecordWriterOptions) {}

  /** The record's open form, if any. */
  getSession(recordId: string): FormSessionHandle | undefined {
    return this.sessions.get(recordId);
  }

  /**
   * Runs `fn` with no background save to the record under way. Anything outside
   * the record's own form that writes to it must do so in here, and must read
   * what it is going to change in here too.
   */
  runExclusive<T>(recordId: string, fn: () => Promise<T>): Promise<T> {
    let mutex = this.mutexes.get(recordId);
    if (!mutex) {
      mutex = createAsyncMutex();
      this.mutexes.set(recordId, mutex);
    }
    return mutex(fn);
  }

  // ---------------------------------------------------------------------------
  // Handing a record between its form and its tasks
  // ---------------------------------------------------------------------------

  /**
   * Call before loading a record into a form. Waits for a save under way, then
   * holds up new ones until the form is open, so that it cannot open on old data
   * and later save over what a task stored in between.
   *
   * Must be followed by `registerSession` or `cancelPrepareForAttach`: saves to
   * the record wait until then.
   *
   * @returns The revision that tasks were saving to, for the form to adopt.
   */
  async prepareForAttach(
    recordId: string
  ): Promise<DetachedRecordLease | undefined> {
    // Raised before waiting, or a save could start in between
    if (!this.barriers.has(recordId)) {
      let release!: () => void;
      const promise = new Promise<void>(resolve => {
        release = resolve;
      });
      this.barriers.set(recordId, {promise, release});
    }

    try {
      return await this.runExclusive(recordId, () =>
        this.getCurrentLease(recordId)
      );
    } catch (err) {
      this.cancelPrepareForAttach(recordId);
      throw err;
    }
  }

  /** Lets saves carry on without a form. Does nothing if none are held up. */
  cancelPrepareForAttach(recordId: string): void {
    const barrier = this.barriers.get(recordId);
    this.barriers.delete(recordId);
    barrier?.release();
  }

  /**
   * Routes saves for a record through its open form. The returned function hands
   * the form's working revision to the store if a task may still save to it.
   */
  registerSession(session: FormSessionHandle): () => void {
    const {recordId} = session;
    this.sessions.set(recordId, session);
    // Saves that waited for this form carry on, now through it
    this.cancelPrepareForAttach(recordId);
    this.options.onChange();

    return () => {
      // Only unregister if this is still the active one
      if (this.sessions.get(recordId) !== session) return;

      if (this.options.needsLease(recordId)) {
        this.leases.set(recordId, {
          revisionId: session.getWorkingRevisionId(),
          mode: session.mode,
          hasCreatedWorkingRevision: session.hasCreatedWorkingRevision(),
          activeUser: session.activeUser,
        });
      } else {
        this.leases.delete(recordId);
      }

      this.sessions.delete(recordId);
      this.options.onChange();
    };
  }

  /**
   * The lease on a detached record, dropped if its revision is no longer a
   * head: something else (another screen, or a synced edit) has since revised
   * the record, and writes to the old revision would not show up on it.
   *
   * Call inside `runExclusive` when writing to the result.
   */
  async getCurrentLease(
    recordId: string
  ): Promise<DetachedRecordLease | undefined> {
    const lease = this.leases.get(recordId);
    const services = this.options.getServices();
    if (!lease || !services) return lease;
    const heads = await services.dataEngine().hydrated.getHeads(recordId);
    if (heads.includes(lease.revisionId)) return lease;
    if (this.leases.get(recordId) === lease) this.leases.delete(recordId);
    return undefined;
  }

  releaseLeaseIfUnused(recordId: string): void {
    if (!this.sessions.has(recordId) && !this.options.needsLease(recordId)) {
      this.leases.delete(recordId);
    }
  }

  /** Forgets every form and lease, and lets any saves still waiting finish. */
  dispose(): void {
    for (const recordId of this.barriers.keys()) {
      this.cancelPrepareForAttach(recordId);
    }
    this.sessions.clear();
    this.leases.clear();
  }

  // ---------------------------------------------------------------------------
  // Saving
  // ---------------------------------------------------------------------------

  /** Gives a task access to its field, whether or not the form is open. */
  createFieldAdapter<TData>(
    recordId: string,
    fieldId: string
  ): TaskFieldAdapter<TData> {
    return {
      readData: async () => {
        const session = this.sessions.get(recordId);
        if (session) {
          return session.getFieldEntry(fieldId)?.data as TData | undefined;
        }
        const {data} = await this.requireServices()
          .dataEngine()
          .form.getExistingFormData({
            recordId,
            revisionId: this.leases.get(recordId)?.revisionId,
          });
        return data[fieldId]?.data as TData | undefined;
      },

      updateData: (updater, opts) =>
        this.write(recordId, {
          throughForm: async session => {
            session.updateFieldData(fieldId, prev =>
              updater(prev as TData | undefined)
            );
            if (opts?.commit === 'immediate') await session.flushSave();
          },
          directly: async () => {
            const lease = await this.ensureLease(recordId);
            await this.ensureWorkingRevision(recordId, lease);
            await this.updateEntry(recordId, lease, fieldId, entry => ({
              ...entry,
              data: updater(entry.data as TData | undefined),
            }));
          },
        }),

      storeAttachment: ({updateData, ...file}) =>
        this.write(recordId, {
          throughForm: async session => {
            const attachmentId = await session.addAttachment({
              fieldId,
              ...file,
            });
            if (updateData) {
              session.updateFieldData(fieldId, prev =>
                updateData(prev as TData | undefined, attachmentId)
              );
            }
            await session.flushSave();
            return attachmentId;
          },
          directly: async () => {
            const lease = await this.ensureLease(recordId);
            const attachment = await storeFieldAttachment({
              file,
              service: this.requireServices().attachmentEngine(),
              recordId,
              createdBy: lease.activeUser,
              getRevisionId: () => this.ensureWorkingRevision(recordId, lease),
            });
            const {attachmentId} = attachment;
            await this.updateEntry(recordId, lease, fieldId, entry => ({
              ...entry,
              attachments: [attachment, ...(entry.attachments ?? [])],
              data: updateData
                ? updateData(entry.data as TData | undefined, attachmentId)
                : entry.data,
            }));
            return attachmentId;
          },
        }),
    };
  }

  /**
   * Makes one save, by whichever route is right when its turn comes. Waits for
   * as long as a form is loading: going ahead would have the form open on data
   * from before this save, and then write over it.
   */
  private async write<T>(
    recordId: string,
    routes: {
      throughForm: (session: FormSessionHandle) => Promise<T>;
      directly: () => Promise<T>;
    }
  ): Promise<T> {
    for (;;) {
      await this.barriers.get(recordId)?.promise;
      const outcome = await this.runExclusive(recordId, async () => {
        // A form began to load while this waited its turn
        if (this.barriers.has(recordId)) return undefined;
        const session = this.sessions.get(recordId);
        return {
          value: await (session
            ? routes.throughForm(session)
            : routes.directly()),
        };
      });
      if (outcome) return outcome.value;
    }
  }

  /** @throws if there are none, so that no save is dropped without anyone knowing. */
  private requireServices(): BackgroundTaskServices {
    const services = this.options.getServices();
    if (!services) {
      throw new Error('Cannot save: this record is not open.');
    }
    return services;
  }

  private async ensureLease(recordId: string): Promise<DetachedRecordLease> {
    const existing = await this.getCurrentLease(recordId);
    if (existing) return existing;

    const services = this.requireServices();
    const lease: DetachedRecordLease = {
      revisionId: await services
        .dataEngine()
        .form.getCurrentRevisionId({recordId}),
      mode: 'parent',
      hasCreatedWorkingRevision: false,
      activeUser: services.user,
    };
    this.leases.set(recordId, lease);
    return lease;
  }

  /** Gives the lease a revision of its own to save to, if it needs one. */
  private async ensureWorkingRevision(
    recordId: string,
    lease: DetachedRecordLease
  ): Promise<string> {
    if (!lease.hasCreatedWorkingRevision && lease.mode === 'parent') {
      const revision = await this.requireServices()
        .dataEngine()
        .form.createRevision({
          recordId,
          revisionId: lease.revisionId,
          createdBy: lease.activeUser,
        });
      lease.revisionId = revision._id;
    }
    lease.hasCreatedWorkingRevision = true;
    return lease.revisionId;
  }

  /**
   * Rewrites one field's entry on the leased revision. Reads the latest stored
   * data first, so sibling edits (e.g. newly linked child records) are kept.
   */
  private async updateEntry(
    recordId: string,
    lease: DetachedRecordLease,
    fieldId: string,
    update: (entry: FormDataEntry) => FormDataEntry
  ): Promise<void> {
    const {form} = this.requireServices().dataEngine();
    const {revisionId} = lease;
    const current = await form.getExistingFormData({recordId, revisionId});
    await form.updateRevision({
      revisionId,
      recordId,
      update: {
        ...current.data,
        [fieldId]: update(current.data[fieldId] ?? {}),
      },
      mode: lease.mode,
      updatedBy: lease.activeUser,
      bumpRevisionUpdatedAt: true,
      bumpRecordUpdatedAt: true,
    });
    // Already read, so this picks up edits from other devices for free
    this.options.onRecordLabel(recordId, current.context.hrid);
  }
}
