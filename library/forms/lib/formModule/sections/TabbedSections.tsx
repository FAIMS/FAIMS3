// SPDX-License-Identifier: Apache-2.0
import {
  getFieldLabel,
  getFieldsForView,
  type UiSpecModel,
} from '@faims3/data-model';
import {
  Box,
  Button,
  Link,
  MobileStepper,
  Paper,
  Tab,
  Tabs,
  Theme,
  Typography,
  styled,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {useStore} from '@tanstack/react-form';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {BACKGROUND_TASK_BAR_ID} from '../../backgroundTasks/components/BackgroundTaskBar';
import {useElementWidth} from '../../hooks/useElementWidth';
import {logError} from '../../logging';
import {
  FieldVisibilityMap,
  FormManagerConfig,
  FullFormManagerConfig,
} from '../formManagers/types';
import {FaimsForm} from '../types';
import {getFieldId} from '../utils';
import {FormSection} from './FormSection';

// ============================================================================
// Constants
// ============================================================================

/**
 * Maximum number of field errors to display in the current section
 * before showing a "and X more..." message.
 */
const MAX_VISIBLE_FIELD_ERRORS = 2;

/** Minimum width (in pixels) per step before switching to mobile stepper view */
const MIN_STEP_WIDTH_PX = 120;

/** Vertical spacing (in theme spacing units) around the error summary panel */
const ERROR_PANEL_VERTICAL_SPACING = 2;

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Scrolls the viewport to bring a specific form field into view.
 *
 * Uses smooth scrolling animation and centers the field vertically in the
 * viewport for optimal visibility.
 *
 * @param fieldId - The field identifier used to construct the DOM element ID
 * @returns true if the element was found and scrolled to, false otherwise
 */
const scrollToField = (fieldId: string): boolean => {
  const elementId = getFieldId({fieldId});
  const element = document.getElementById(elementId);

  if (element) {
    element.scrollIntoView({behavior: 'smooth', block: 'center'});
    return true;
  }

  return false;
};

/**
 * Scrolls the viewport to bring a specific element into view.
 *
 * Uses smooth scrolling animation and positions the element at the top
 * of the viewport for optimal visibility during navigation.
 * We need to implement our own scrolling here because on mobile, the top
 * of the screen is blocked by the app bar. So we move the element to just
 * below the app bar. (Note: 'app-bar' ID is set in app/src/gui/layout/appBar.tsx)
 * The background task bar sticks there too while something is recording.
 *
 * @param element - The DOM element to scroll to
 */
const toolBarHeight = document.getElementById('app-bar')?.clientHeight ?? 80;
const scrollToElement = (element: HTMLElement | null): void => {
  if (element) {
    const rect = element.getBoundingClientRect();
    const windowRect = document.body.getBoundingClientRect();
    let safeAreaInsetTop = 100;
    try {
      safeAreaInsetTop = parseInt(
        getComputedStyle(document.documentElement).getPropertyValue('--sat')
      );
    } catch (e) {
      logError(
        new Error('Failed to get safe area inset top. Defaulting to 100.'),
        {error: e}
      );
    }

    const taskBarHeight =
      document.getElementById(BACKGROUND_TASK_BAR_ID)?.offsetHeight ?? 0;

    window.scrollTo(
      0,
      rect.top -
        windowRect.top -
        toolBarHeight -
        safeAreaInsetTop -
        taskBarHeight
    );
  }
};

/**
 * Retrieves the human-readable label for a form section from the UI specification.
 *
 * Falls back to the section ID if no label is defined in the spec.
 *
 * @param uiSpec - The UI specification containing view definitions
 * @param sectionId - The identifier of the section/view
 * @returns The display label for the section
 */
const getSectionLabel = (uiSpec: UiSpecModel, sectionId: string): string => {
  return uiSpec.views[sectionId]?.label ?? sectionId;
};

/**
 * Groups validation errors by their containing section.
 *
 * Iterates through all sections and identifies which fields with errors
 * belong to each section, creating a mapping of section IDs to their
 * error field names.
 *
 * @param errors - Map of field names to their error message arrays
 * @param sections - Ordered array of section IDs in the form
 * @param uiSpec - The UI specification defining field-to-section mappings
 * @returns Object mapping section IDs to arrays of field names with errors
 */
const groupErrorsBySection = (
  errors: Record<string, string[]>,
  sections: string[],
  uiSpec: UiSpecModel
): Record<string, string[]> => {
  const result: Record<string, string[]> = {};

  for (const sectionId of sections) {
    // Get all fields belonging to this section
    const sectionFields = getFieldsForView(uiSpec, sectionId);

    // Filter to only fields that have errors
    const sectionErrorFields = Object.keys(errors).filter(fieldName =>
      sectionFields.includes(fieldName)
    );

    // Only include sections that actually have errors
    if (sectionErrorFields.length > 0) {
      result[sectionId] = sectionErrorFields;
    }
  }

  return result;
};

/**
 * Determines the appropriate colour for a step indicator based on its state.
 *
 * Priority order: error (red) > active (primary) > completed (primary) > inactive (grey)
 *
 * @param isActive - Whether this step is currently selected
 * @param isCompleted - Whether this step has been visited and has no errors
 * @param hasError - Whether this step contains validation errors
 * @param theme - MUI theme object for accessing palette colours
 * @returns The appropriate colour value from the theme
 */
const getStepColor = (
  isActive: boolean,
  isCompleted: boolean,
  hasError: boolean,
  theme: Theme
): string => {
  // The theme should have these - but typing unclear
  const themeAny = theme as {
    stepperColors?: {
      current?: string;
      visited?: string;
      error?: string;
      notVisited?: string;
    };
  };

  if (hasError)
    return themeAny.stepperColors?.error ?? theme.palette.error.main;
  if (isActive)
    return themeAny.stepperColors?.current ?? theme.palette.primary.main;
  if (isCompleted)
    return themeAny.stepperColors?.visited ?? theme.palette.success.main;
  return themeAny.stepperColors?.notVisited ?? theme.palette.grey[400];
};

const getMobileStepperBackground = (theme: Theme): string => {
  const themeAny = theme as {
    stepperColors?: {
      mobileBackground?: string;
    };
  };
  return (
    themeAny.stepperColors?.mobileBackground ?? theme.palette.background.paper
  );
};

/**
 * Checks whether a section contains any validation errors.
 *
 * Cross-references the current error state with the fields defined
 * in the specified section to determine if any errors exist.
 *
 * @param sectionId - The section to check for errors
 * @param errors - Current map of field errors
 * @param uiSpec - UI specification for field lookups
 * @returns true if the section contains at least one field with errors
 */
const checkHasErrors = (
  sectionId: string,
  errors: Record<string, string[]>,
  uiSpec: UiSpecModel
): boolean => {
  const fields = getFieldsForView(uiSpec, sectionId);
  return Object.keys(errors).some(errorField => fields.includes(errorField));
};

/**
 * Checks whether a section has been visited by the user.
 *
 * A section is considered visited if any of its fields have been touched.
 * This is used to determine if a section should show the "completed" visual
 * state in the stepper.
 *
 * @param sectionId - The section to check for visited status
 * @param fieldMeta - The field metadata from form state containing touch info
 * @param uiSpec - UI specification for field lookups
 * @returns true if at least one field in the section has been touched
 */
const checkSectionVisited = (
  sectionId: string,
  fieldMeta: Record<
    string,
    {isTouched: boolean; errors: unknown[]} | undefined
  >,
  uiSpec: UiSpecModel
): boolean => {
  const fields = getFieldsForView(uiSpec, sectionId);
  return fields.some(fieldName => fieldMeta[fieldName]?.isTouched === true);
};

// ============================================================================
// Styled Components
// ============================================================================

/**
 * Custom styled Tab component for the desktop stepper view.
 *
 * Provides visual step indicators with connecting lines between steps.
 * The ::after pseudo-element creates the horizontal connector line.
 */
const StepperTab = styled(Tab)(() => ({
  textTransform: 'none',
  overflow: 'visible',
  minHeight: '70px',
  flex: 1,
  position: 'relative',
  zIndex: 1,
  display: 'flex',
  justifyContent: 'flex-start',
  alignItems: 'center',
  // Offset to align the circle center with connector line
  paddingTop: '14px',

  backgroundColor: 'transparent',
  '&.Mui-selected': {
    backgroundColor: 'transparent',
  },

  // Connector line between steps
  '&::after': {
    content: '""',
    position: 'absolute',
    top: '27px',
    left: '50%',
    width: '100%',
    height: '2px',
    backgroundColor: '#383534',
    zIndex: -1,
  },

  // Hide connector on the last tab
  '&:last-child::after': {
    display: 'none',
  },
}));

// ============================================================================
// Sub-Components
// ============================================================================

/**
 * Props for the ErrorSummaryPanel component.
 */
interface ErrorSummaryPanelProps {
  /** Map of field names to their validation error messages */
  errors: Record<string, string[]>;
  /** UI specification for field label lookups */
  uiSpec: UiSpecModel;
  /** Currently active/visible section ID */
  activeSection: string;
  /** All section IDs in display order */
  sections: string[];
  /** Callback to navigate to a specific field, potentially in another section */
  onNavigateToField: (sectionId: string, fieldName: string) => void;
  /** Callback to navigate to a different section (without specific field) */
  onNavigateToSection: (sectionId: string) => void;
}

/**
 * Displays a summary of form validation errors with navigation links.
 *
 * For the current section, shows detailed error messages with clickable
 * links to scroll to each problematic field. For other sections, shows
 * simplified links to navigate to those sections without listing
 * individual field errors.
 *
 * The panel is styled as a warning box with error-coloured border.
 * It only renders when there are actual errors to display.
 */
const ErrorSummaryPanel: React.FC<ErrorSummaryPanelProps> = ({
  errors,
  uiSpec,
  activeSection,
  sections,
  onNavigateToField,
  onNavigateToSection,
}) => {
  const theme = useTheme();

  // Group all errors by their containing section for organised display
  const errorsBySection = useMemo(
    () => groupErrorsBySection(errors, sections, uiSpec),
    [errors, sections, uiSpec]
  );

  // Separate current section errors from other sections
  const currentSectionErrors = errorsBySection[activeSection] ?? [];
  const otherSectionsWithErrors = Object.entries(errorsBySection).filter(
    ([sectionId]) => sectionId !== activeSection
  );

  // Don't render anything if there are no errors
  if (Object.keys(errors).length === 0) {
    return null;
  }

  // Calculate visible vs hidden errors for current section
  const visibleCurrentSectionErrors = currentSectionErrors.slice(
    0,
    MAX_VISIBLE_FIELD_ERRORS
  );
  const hiddenCurrentSectionErrorCount =
    currentSectionErrors.length - MAX_VISIBLE_FIELD_ERRORS;

  /**
   * Handles click on a field link - prevents default anchor behaviour
   * and triggers navigation callback.
   */
  const handleFieldClick = (
    e: React.MouseEvent,
    sectionId: string,
    fieldName: string
  ) => {
    e.preventDefault();
    onNavigateToField(sectionId, fieldName);
  };

  /**
   * Handles click on a section link - navigates to the section
   * without targeting a specific field.
   */
  const handleSectionClick = (e: React.MouseEvent, sectionId: string) => {
    e.preventDefault();
    onNavigateToSection(sectionId);
  };

  /**
   * Renders a clickable link to a specific field with its error messages.
   * Used for displaying errors in the current section.
   */
  const renderFieldLink = (sectionId: string, fieldId: string) => {
    const label = getFieldLabel(uiSpec, fieldId);
    const fieldErrors = errors[fieldId] ?? [];

    // Deduplicate errors - onMount validation can cause duplicates
    const uniqueErrors = Array.from(new Set(fieldErrors));

    return (
      <Box key={fieldId} component="li" sx={{py: 0.25}}>
        <Link
          href={`#${getFieldId({fieldId})}`}
          onClick={e => handleFieldClick(e, sectionId, fieldId)}
          sx={{
            color: theme.palette.error.dark,
            textDecoration: 'underline',
            cursor: 'pointer',
            fontWeight: 500,
            fontSize: '0.813rem',
            '&:hover': {
              color: theme.palette.error.main,
            },
          }}
        >
          {label}
        </Link>

        {/* Display the first error message, with count of additional errors */}
        {uniqueErrors.length > 0 && (
          <Typography
            component="span"
            variant="caption"
            sx={{color: theme.palette.text.secondary, ml: 1}}
          >
            — {uniqueErrors[0]}
            {uniqueErrors.length > 1 && ` (+${uniqueErrors.length - 1} more)`}
          </Typography>
        )}
      </Box>
    );
  };

  /**
   * Renders a simplified link to a section with error count.
   * Used for displaying errors in other (non-active) sections.
   */
  const renderSectionLink = (sectionId: string, errorCount: number) => {
    const sectionLabel = getSectionLabel(uiSpec, sectionId);

    return (
      <Box key={sectionId} component="li" sx={{py: 0.25}}>
        <Link
          href="#"
          onClick={e => handleSectionClick(e, sectionId)}
          sx={{
            color: theme.palette.error.dark,
            textDecoration: 'underline',
            cursor: 'pointer',
            fontWeight: 500,
            fontSize: '0.813rem',
            '&:hover': {
              color: theme.palette.error.main,
            },
          }}
        >
          {sectionLabel}
        </Link>

        {/* Show count of errors in this section */}
        <Typography
          component="span"
          variant="caption"
          sx={{color: theme.palette.text.secondary, ml: 1}}
        >
          — {errorCount} {errorCount === 1 ? 'error' : 'errors'}
        </Typography>
      </Box>
    );
  };

  return (
    <Paper
      elevation={0}
      sx={{
        my: ERROR_PANEL_VERTICAL_SPACING,
        p: 2.5,
        border: '1px solid',
        borderColor: theme.palette.error.light,
        borderRadius: 1,
      }}
    >
      {/* Panel header */}
      <Typography
        variant="subtitle1"
        sx={{
          fontWeight: 600,
          color: theme.palette.text.primary,
          mb: 1.5,
        }}
      >
        Please fix the following errors
      </Typography>

      {/* Current section errors - shown with full detail */}
      {visibleCurrentSectionErrors.length > 0 && (
        <Box sx={{mb: otherSectionsWithErrors.length > 0 ? 2 : 0}}>
          <Box component="ul" sx={{m: 0, pl: 2.5, listStyle: 'disc'}}>
            {visibleCurrentSectionErrors.map(fieldName =>
              renderFieldLink(activeSection, fieldName)
            )}
            {hiddenCurrentSectionErrorCount > 0 && (
              <Box
                component="li"
                sx={{
                  py: 0.25,
                  color: theme.palette.text.secondary,
                  fontSize: '0.813rem',
                }}
              >
                and {hiddenCurrentSectionErrorCount} more...
              </Box>
            )}
          </Box>
        </Box>
      )}

      {/* Other section errors - shown as simplified section links */}
      {otherSectionsWithErrors.length > 0 && (
        <Box>
          <Typography
            variant="body2"
            sx={{
              fontWeight: 600,
              color: theme.palette.text.primary,
              mb: 1,
            }}
          >
            In other sections:
          </Typography>
          <Box component="ul" sx={{m: 0, pl: 2.5, listStyle: 'disc'}}>
            {otherSectionsWithErrors.map(([sectionId, fieldNames]) =>
              renderSectionLink(sectionId, fieldNames.length)
            )}
          </Box>
        </Box>
      )}
    </Paper>
  );
};

/**
 * Props for the SectionNavigationStepper component.
 */
interface SectionNavigationStepperProps {
  /** Total number of steps/sections in the form */
  totalSteps: number;
  /** Zero-based index of the currently active step */
  activeStep: number;
  /** Callback invoked when the user clicks Next or Back */
  onStep: (direction: 'next' | 'back') => void;
  /** Optional handler for completing the form on the final section */
  onCompleteHandler?: {
    label: string;
    onClick: () => void;
  };
  /** When true, navigation is blocked (e.g. photo saving); buttons are disabled */
  navigationBlocked?: boolean;
}

/**
 * Renders the section navigation stepper with Next/Back buttons.
 *
 * Used at the top of the mobile view, and at the bottom on every screen size
 * so tablet/desktop users also get Back/Next navigation.
 *
 * @param totalSteps - The total number of sections in the form
 * @param activeStep - The current zero-based step index
 * @param onStep - Callback to handle navigation direction
 * @param theme - MUI theme for styling
 */
const SectionNavigationStepper: React.FC<SectionNavigationStepperProps> = ({
  totalSteps,
  activeStep,
  onStep,
  onCompleteHandler,
  navigationBlocked = false,
}) => {
  const theme = useTheme();
  const isLastStep = activeStep === totalSteps - 1;
  const blockedSx = navigationBlocked
    ? {
        '@keyframes blockedPulse': {
          '0%': {opacity: 1},
          '50%': {opacity: 0.35},
          '100%': {opacity: 1},
        },
        animation: 'blockedPulse 0.9s ease-in-out infinite',
      }
    : undefined;

  return (
    <MobileStepper
      variant="text"
      steps={totalSteps}
      position="static"
      activeStep={activeStep}
      slotProps={{
        root: {
          square: false,
          sx: {
            backgroundColor: getMobileStepperBackground(theme),
            borderRadius: 1,
            border: `1px solid ${theme.palette.divider}`,
            py: 0.75,
            px: 1,
          },
        },
      }}
      nextButton={
        isLastStep && onCompleteHandler ? (
          <Button
            size="small"
            onClick={onCompleteHandler.onClick}
            disabled={navigationBlocked}
            sx={{fontWeight: 'bold', color: 'success', ...(blockedSx as any)}}
          >
            {onCompleteHandler.label}
          </Button>
        ) : (
          <Button
            size="small"
            onClick={() => onStep('next')}
            disabled={isLastStep || navigationBlocked}
            sx={{fontWeight: 'bold', ...(blockedSx as any)}}
          >
            Next
          </Button>
        )
      }
      backButton={
        <Button
          size="small"
          onClick={() => onStep('back')}
          disabled={activeStep === 0 || navigationBlocked}
          sx={{fontWeight: 'bold', ...(blockedSx as any)}}
        >
          Back
        </Button>
      }
    />
  );
};

// ============================================================================
// Main Component
// ============================================================================

/**
 * Props for the TabbedSectionDisplay component.
 */
interface TabbedSectionDisplayProps {
  /** TanStack Form instance managing the form state */
  form: FaimsForm;
  /** Unique identifier for this form within the viewsets */
  formId: string;
  /** UI specification defining form structure, fields, and views */
  spec: UiSpecModel;
  /** Configuration for the form manager (renderers, validators, etc.) */
  config: FormManagerConfig;
  /**
   * Optional visibility map controlling which fields/sections are shown.
   * When undefined, all fields and sections are visible.
   */
  fieldVisibilityMap: FieldVisibilityMap | undefined;
  /**
   * Optional handler for the mobile stepper's complete action on the final section.
   * When provided, replaces the disabled "Next" button with a clickable button.
   */
  onCompleteHandler?: {
    label: string;
    onClick: () => void;
  };
  /** Programmatic request (e.g. from BackgroundTaskDrawer) to jump to a field */
  navigateToFieldRequest?: {fieldId: string; nonce: number} | null;
}

/**
 * Displays form sections in a tabbed interface with responsive behaviour.
 *
 * This component provides two display modes:
 *
 * **Desktop View (default)**:
 * - Horizontal tabs with numbered step indicators
 * - Connecting lines between steps
 * - Visual feedback for errors (red indicators) and completed sections (primary colour)
 * - Hover effects on step circles
 *
 * **Mobile View** (activated when screen is small or tabs would be too cramped):
 * - Simplified stepper with Next/Back buttons at both top and bottom
 * - Header for navigation at top
 * - Bottom navigation bar for convenient access after scrolling
 * - Step count indicator (e.g., "2 of 5")
 * - Automatic scroll to top navigation when changing sections
 *
 * The component automatically switches between modes based on:
 * 1. Screen width (below 'sm' breakpoint)
 * 2. Available width per tab (below MIN_STEP_WIDTH_PX threshold)
 *
 * **Error Handling**:
 * - Displays error summary panels above and below the form content
 * - Current section errors show detailed field links with messages
 * - Other section errors show simplified navigation links
 * - Clicking error links scrolls to the field or navigates to the section
 *
 * **Field Validation Behaviour**:
 * - When leaving a section, all fields in that section are marked as touched
 * - This triggers validation display for any incomplete required fields
 * - Visited sections without errors display with the "completed" colour
 */
export const TabbedSectionDisplay: React.FC<TabbedSectionDisplayProps> = ({
  form,
  formId,
  spec,
  config,
  fieldVisibilityMap,
  onCompleteHandler,
  navigateToFieldRequest,
}) => {
  const theme = useTheme();

  // Extract form configuration from the UI spec
  const formSpec = spec.viewsets[formId];
  const sections = formSpec.views;

  // Subscribe to field metadata to track validation errors and touched state
  const fieldMeta = useStore(form.store, state => state.fieldMeta);

  // Build errors map from field metadata
  const errors: Record<string, string[]> = useMemo(() => {
    const errorMap: Record<string, string[]> = {};

    for (const [fieldName, meta] of Object.entries(fieldMeta)) {
      if (meta && meta.errors.length > 0) {
        errorMap[fieldName] = meta.errors as string[];
      }
    }

    return errorMap;
  }, [fieldMeta]);

  // Filter sections to only those that are visible based on the visibility map
  let visibleSections = [];
  if (!fieldVisibilityMap) {
    visibleSections = sections;
  } else {
    const visibleViews = Object.keys(fieldVisibilityMap);
    visibleSections = sections.filter(
      sectionId =>
        // Must be present in the visibility map and have at least one visible
        // field
        visibleViews.includes(sectionId) &&
        fieldVisibilityMap[sectionId].length > 0
    );
  }

  // Track the currently active section
  const [activeSection, setActiveSection] = useState<string>(
    visibleSections[0] ?? sections[0]
  );
  const activeIndex = visibleSections.indexOf(activeSection);

  // Measure container width for responsive behaviour
  const containerRef = useRef<HTMLDivElement>(null);
  const containerWidth = useElementWidth(containerRef);

  // Reference to the mobile navigation header for scroll-to-top functionality
  const mobileNavHeaderRef = useRef<HTMLDivElement>(null);

  // Determine if we should use mobile view based on screen size
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('sm'));

  // Check if sections would be too cramped in desktop view
  const isTooDense =
    containerWidth > 0 && containerWidth / sections.length < MIN_STEP_WIDTH_PX;

  // Use mobile view if either condition is met
  const showMobileView = isSmallScreen || isTooDense;

  // Block section navigation while a photo/file is being saved to PouchDB (prevents data loss)
  const isNavigationBlocked =
    config.mode === 'full' &&
    (config as FullFormManagerConfig).attachmentSaving?.isSaving() === true;

  // Handle initial navigation context - scroll to field if specified
  useEffect(() => {
    if (config.mode === 'full') {
      if (config.navigationContext.scrollTarget !== undefined) {
        const targetFieldId = config.navigationContext.scrollTarget.fieldId;

        // Find which section contains this field
        const targetSection = sections.find(sectionId => {
          const sectionFields = getFieldsForView(spec, sectionId);
          return sectionFields.includes(targetFieldId);
        });

        if (targetSection) {
          // Navigate to the section if it's different from current
          if (targetSection !== activeSection) {
            setActiveSection(targetSection);
          }

          // Scroll to the field after a delay to allow rendering
          const timeout = setTimeout(() => {
            scrollToField(targetFieldId);
          }, 500);

          return () => {
            clearTimeout(timeout);
          };
        }
      }
    }
  }, []);

  // Handle programmatic field navigation (e.g. "Go to field" in BackgroundTaskDrawer)
  useEffect(() => {
    const targetFieldId = navigateToFieldRequest?.fieldId;
    if (!targetFieldId) return;
    const targetSection = sections.find(sectionId =>
      getFieldsForView(spec, sectionId).includes(targetFieldId)
    );
    if (!targetSection) return;
    if (targetSection !== activeSection) {
      setActiveSection(targetSection);
      const timeout = setTimeout(() => {
        scrollToField(targetFieldId);
      }, 150);
      return () => clearTimeout(timeout);
    }
    scrollToField(targetFieldId);
    // Only respond to new requests (nonce changes on each click)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigateToFieldRequest]);

  // Reset activeSection if it's no longer in visibleSections - this could
  // happen if the visible sections update was debounced post user-navigation -
  // edge case management
  useEffect(() => {
    if (
      visibleSections.length > 0 &&
      !visibleSections.includes(activeSection)
    ) {
      // Current section is no longer visible, navigate to the first visible section
      setActiveSection(visibleSections[0]);
    }
  }, [visibleSections, activeSection]);

  // keep section in sync with an externally selected section id
  // from Designer (when provided).
  const previewSectionId =
    config.mode === 'preview' ? config.previewSectionId : undefined;
  useEffect(() => {
    if (config.mode !== 'preview') return;
    const targetSection = previewSectionId;
    if (!targetSection) return;
    if (!visibleSections.includes(targetSection)) return;
    if (targetSection === activeSection) return;
    setActiveSection(targetSection);
  }, [config.mode, previewSectionId, visibleSections, activeSection]);

  /**
   * Optionally marks all fields in the current section as touched and triggers validation.
   *
   * This is called when navigating away from a section. However, to allow users to
   * quickly skim through sections without being confronted with validation errors,
   * we only treat a section as "viewed" (and thus mark its fields as touched) if at
   * least one field in that section has already been interacted with (touched/changed).
   */
  const handleSectionExit = useCallback(() => {
    const sectionFields = getFieldsForView(spec, activeSection);

    // Determine if the user has changed at least one field value in this section
    const hasDirtyField = sectionFields.some(fieldName => {
      const meta = fieldMeta[fieldName] as {isDirty?: boolean} | undefined;
      return meta?.isDirty === true;
    });

    // If no field value has been changed in this section, skip marking it as
    // viewed so that users can preview sections without triggering validation.
    if (!hasDirtyField) {
      return;
    }

    // Otherwise, mark all fields in the section as touched
    for (const fieldName of sectionFields) {
      form.setFieldMeta(fieldName, meta => ({
        ...meta,
        isTouched: true,
      }));
    }

    // Already-touched fields validate immediately (existing section-exit
    // behaviour). A follow-up pass waits for the new isTouched flags so
    // never-focused fields such as TakePhoto are included in ONLY_TOUCHED.
    form.validate('change');
    queueMicrotask(() => {
      form.validate('change');
    });
  }, [form, spec, activeSection, fieldMeta]);

  /**
   * Handles navigation to a specific field, potentially in another section.
   *
   * If the field is in the current section, scrolls to it immediately.
   * If in another section, navigates to that section first.
   * Does nothing while attachment saving is in progress.
   */
  const handleNavigateToField = useCallback(
    (sectionId: string, fieldName: string) => {
      if (isNavigationBlocked) return;

      if (sectionId === activeSection) {
        // Same section - just scroll to the field
        scrollToField(fieldName);
      } else {
        // Different section - navigate first, scroll will happen after render
        handleSectionExit();
        setActiveSection(sectionId);

        // Use requestAnimationFrame to scroll after the new section renders
        requestAnimationFrame(() => {
          // Small delay to ensure DOM has updated
          setTimeout(() => scrollToField(fieldName), 100);
        });
      }
    },
    [activeSection, handleSectionExit, isNavigationBlocked]
  );

  /**
   * Handles navigation to a different section without targeting a specific field.
   * Does nothing while attachment saving is in progress.
   */
  const handleNavigateToSection = useCallback(
    (sectionId: string) => {
      if (isNavigationBlocked) return;

      if (sectionId !== activeSection) {
        handleSectionExit();
        setActiveSection(sectionId);
        // If in mobile view - then scroll to top
        if (mobileNavHeaderRef.current) {
          requestAnimationFrame(() => {
            scrollToElement(mobileNavHeaderRef.current);
          });
        }
      }
    },
    [activeSection, handleSectionExit, isNavigationBlocked]
  );

  /**
   * Handles tab change in desktop view.
   * No-op while attachment saving is in progress.
   */
  const handleTabChange = (_event: React.SyntheticEvent, newValue: string) => {
    if (isNavigationBlocked) return;

    handleSectionExit();
    setActiveSection(newValue);
  };

  /**
   * Handles next/back navigation in mobile view.
   *
   * After changing sections, scrolls the viewport to bring the top
   * navigation header into view for better user orientation.
   * Does nothing while attachment saving is in progress (photo/file not yet in PouchDB).
   */
  const handleStep = useCallback(
    (direction: 'next' | 'back') => {
      if (isNavigationBlocked) return;

      handleSectionExit();

      const nextIndex =
        direction === 'next' ? activeIndex + 1 : activeIndex - 1;

      if (nextIndex >= 0 && nextIndex < visibleSections.length) {
        setActiveSection(visibleSections[nextIndex]);

        // Scroll to the top navigation header after section change
        // Use requestAnimationFrame to ensure the DOM has updated
        requestAnimationFrame(() => {
          scrollToElement(mobileNavHeaderRef.current);
        });
      }
    },
    [activeIndex, handleSectionExit, visibleSections, isNavigationBlocked]
  );

  // Check if the active section should be displayed
  const shouldShowActiveSection = visibleSections.includes(activeSection);

  return (
    <Box ref={containerRef} sx={{width: '100%'}}>
      {/* Navigation: Desktop tabs or Mobile stepper */}
      {!showMobileView ? (
        // ================================================================
        // Desktop View - Horizontal tabs with step indicators
        // ================================================================
        <Box sx={{py: 1}}>
          <Box
            sx={{
              overflowX: 'visible',
              position: 'relative',
              zIndex: 1,
              padding: '15px 0',
            }}
          >
            <Tabs
              value={activeSection}
              onChange={handleTabChange}
              variant="fullWidth"
              scrollButtons="auto"
              allowScrollButtonsMobile
              sx={{
                overflowY: 'hidden',
                pointerEvents: isNavigationBlocked ? 'none' : 'auto',
                opacity: isNavigationBlocked ? 0.6 : 1,
                '& .MuiTabs-flexContainer': {
                  alignItems: 'flex-start',
                },
                // Hide the default underline indicator
                '& .MuiTabs-indicator': {display: 'none'},
              }}
            >
              {visibleSections.map((sectionId: string, index: number) => {
                const isActive = activeSection === sectionId;
                const hasError = checkHasErrors(sectionId, errors, spec);
                const isVisited = checkSectionVisited(
                  sectionId,
                  fieldMeta,
                  spec
                );

                // Section is completed if visited, not active, and has no errors
                const isCompleted = isVisited && !isActive && !hasError;

                const label = spec.views[sectionId]?.label ?? sectionId;

                return (
                  <StepperTab
                    key={sectionId}
                    value={sectionId}
                    disableRipple
                    disabled={isNavigationBlocked}
                    label={
                      <Box
                        sx={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          // Hover effect on the step circle
                          '&:hover': {
                            '& .step-circle': {
                              transform: 'scale(1.1)',
                              boxShadow: '0px 2px 6px rgba(0, 0, 0, 0.2)',
                            },
                          },
                        }}
                      >
                        {/* Step number circle */}
                        <Box
                          className="step-circle"
                          sx={{
                            width: '26px',
                            height: '26px',
                            borderRadius: '50%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '1rem',
                            fontWeight: 'bold',
                            zIndex: 10,
                            transition: 'all 0.3s ease-in-out',
                            transform: isActive ? 'scale(1.1)' : 'scale(1)',
                            boxShadow: isActive
                              ? '0px 4px 12px rgba(0, 0, 0, 0.3)'
                              : '0px 2px 4px rgba(0, 0, 0, 0.15)',
                            color: '#fff',
                            bgcolor: getStepColor(
                              isActive,
                              isCompleted,
                              hasError,
                              theme
                            ),
                          }}
                        >
                          {index + 1}
                        </Box>

                        {/* Step label */}
                        <Typography
                          sx={{
                            mt: 1,
                            transform: isActive ? 'scale(1.1)' : 'scale(1)',
                            color: isActive
                              ? theme.palette.primary.dark
                              : theme.palette.grey[600],
                            fontWeight: 'bold',
                            transition: 'color 0.3s ease-in-out',
                            fontSize: '1rem',
                            whiteSpace: 'normal',
                            textAlign: 'center',
                          }}
                        >
                          {label}
                        </Typography>
                      </Box>
                    }
                  />
                );
              })}
            </Tabs>
          </Box>
        </Box>
      ) : (
        // ================================================================
        // Mobile View - Stepper with Next/Back buttons (top)
        // ================================================================
        <Box>
          {/* Navigation header */}
          <Box
            ref={mobileNavHeaderRef}
            sx={{
              p: 0.75,
            }}
          >
            <SectionNavigationStepper
              totalSteps={visibleSections.length}
              activeStep={activeIndex}
              onStep={handleStep}
              onCompleteHandler={onCompleteHandler}
              navigationBlocked={isNavigationBlocked}
            />
          </Box>

          {/* Section title for mobile view */}
          <Typography variant="h4" align="center" sx={{mt: 1, mb: 0}}>
            {spec.views[activeSection]?.label}
          </Typography>
        </Box>
      )}

      {/* Error summary panel - Top position */}
      <ErrorSummaryPanel
        errors={errors}
        uiSpec={spec}
        activeSection={activeSection}
        sections={sections}
        onNavigateToField={handleNavigateToField}
        onNavigateToSection={handleNavigateToSection}
      />

      {/* Active section content */}
      <Box
        role="tabpanel"
        sx={{mt: showMobileView ? 1.25 : ERROR_PANEL_VERTICAL_SPACING}}
      >
        {shouldShowActiveSection ? (
          <FormSection
            key={activeSection}
            form={form}
            uiSpec={spec}
            section={activeSection}
            config={config}
            fieldVisibilityMap={fieldVisibilityMap}
          />
        ) : (
          <Typography variant="subtitle1" sx={{textAlign: 'center', py: 4}}>
            This section is not currently visible. Select another section.
          </Typography>
        )}
      </Box>

      {/* Error summary panel - Bottom position */}
      <ErrorSummaryPanel
        errors={errors}
        uiSpec={spec}
        activeSection={activeSection}
        sections={sections}
        onNavigateToField={handleNavigateToField}
        onNavigateToSection={handleNavigateToSection}
      />

      {/* Bottom navigation bar - rendered on all screen sizes so tablet and
          desktop users get Back/Next without relying on the section tabs. */}
      <Box
        sx={{
          mt: ERROR_PANEL_VERTICAL_SPACING,
          p: 0.75,
        }}
      >
        <SectionNavigationStepper
          totalSteps={visibleSections.length}
          activeStep={activeIndex}
          onStep={handleStep}
          onCompleteHandler={onCompleteHandler}
          navigationBlocked={isNavigationBlocked}
        />
      </Box>
    </Box>
  );
};
