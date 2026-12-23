// SPDX-License-Identifier: Apache-2.0

import {useTextFieldLengthLimit} from '@/hooks/use-input-char-limit';
import DebouncedTextField from '../debounced-text-field';
import {SimpleFieldWrapper} from './SimpleFieldWrapper';

/** Maximum character length allowed for custom capture/location button labels. */
export const MAX_NUM_CHARACTERS_BUTTON_LENGTH = 40;

interface ButtonLabelFieldProps {
  value: string;
  helperText: string;
  placeholder: string;
  fullWidth?: boolean;
  onChange: (value: string) => void;
}

/** Shared designer control for configuring a field's custom `buttonLabelText`. */
export const ButtonLabelField = ({
  value,
  helperText,
  placeholder,
  fullWidth,
  onChange,
}: ButtonLabelFieldProps) => {
  const {errorText, inputValue, validateAndUpdate} = useTextFieldLengthLimit({
    maxLength: MAX_NUM_CHARACTERS_BUTTON_LENGTH,
    initialValue: value,
  });

  return (
    <SimpleFieldWrapper heading="Button Label Text" helperText={helperText}>
      <DebouncedTextField
        fullWidth={fullWidth}
        variant="outlined"
        label=""
        value={inputValue}
        error={!!errorText}
        helperText={errorText}
        placeholder={placeholder}
        onChange={e => validateAndUpdate(e.target.value, onChange)}
      />
    </SimpleFieldWrapper>
  );
};
