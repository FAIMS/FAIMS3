// SPDX-License-Identifier: Apache-2.0
import {Chip} from '@mui/material';
import React from 'react';
import {TaskTypeBadge} from '../types';

/** Shows what type of task this is, e.g. 'GPS track'. */
export const TaskTypeChip: React.FC<{
  badge: TaskTypeBadge;
  /** On phones and small tablets, show only the icon if there is one */
  compact?: boolean;
}> = ({badge, compact = false}) => {
  const iconOnly = compact && badge.icon !== undefined;
  return (
    <Chip
      size="small"
      icon={badge.icon}
      label={badge.label}
      // Names the chip while its label is hidden
      {...(iconOnly && {role: 'img', 'aria-label': badge.label})}
      sx={{
        height: 20,
        flexShrink: 0,
        fontSize: '0.7rem',
        '& .MuiChip-icon': {
          fontSize: 16,
          ...(iconOnly && {mx: {xs: 0.5, md: undefined}}),
        },
        ...(iconOnly && {
          '& .MuiChip-label': {display: {xs: 'none', md: 'block'}},
        }),
      }}
    />
  );
};
