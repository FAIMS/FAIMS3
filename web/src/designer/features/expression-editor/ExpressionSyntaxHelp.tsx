// SPDX-License-Identifier: Apache-2.0
/**
 * @file Collapsible quick reference for expression syntax, with a link to
 * the full guide in the user docs.
 */

import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import InfoIcon from '@mui/icons-material/Info';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import {Box, Button, Collapse, Link, Typography} from '@mui/material';
import {Fragment, useId, useState} from 'react';

export type ExpressionSyntaxHelpProps = {
  /** True for Computed Text, false for Computed Number. */
  isText: boolean;
  /** Address of the full syntax guide in the user docs. */
  docsUrl: string;
};

/** One line of the reference: what it does, how to write it, any note. */
type SyntaxRow = {label: string; syntax: string; note?: string};

const SYNTAX_ROWS: SyntaxRow[] = [
  {label: 'Field', syntax: '{Width}', note: 'type @ to insert one'},
  {label: 'Arithmetic', syntax: '+  -  *  /  %  ^', note: 'numbers'},
  {label: 'Join text', syntax: "{Site-Code} & '-' & {Plot}"},
  {
    label: 'Compare',
    syntax: '<  >  <=  >=  ==  !=',
    note: 'two numbers or two texts',
  },
  {label: 'Logic', syntax: '&&  ||  !', note: 'true or false'},
  {label: 'Conditional', syntax: 'condition ? ifTrue : ifFalse'},
  {label: 'Parent record field', syntax: '{_PARENT.Field-ID}'},
  {
    label: 'Linked record field',
    syntax: '{Link-Field-ID.Field-ID}',
    note: 'through a single-link Related Records field',
  },
  {
    label: 'Constant',
    syntax: '{_CONSTANT.PI}',
    note: 'also E, SQRT2, SQRT1_2, LN2, LN10, LOG2E, LOG10E',
  },
  {
    label: 'Value when blank',
    syntax: '{Depth, 0}',
    note: 'or hover a field chip and enter the value',
  },
  {
    label: 'Blank check',
    syntax: 'isBlank({Depth})',
    note: 'true when the field has no value',
  },
  {
    label: 'Functions',
    syntax: 'avg({A}, {B}, {C})',
    note: 'also sum, min, max, count; fields with no value are skipped',
  },
];

/**
 * A toggle that opens the syntax quick reference, beside a link to the full
 * guide. The reference is collapsed until asked for.
 */
export const ExpressionSyntaxHelp = ({
  isText,
  docsUrl,
}: ExpressionSyntaxHelpProps) => {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  return (
    <Box sx={{mt: 1}} data-testid="expression-syntax-help">
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          columnGap: 2,
        }}
      >
        <Button
          onClick={() => setOpen(!open)}
          size="small"
          color="info"
          aria-expanded={open}
          aria-controls={panelId}
          startIcon={<InfoIcon fontSize="small" />}
          endIcon={
            open ? (
              <ExpandLess fontSize="small" />
            ) : (
              <ExpandMore fontSize="small" />
            )
          }
        >
          {open ? 'Hide syntax reference' : 'Show syntax reference'}
        </Button>
        <Link
          href={docsUrl}
          target="_blank"
          rel="noopener noreferrer"
          variant="body2"
          sx={{display: 'inline-flex', alignItems: 'center', gap: 0.5}}
        >
          Full syntax guide
          <OpenInNewIcon sx={{fontSize: '0.9rem'}} aria-hidden />
        </Link>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Box
          id={panelId}
          sx={{
            mt: 1,
            p: 1.5,
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
          }}
        >
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: {xs: '1fr', sm: 'max-content 1fr'},
              columnGap: 2,
              rowGap: 0.75,
              alignItems: 'baseline',
            }}
          >
            {SYNTAX_ROWS.map(row => (
              <Fragment key={row.label}>
                <Typography variant="body2" sx={{fontWeight: 600}}>
                  {row.label}
                </Typography>
                <Typography variant="body2" component="div">
                  <Box
                    component="code"
                    sx={{fontFamily: 'monospace', whiteSpace: 'pre-wrap'}}
                  >
                    {row.syntax}
                  </Box>
                  {row.note && (
                    <Box component="span" sx={{color: 'text.secondary', ml: 1}}>
                      {row.note}
                    </Box>
                  )}
                </Typography>
              </Fragment>
            ))}
          </Box>
          <Typography variant="body2" sx={{mt: 1.5, color: 'text.secondary'}}>
            A blank field makes the result blank, unless it has a value when
            blank or is used in isBlank or one of the functions. The result must
            be {isText ? 'text' : 'a number'}.
          </Typography>
        </Box>
      </Collapse>
    </Box>
  );
};
