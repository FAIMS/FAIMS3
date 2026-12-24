// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: useAggregateRecords.ts
 * Description:
 *   Reads the linked records a form's aggregate fields aggregate over and
 *   hands them to the form manager, which holds them in its record context
 *   for the derived-field passes.
 */

import {
  aggregateRelationFields,
  DataEngine,
  linkedRecordIds,
  resolveAggregateRecords,
  ValuesObject,
} from '@faims3/data-model';
import {useStore} from '@tanstack/react-form';
import {useQuery} from '@tanstack/react-query';
import {useEffect, useMemo, useRef} from 'react';
import {RELATED_HYDRATION_QUERY_KEY} from '../../rendering/fields/view/specialised/RelatedRecord';
import {FaimsForm} from '../types';

type FormValues = Record<string, {data?: unknown} | undefined>;

/**
 * Resolves the records linked through each Related Records field an
 * aggregate field of this form reads, and calls `onResolved` with them.
 *
 * Reads again when a link is added or removed, and when the Related Records
 * field reports a change to a linked record (its queries share the key
 * prefix used here). Does nothing for a form with no aggregate fields.
 *
 * @param onResolved Receives the records keyed by relation field ID
 */
export function useAggregateRecords({
  form,
  dataEngine,
  formId,
  recordId,
  onResolved,
}: {
  form: FaimsForm;
  dataEngine: DataEngine;
  formId: string;
  recordId: string;
  onResolved: (records: Record<string, ValuesObject[]>) => void;
}): void {
  const relationFieldIds = useMemo(
    () => [
      ...aggregateRelationFields({
        uiSpecification: dataEngine.uiSpec,
        formId,
      }).keys(),
    ],
    [dataEngine.uiSpec, formId]
  );

  // Changes only when a link is added or removed, so unrelated edits do not
  // read the linked records again.
  const linkSignature = useStore(form.store, state =>
    relationFieldIds
      .map(
        id =>
          `${id}=${linkedRecordIds((state.values as FormValues)[id]?.data).join(',')}`
      )
      .join('|')
  );

  const query = useQuery({
    queryKey: [
      ...RELATED_HYDRATION_QUERY_KEY,
      'aggregate-records',
      recordId,
      formId,
      linkSignature,
    ],
    enabled: relationFieldIds.length > 0,
    queryFn: () => {
      const values: ValuesObject = {};
      for (const id of relationFieldIds) {
        values[id] = (form.state.values as FormValues)[id]?.data;
      }
      return resolveAggregateRecords({engine: dataEngine, values, formId});
    },
    // Always read again so edits to linked records are reflected.
    staleTime: 0,
    refetchOnMount: 'always',
    networkMode: 'always',
  });

  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  useEffect(() => {
    if (query.data) onResolvedRef.current(query.data);
  }, [query.data]);
}
