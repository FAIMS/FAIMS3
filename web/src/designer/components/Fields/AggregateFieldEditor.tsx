// SPDX-License-Identifier: Apache-2.0
import {
  Alert,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  AGGREGATE_FUNCTIONS,
  AGGREGATE_LABELS,
  AggregateFunction,
  ORDER_DEPENDENT_FUNCTIONS,
  RELATED_RECORD_SELECTOR,
} from '@faims3/data-model';
import {
  getAggregateConfigErrors,
  isAggregatableField,
  isOrderableField,
  relationTargetForm,
} from '../../features/fields/shared/aggregateConfig';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import type {FieldType} from '../../state/initial';
import {
  selectUiFields,
  selectUiViews,
  selectUiViewSets,
} from '../../store/selectors';
import {fieldUpdated} from '../../store/slices/uiSpec';
import {FieldSearchAutocomplete} from '../field-selector/FieldSearchAutocomplete';
import {BaseFieldEditor} from './BaseFieldEditor';

type PropType = {
  fieldName: string;
  viewId: string;
  viewsetId: string;
};

/** A string parameter, or '' when it is absent. */
const stringParam = (field: FieldType, key: string): string => {
  const value = field['component-parameters'][key];
  return typeof value === 'string' ? value : '';
};

/**
 * Property editor for AggregateField. Picks the Related Records field on
 * this form, the number field on the linked form, and the function. Order
 * dependent functions add an ordering field, and a settled value adds a
 * tolerance field on this form and a minimum gap.
 */
