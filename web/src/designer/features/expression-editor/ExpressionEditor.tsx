// SPDX-License-Identifier: Apache-2.0
/**
 * @file CodeMirror host for computed-field expressions: raw `{id}` document,
 * label chips, debounced onChange, and caret insert for pickers.
 */

import {defaultKeymap, history, historyKeymap} from '@codemirror/commands';
import {Compartment, EditorState, Prec, Transaction} from '@codemirror/state';
import {
  EditorView,
  keymap,
  placeholder as placeholderExtension,
} from '@codemirror/view';
import {Box, Paper, Popper} from '@mui/material';
import {useTheme} from '@mui/material/styles';
import debounce from 'lodash/debounce';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {INPUT_LIMITS} from '../../lib/input-limits';
import {registerPendingEditFlush} from '../../state/pendingEditFlush';
import {outlinedFieldHostSx} from '../../theme/outlinedFieldStyles';
import {
  atCompletionExtension,
  insertOptionsOf,
  reconfigureInsertOptions,
} from './atCompletion';
import {pickerInsert} from './callInsert';
import {ChipDefaultEditor} from './ChipDefaultEditor';
import {setSpanDefault, spanAtChip} from './chipDefault';
import {fallbackChipModel, type ChipCatalog, type ChipModel} from './chipModel';
import {expressionEditorTheme} from './expressionEditorTheme';
import type {InsertOption} from './insertOptions';
import {ExprChipTooltip} from './ExprChipTooltip';
import {
  catalogOf,
  EXPR_CHIP_CLASS,
  reconfigureCatalog,
  refChipExtension,
} from './refChipExtension';

/** Matches the designer DebouncedTextField so typing does not flood Redux. */
const DEBOUNCE_MS = 200;
/** Delay before hiding the chip popover so the pointer can enter it. */
const HOVER_CLOSE_MS = 160;
/** Stable default so an editor with no `@` options does not reconfigure. */
const NO_INSERT_OPTIONS: InsertOption[] = [];

/** Props for {@link ExpressionEditor}. `value` is the stored raw expression. */
export type ExpressionEditorProps = {
  /** Raw expression string (`{f_abc} * 2`). */
  value: string;
  /** Debounced document text after edits or picker insert. */
  onChange: (value: string) => void;
  /** Label / kind lookup; swapped via a CM compartment when fields change. */
  catalog: ChipCatalog;
  /** Options for the `@` popup (see buildInsertOptions). */
  insertOptions?: InsertOption[];
  /** Shown while the expression is empty. Read once, when the editor mounts. */
  placeholder?: string;
  /** Outlined error appearance; compile messages stay outside this component. */
  error?: boolean;
  /** When true, the editor is not editable and chips stay visible. */
  disabled?: boolean;
  'data-testid'?: string;
};

/** Imperative API for pickers and tests. */
export type ExpressionEditorHandle = {
  /** Insert `{id}` at the selection (space-prefixed if needed) and focus. */
  insertRef: (id: string) => void;
  /** Insert `name()` at the selection with the caret between the brackets. */
  insertFunction: (name: string) => void;
  /** Focus the CodeMirror content. */
  focus: () => void;
  /** Current document, including un-debounced keystrokes. */
  getValue: () => string;
};

/**
 * Insert picker text at the main selection and focus. Spacing and the comma
 * between function arguments are worked out by {@link pickerInsert}.
 *
 * @param text - Text to insert, e.g. `{f_abc}` or `avg()`.
 * @param caretOffset - Caret position within `text`; defaults to its end.
 */
const insertAtCursor = (
  view: EditorView,
  text: string,
  caretOffset?: number
) => {
  const {from, to} = view.state.selection.main;
  const edit = pickerInsert(
    view.state.doc.toString(),
    from,
    to,
    text,
    caretOffset
  );
  view.dispatch({
    changes: {from: edit.from, to: edit.to, insert: edit.insert},
    selection: {anchor: edit.caret},
  });
  view.focus();
};

/**
 * The designer UI listens for Mod-z / Mod-y on `window`. CodeMirror's
 * {@link historyKeymap} only `preventDefault`s, so the event still bubbles and
 * both stacks undo. Always consume so an empty CM history still does not
 * trigger Redux undo.
 */
const editorHistoryKeymap = historyKeymap.map(binding => ({
  ...binding,
  preventDefault: true,
  stopPropagation: true,
  run: (view: EditorView) => {
    binding.run?.(view);
    return true;
  },
}));

