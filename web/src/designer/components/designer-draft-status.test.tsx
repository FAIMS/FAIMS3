// SPDX-License-Identifier: Apache-2.0

import {ThemeProvider} from '@mui/material/styles';
import {fireEvent, render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import globalTheme from '../theme/index';
import {DesignerDraftStatusLabel} from './designer-draft-status';

describe('DesignerDraftStatusLabel', () => {
  it('hides the indicator before any edits', () => {
    render(
      <ThemeProvider theme={globalTheme}>
        <DesignerDraftStatusLabel status="idle" />
      </ThemeProvider>
    );
    expect(screen.queryByTestId('web-designer-draft-status')).toBeNull();
  });

  it('puts Download JSON next to a save error', () => {
    const onDownloadJson = vi.fn();
    render(
      <ThemeProvider theme={globalTheme}>
        <DesignerDraftStatusLabel
          status="error"
          errorMessage="Browser storage is full; the local draft could not be saved."
          onDownloadJson={onDownloadJson}
        />
      </ThemeProvider>
    );
    fireEvent.click(screen.getByTestId('web-designer-draft-download-json'));
    expect(onDownloadJson).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId('web-designer-draft-download-json')
    ).toBeTruthy();
  });
});