export const AggregateFieldEditor = ({fieldName, viewsetId}: PropType) => {
  const field = useAppSelector(
    state => state.notebook.uiSpec.present.fields[fieldName]
  );
  const allFields = useAppSelector(selectUiFields);
  const views = useAppSelector(selectUiViews);
  const viewsets = useAppSelector(selectUiViewSets);
  const dispatch = useAppDispatch();

  const relationFieldId = stringParam(field, 'relationFieldId');
  const childFieldId = stringParam(field, 'childFieldId');
  const orderByFieldId = stringParam(field, 'orderByFieldId');
  const toleranceFieldId = stringParam(field, 'toleranceFieldId');
  const aggregate = stringParam(field, 'aggregate') as AggregateFunction;
  const rawGap = field['component-parameters'].minimumOrderGap;
  const minimumOrderGap = typeof rawGap === 'number' ? rawGap : undefined;

  const targetForm = relationTargetForm(allFields[relationFieldId]);
  const usesOrder = ORDER_DEPENDENT_FUNCTIONS.includes(aggregate);
  const isSettled = aggregate === 'settled';

  const update = (
    updater: (params: FieldType['component-parameters']) => void
  ) => {
    const newField = withUpdatedField(field, nextField => {
      updater(nextField['component-parameters']);
    });
    dispatch(fieldUpdated({fieldName, newField}));
  };

  // Sets an optional field ID, removing the key when the choice is cleared.
  const setOptional = (key: string, value: string | null) =>
    update(params => {
      if (value) params[key] = value;
      else delete params[key];
    });

  const errors = getAggregateConfigErrors({
    field,
    allFields,
    views,
    viewsets,
    viewsetId,
  });

  return (
    <BaseFieldEditor fieldName={fieldName}>
      <Stack spacing={2}>
        <div>
          <Typography variant="subtitle2" sx={{mb: 1}}>
            Related records field
          </Typography>
          <FieldSearchAutocomplete
            value={relationFieldId || null}
            onChange={value =>
              update(params => {
                // The other choices belong to the linked form, so they go
                // with the relation.
                params.relationFieldId = value ?? '';
                params.childFieldId = '';
                delete params.orderByFieldId;
              })
            }
            scope={{kind: 'viewset', viewsetId}}
            filters={{componentNames: [RELATED_RECORD_SELECTOR.name]}}
            placeholder="Search related records fields on this form"
            noOptionsText="This form has no related records field"
            data-testid="aggregate-relation-select"
            size="small"
          />
        </div>

        <div>
          <Typography variant="subtitle2" sx={{mb: 1}}>
            Field to aggregate
          </Typography>
          <FieldSearchAutocomplete
            value={childFieldId || null}
            onChange={value =>
              update(params => {
                params.childFieldId = value ?? '';
              })
            }
            scope={{kind: 'viewset', viewsetId: targetForm ?? ''}}
            filters={{predicate: (_id, f) => isAggregatableField(f)}}
            disabled={targetForm === null}
            placeholder={
              targetForm === null
                ? 'Choose a related records field first'
                : 'Search number fields on the linked form'
            }
            noOptionsText="The linked form has no number fields"
            data-testid="aggregate-child-select"
            size="small"
          />
        </div>

        <Stack direction="row" spacing={2}>
          <FormControl size="small" sx={{minWidth: 240}}>
            <InputLabel id={`${fieldName}-aggregate-label`}>
              Function
            </InputLabel>
            <Select
              labelId={`${fieldName}-aggregate-label`}
              label="Function"
              value={aggregate}
              onChange={e =>
                update(params => {
                  params.aggregate = e.target.value;
                })
              }
              data-testid="aggregate-function-select"
            >
              {AGGREGATE_FUNCTIONS.map(fn => (
                <MenuItem key={fn} value={fn}>
                  {AGGREGATE_LABELS[fn]}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Stack>

        {usesOrder && (
          <div>
            <Typography variant="subtitle2" sx={{mb: 1}}>
              Order records by{isSettled ? '' : ' (optional)'}
            </Typography>
            <FieldSearchAutocomplete
              value={orderByFieldId || null}
              onChange={value => setOptional('orderByFieldId', value)}
              scope={{kind: 'viewset', viewsetId: targetForm ?? ''}}
              filters={{predicate: (_id, f) => isOrderableField(f)}}
              disabled={targetForm === null}
              placeholder="Search number and date fields on the linked form"
              noOptionsText="The linked form has no number or date fields"
              data-testid="aggregate-order-select"
              size="small"
            />
            <Typography variant="caption" sx={{display: 'block', mt: 1}}>
              Records are read lowest or earliest first. Without an ordering
              field they are read in the order they were linked.
            </Typography>
          </div>
        )}

        {isSettled && (
          <>
            <div>
              <Typography variant="subtitle2" sx={{mb: 1}}>
                Tolerance field
              </Typography>
              <FieldSearchAutocomplete
                value={toleranceFieldId || null}
                onChange={value => setOptional('toleranceFieldId', value)}
                scope={{kind: 'viewset', viewsetId}}
                filters={{
                  excludeFieldIds: [fieldName],
                  predicate: (_id, f) => isAggregatableField(f),
                }}
                placeholder="Search number fields on this form"
                noOptionsText="This form has no number fields"
                data-testid="aggregate-tolerance-select"
                size="small"
              />
              <Typography variant="caption" sx={{display: 'block', mt: 1}}>
                The result is the first value within this tolerance of an
                earlier one.
              </Typography>
            </div>
            <TextField
              label="Minimum gap"
              type="number"
              size="small"
              value={minimumOrderGap ?? ''}
              onChange={e => {
                const gap = Number(e.target.value);
                update(params => {
                  if (e.target.value === '' || !(gap >= 0)) {
                    delete params.minimumOrderGap;
                  } else {
                    params.minimumOrderGap = gap;
                  }
                });
              }}
              helperText="Least distance in the ordering between the two values compared. Minutes when ordering by a date."
              slotProps={{htmlInput: {min: 0}}}
              data-testid="aggregate-gap-input"
            />
          </>
        )}

        {errors.map(error => (
          <Alert key={error} severity="warning">
            {error}
          </Alert>
        ))}

        <Typography variant="caption">
          Blank values and deleted records are ignored. The value follows the
          linked records without this record being saved again.
        </Typography>
      </Stack>
    </BaseFieldEditor>
  );
};
