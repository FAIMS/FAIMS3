# Forms Module Documentation

Technical documentation for the FAIMS3 Forms Module.

The FAIMS3 forms module has been completely re-written, and strongly utilises
the data engine, and attachment services, which are part of the `data-model`
package. Efforts have been made to keep an interface layer between the data
engine, attachment engine, and the actual form/field implementations.

## Quick start - adding a new field

For a quick guide on how to create a new field, see [Quickstart: add a new field](./quickstart.md).

## Contents

### Architecture

| Document                                                   | Description                                          |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| [01-overview.md](./01-overview.md)                         | Module structure, dependencies, data flow            |
| [02-form-managers.md](./02-form-managers.md)               | FormManager, EditableFormManager, PreviewFormManager |
| [03-form-vs-view-engine.md](./03-form-vs-view-engine.md)   | Edit mode vs read-only rendering                     |
| [04-dependency-injection.md](./04-dependency-injection.md) | DataEngine, AttachmentService, Navigation            |

### Field System

| Document                                   | Description                       |
| ------------------------------------------ | --------------------------------- |
| [05-field-system.md](./05-field-system.md) | Field registry, adding new fields |
| [06-field-spec.md](./06-field-spec.md)     | UISpec field configuration        |
| [07-validation.md](./07-validation.md)     | Zod schemas, validation modes     |

### Background Tasks

Audio recording and GPS tracking keep running while the user moves around a
notebook. The code is in `library/forms/lib/backgroundTasks`. Open
[background-tasks.drawio](../assets/background-tasks.drawio) in
[draw.io](https://app.diagrams.net) for diagrams of the architecture, saving
with or without the form open, navigation, and the task lifecycle.

A task can alert the user from `run`, wherever they are in the notebook:

```ts
const response = await ctx.alert({
  key: 'limit', // replaces this task's open alert with the same key
  severity: 'warning',
  title: 'Track almost full',
  message: 'Recording will stop soon.',
  actions: [
    {id: 'stop', label: 'Stop & save now', taskAction: 'stop'},
    {id: 'keep', label: 'Keep recording', onSelect: () => {}},
  ],
});
```

- `response.type` is `action` (with an `actionId`), `dismissed`, or `withdrawn`
  if the alert was replaced or its task finished first.
- `taskAction` is sent to the task, as its own buttons are. `onSelect` is a
  callback.
- Set `outlivesTask` if the alert should stay open after the task finishes, and
  `dismissible` to allow closing it with Escape or a tap outside.
- `display` changes the icon, width or source line, or replaces the dialog
  through `render`.

`TaskAlertHost` shows alerts one at a time. They only appear inside the app, not
as system notifications.

`BackgroundTaskBar` and `BackgroundTaskDrawer` show each task's type, state and
progress:

- Set `typeBadge` when registering a task to say what type of work it is, such
  as `{label: 'GPS track', icon: <RouteIcon />}`. Give it an icon if you can: on
  small screens the bar has no room for the label.
- A progress bar only appears when it means something. A task that reports
  `{mode: 'determinate', value}` gets one with its percentage. Otherwise only
  `finite` tasks, and tasks saving after being stopped, get a moving one. A
  `continuous` task with no value shows its status instead, such as "Running" or
  "Paused".
- `progress.label` is shown in every case, so use it to say what is happening,
  such as "Uploading photo 2 of 5". It is cleared when the task is stopped, and
  again when it finishes.
- Tasks are named by their record's current HRID, which the open form passes to
  `setRecordLabel` after each save. The `recordLabel` a task registers with is
  only a starting point. Records that would read the same also show when their
  first task began.
- Saved and discarded tasks leave the list after 5 seconds. Failed ones stay
  until the user retries or dismisses them.
- "Stop & save all" in the drawer stops every task that has a `stop` control,
  and retries failed tasks that hold unsaved data. It only appears when that
  covers more than one task, and at least one of them can be stopped.

All GPS tracks get their locations from one shared `locationSource`
(`GPSTrack/locationSource.ts`). If any track samples more often than every 15
seconds, one continuous watch feeds them all. Otherwise it makes a single
request as each sample falls due. On iOS, location accuracy is one setting for
the whole app, so use `singleFixAccuracy` when getting a location elsewhere, or
a track that is recording may lose accuracy.

### Special Fields

| Document                                                                     | Description            |
| ---------------------------------------------------------------------------- | ---------------------- |
| [08-special-fields/related-record.md](./08-special-fields/related-record.md) | RelatedRecordSelector  |
| [08-special-fields/take-photo.md](./08-special-fields/take-photo.md)         | TakePhoto camera field |
| [08-special-fields/file-uploader.md](./08-special-fields/file-uploader.md)   | FileUploader           |

### Layout and navigation

| Document                               | Description                                            |
| -------------------------------------- | ------------------------------------------------------ |
| [09-sections.md](./09-sections.md)     | TabbedSections, InlineSections                         |
| [10-navigation.md](./10-navigation.md) | Explicit vs implied navigation, breadcrumbs, callbacks |

## Quick Reference

### Adding a New Field

See [05-field-system.md](./05-field-system.md) for detailed instructions.

1. Create field directory: `library/forms/lib/fieldRegistry/fields/MyField/`
2. Define props schema extending `BaseFieldParametersSchema` (from `@faims3/data-model`); export the schema and its inferred type, and surface them via `fieldRegistry/fieldParams.ts`
3. Implement edit component using `FieldWrapper`
4. Implement view component
5. Create `FieldInfo` export with validation schema function
6. Register in `registry.ts`
7. Add a designer prototype in `web/src/designer/fields.tsx` (and a typed editor if it has custom options)