/** Same keys as the designer window listener in `notebook-editor.tsx`. */
const isDesignerUndoRedoKey = (event: {
  ctrlKey: boolean;
  metaKey: boolean;
  key: string;
}): boolean =>
  (event.ctrlKey || event.metaKey) &&
  (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y');

/**
 * Outlined formula editor. The document is the stored expression; chips are
 * decorations over complete `{ref}` spans. Pickers must call `insertRef` —
 * do not also write Redux in that path or the echo-sync will fight the caret.
 */
export const ExpressionEditor = forwardRef<
  ExpressionEditorHandle,
  ExpressionEditorProps
>(function ExpressionEditor(
  {
    value,
    onChange,
    catalog,
    insertOptions = NO_INSERT_OPTIONS,
    placeholder,
    error = false,
    disabled = false,
    'data-testid': testId = 'expression-editor',
  },
  ref
) {
  const theme = useTheme();
  const parentRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmittedRef = useRef(value);
  const themeCompartment = useRef(new Compartment());
  const editableCompartment = useRef(new Compartment());
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [docValue, setDocValue] = useState(value);
  /** Active chip tooltip, or null when hidden. */
  const [hover, setHover] = useState<{
    ref: string;
    anchorEl: HTMLElement;
  } | null>(null);

  const debouncedEmit = useMemo(
    () =>
      debounce((next: string) => {
        lastEmittedRef.current = next;
        onChangeRef.current(next);
      }, DEBOUNCE_MS),
    []
  );

  useEffect(() => {
    const unregister = registerPendingEditFlush(() => {
      debouncedEmit.flush();
    });
    return () => {
      unregister();
      debouncedEmit.flush();
      debouncedEmit.cancel();
    };
  }, [debouncedEmit]);

  useEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        // Caret at the end until the user places it, so a picker insert
        // before any click appends rather than prepending.
        selection: {anchor: value.length},
        extensions: [
          history(),
          Prec.highest(
            keymap.of([
              {key: 'Tab', preventDefault: false, run: () => false},
              {key: 'Shift-Tab', preventDefault: false, run: () => false},
            ])
          ),
          keymap.of([...editorHistoryKeymap, ...defaultKeymap]),
          EditorView.lineWrapping,
          EditorState.changeFilter.of(
            tr => tr.newDoc.length <= INPUT_LIMITS.LONG_TEXT_MAX_LENGTH
          ),
          catalogOf(catalog),
          refChipExtension,
          insertOptionsOf(insertOptions),
          atCompletionExtension,
          ...(placeholder ? [placeholderExtension(placeholder)] : []),
          themeCompartment.current.of(expressionEditorTheme(theme)),
          editableCompartment.current.of(EditorView.editable.of(!disabled)),
          EditorView.updateListener.of(update => {
            // A deleted or redrawn chip detaches the Popper anchor, which
            // would otherwise leave the tooltip stuck at (0, 0).
            setHover(current =>
              current && !current.anchorEl.isConnected ? null : current
            );
            if (!update.docChanged) return;
            const next = update.state.doc.toString();
            setDocValue(next);
            // Already in the store: our own emit echoing back, or a value we
            // just applied from undo/redo. Re-dispatching fieldUpdated would
            // push a duplicate undo entry and wipe the redo stack.
            if (next === lastEmittedRef.current) {
              debouncedEmit.cancel();
              return;
            }
            debouncedEmit(next);
          }),
        ],
      }),
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Created once; catalog/theme/disabled/value sync via later effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({effects: reconfigureCatalog(catalog)});
  }, [catalog]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({effects: reconfigureInsertOptions(insertOptions)});
  }, [insertOptions]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(
        expressionEditorTheme(theme)
      ),
    });
  }, [theme]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartment.current.reconfigure(
        EditorView.editable.of(!disabled)
      ),
    });
  }, [disabled]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value === current) return;
    if (value === lastEmittedRef.current) return;
    // Mark applied before dispatch so the update listener treats this as an
    // echo. Drop in-progress keystrokes — the store is the undo/redo source.
    lastEmittedRef.current = value;
    debouncedEmit.cancel();
    const head = view.state.selection.main.head;
    view.dispatch({
      changes: {from: 0, to: current.length, insert: value},
      selection: {anchor: Math.min(head, value.length)},
      annotations: Transaction.addToHistory.of(false),
    });
    setDocValue(value);
  }, [debouncedEmit, value]);

  useImperativeHandle(ref, () => ({
    insertRef(id: string) {
      const view = viewRef.current;
      if (!view) return;
      insertAtCursor(view, `{${id}}`);
      // Picker insert used to write Redux immediately; flush so Save/undo
      // see the chip without waiting for the typing debounce.
      debouncedEmit.flush();
    },
    insertFunction(name: string) {
      const view = viewRef.current;
      if (!view) return;
      // Leave the caret between the brackets, ready for the first field.
      insertAtCursor(view, `${name}()`, name.length + 1);
      debouncedEmit.flush();
    },
    focus() {
      viewRef.current?.focus();
    },
    getValue() {
      return viewRef.current?.state.doc.toString() ?? '';
    },
  }));

  /** Cancel a pending popover hide (pointer entered the chip or paper). */
  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  /** Whether focus is in the popover, i.e. its default input is in use. */
  const isPopoverFocused = () =>
    popoverRef.current?.contains(document.activeElement) ?? false;

  /**
   * Hide the popover after {@link HOVER_CLOSE_MS} unless cleared. It stays
   * open while its input has focus.
   */
  const scheduleClose = () => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      if (!isPopoverFocused()) setHover(null);
    }, HOVER_CLOSE_MS);
  };

  /** Open / move the tooltip when the pointer is over a chip. */
  const handleMouseOver = useCallback((event: MouseEvent) => {
    const chip = (event.target as HTMLElement | null)?.closest?.(
      `.${EXPR_CHIP_CLASS}`
    );
    if (!(chip instanceof HTMLElement) || !chip.dataset.ref) return;
    // Do not move the popover away from a default being edited.
    if (isPopoverFocused()) return;
    clearCloseTimer();
    setHover({ref: chip.dataset.ref, anchorEl: chip});
  }, []);

  /** Start the hide timer unless we moved to a child of the same chip. */
  const handleMouseOut = useCallback((event: MouseEvent) => {
    const related = event.relatedTarget;
    const chip = (event.target as HTMLElement | null)?.closest?.(
      `.${EXPR_CHIP_CLASS}`
    );
    if (
      chip instanceof HTMLElement &&
      related instanceof Node &&
      chip.contains(related)
    ) {
      return;
    }
    scheduleClose();
  }, []);

  const hoverModel: ChipModel | null = hover
    ? (catalog.get(hover.ref) ?? fallbackChipModel(hover.ref))
    : null;

  // The hovered chip's span, when its reference can take a default: a valid
  // field, parent, linked or metadata reference in an editable editor.
  const hoverSpan =
    hover && viewRef.current && !disabled
      ? spanAtChip(viewRef.current, hover.anchorEl)
      : undefined;
  const defaultType =
    hoverSpan &&
    hoverModel &&
    !hoverModel.error &&
    hoverModel.kind !== 'CONSTANT' &&
    hoverModel.kind !== 'SYSTEM'
      ? hoverModel.exprType
      : undefined;

  /** Write the hovered chip's default to the document and close. */
  const commitDefault = (source: string | undefined) => {
    const view = viewRef.current;
    const span = view && hover ? spanAtChip(view, hover.anchorEl) : undefined;
    if (view && span) {
      setSpanDefault(view, span, source);
      // Like a picker insert: let Save and undo see it straight away.
      debouncedEmit.flush();
    }
    setHover(null);
  };

  return (
    <>
      <Box
        data-testid={testId}
        data-value={docValue}
        role="group"
        aria-label="Expression"
        aria-multiline="true"
        aria-invalid={error || undefined}
        onMouseOver={handleMouseOver}
        onMouseOut={handleMouseOut}
        onBlur={event => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          debouncedEmit.flush();
        }}
        onKeyDown={(event: KeyboardEvent) => {
          // Fallback if CM does not handle the key (empty history, jsdom).
          if (isDesignerUndoRedoKey(event)) event.stopPropagation();
        }}
        onClick={() => {
          if (!disabled) viewRef.current?.focus();
        }}
        sx={outlinedFieldHostSx(theme, {error, disabled})}
      >
        <Box
          ref={parentRef}
          sx={{'& .cm-editor': {background: 'transparent'}}}
        />
      </Box>
      <Popper
        open={hoverModel !== null}
        anchorEl={hover?.anchorEl}
        placement="top"
        sx={{zIndex: theme.zIndex.tooltip}}
        modifiers={[{name: 'offset', options: {offset: [0, 8]}}]}
      >
        <Paper
          ref={popoverRef}
          elevation={3}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
          onBlur={event => {
            // Focus left the popover: nothing is being edited any more.
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setHover(null);
            }
          }}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === 'Escape') {
              setHover(null);
              viewRef.current?.focus();
            }
          }}
        >
          {hoverModel && <ExprChipTooltip model={hoverModel} />}
          {hoverSpan && defaultType && (
            <ChipDefaultEditor
              key={`${hoverSpan.from}:${hoverSpan.defaultSource ?? ''}`}
              exprType={defaultType}
              defaultSource={hoverSpan.defaultSource}
              onCommit={commitDefault}
            />
          )}
        </Paper>
      </Popper>
    </>
  );
});
