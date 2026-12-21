# Computed Text

_How to add and configure a Computed Text field in the {{Notebook}}
Editor._

---

## What This Field Does

A Computed Text derives text from an expression over other fields in
the form (and, for child records, fields on the record's parent) — for
example, joining a site code and plot number, or
classifying a measurement into 'Low' / 'Medium' / 'High'. The generated
value is read-only for data collectors; they see the result but cannot
edit it, and it updates automatically as the fields it references
change.

The field stays blank until every field its expression references has a
usable value, so a partially filled form shows no result rather than a
misleading one. An expression can allow for a field that may be left
blank; see [Handling Blank Fields](#handling-blank-fields).

## Adding the Field

To add this field, open the
[ADD A FIELD dialog](../shared-settings/adding-a-field.md), navigate to the **TEXT**
tab, and click the **Computed Text** card. Then click the **ADD FIELD**
button in the lower right.

```{screenshot} field-types-design/computed-text-01-add-field.png
:alt: Adding a Computed Text — the TEXT tab in the ADD A FIELD dialog
:align: right
:width: 100%
```

## Configuring the Field

Click the field's **grey header bar** to expand it and see its settings.
For an overview of the settings shared by all fields — including Field Heading,
Helper Text, Export Title, and the field toolbar — see
[Field Identity](../shared-settings/field-identity.md) and
[Field Toolbar](../shared-settings/field-toolbar.md).

Give the field a meaningful Field Heading (the title collectors see), review
the auto-populated Export Title (the CSV/GIS column header), and add any
desired Helper Text.

```{screenshot} field-types-design/computed-text-02-configured.png
:alt: Computed Text configuration in the {{Notebook}} Editor
:align: right
:width: 100%
```

### Computed Text-Specific Settings

The Computed Text's key feature is the **Expression** editor, which
defines the generated text. Field references are stored as braces
around the field's storage id, and text is joined with the `&`
operator. The editor shows each complete reference as a **chip** with
that field's Field Heading. Hover a chip for the field's type, export title, and
storage id.

To insert into the expression, type `@`. A popup opens at the cursor
listing everything the expression can use: fields, parent and linked
record fields, notebook metadata, functions and constants. Keep typing to
search across all of them, use the arrow keys to move, and press Enter or
Tab to insert. Escape closes the popup. When the form also has parent
fields, linked record fields or metadata, checkboxes under the expression
let you hide the kinds you don't need.

When you compare a choice field with `==` or `!=` and type a quote, a
popup lists that field's options. Keep typing to search by stored value
or display label, then press Enter or Tab to insert the stored value.
Escape closes the popup. This works for choice fields on the same form
and for parent or linked-record choice fields.

If the choice field does not allow **Other**, a value that is not one of
its options (or the reference's [blank default](#handling-blank-fields),
such as `{Field, 'not answered'}`) is reported as an error in the Editor;
a reference's blank default is also offered in the popup. If **Other** is
enabled, custom values written as `Other: text` are accepted without
warning (and offered by the popup), while a bare custom string is allowed
with a warning because collectors' Other answers are stored with the
`Other: ` prefix.

| Setting            | What It Does                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Expression**     | The generated text: literals, operators, and field chips. The stored form uses single-brace storage ids (e.g. `{f_a1b2c3} & '-' & {f_c4d5e6}`). |
| **@**              | Type `@` in the expression to search and insert fields, parent and linked record fields, notebook metadata, functions and constants.            |
| **Choice options** | After `==` or `!=` on a choice field, type a quote to pick from that field's options.                                                           |

The expression is typed and checked when the {{notebook}} is designed —
mixing types is reported as an error in the Editor. The overall
expression must produce **text**. The operators are:

- **Concatenation** (`&`) — joins text, e.g. `{Site-Code} & '-A'`.
- **Arithmetic** (`+ - * / % ^`) — numbers only (useful inside
  conditions).
- **Comparisons** (`< > <= >=`) — two numbers or two texts, producing
  true/false; equality (`==`, `!=`) requires matching types.
- **Logic** (`&&`, `||`, `!`) — true/false values only.
- **Conditionals** — a ternary `condition ? ifTrue : ifFalse`, with a
  true/false condition and same-typed branches. Ternaries can be nested
  to classify values, e.g.
  `{vegType} == 'hedge' ? ({vegHeight} < 3 ? 'Low' : 'High') : 'Medium'`.

Number and checkbox fields can be referenced anywhere in the
expression — only the final result must be text.

Referenced fields are normally in the same form as the Computed Text;
fields on the record's parent can also be referenced (see below). A
Computed Text can reference other Computed Text and Computed Number
fields in the same form, and the `@` popup lists them. It cannot
reference a Templated String in the same form. For record identifiers
(HRIDs), use a [Templated String](templated-string.md) instead.

### Referencing Other Computed Fields

A computed field can build on another computed field in the same form,
for example a `Size-Class` field of `{Volume} > 100 ? 'Large' : 'Small'`
where `Volume` is a Computed Number. The fields are worked out in
dependency order, and fields that depend on each other in a circle are
reported as a **Circular reference** error in the Editor. See
[Referencing Other Computed Fields](../number-fields/computed-number-field.md#referencing-other-computed-fields)
in the Computed Number documentation.

### Referencing Parent Record Values

When the form is a child of another form (linked through a
Child-relation Related Records field), the expression can reference
fields on the record's parent by prefixing the field's reference with
`_PARENT.`, e.g. `{_PARENT.Site-Code} & '-' & {Plot}`. The `@` popup
lists the available parent fields by Field Heading under
**Parent fields**.

Parent references are type checked like any other reference. They may
point at the parent's computed fields and, unlike same-form references,
at its Templated Strings. A referenced computed field gives its current
value; a referenced Templated String gives its stored value.

If a record has no parent, or its parent has been deleted, a parent
reference has no value and the result stays blank, matching the
behaviour for missing same-form values. The generated text is worked
out from the parent's current
values when the record is viewed and in CSV and spatial exports, so a
change to the parent shows without reopening the record. The text is
also stored on save.

The same reference can be used in
[field and section conditions](../../authoring/conditions.md).

### Referencing Linked Record Values

When the form holds a
[Related Records](../relationship-fields/related-records.md) field with
a **Linked** relation that allows only a single link, the expression
can reference fields on the linked record by joining the two field
references with a dot: `{Link-Field.Target-Field}`. For example, with a
Related Records field `Core-Calibration` linking one Calibration record,
`{Core-Calibration.Cutter-ID} & '-' & {Sample-Code}` includes the
linked record's cutter ID. The `@` popup lists the available
fields under **Linked record fields**.

Linked record references are type checked against the linked form, and
may point at the linked record's computed fields and Templated Strings.
A referenced computed field gives its current value; a referenced
Templated String gives its stored value. Fields that allow multiple links, and
Child-relation fields, cannot be referenced this way (children
reference their parent with `_PARENT.`); the editor reports these with
a specific error.

If nothing is linked, or the linked record has been deleted, the
reference has no value and the result stays blank. The value updates
while editing whenever the link is changed. When the linked record
itself changes, the value shows the change the next time this record is
viewed, without reopening it for editing.

A parent or linked record's computed field can itself reference another
record, forming a chain. A chain is followed for up to ten links; past
that, the stored value of the furthest record is used.

The same reference can be used in
[field and section conditions](../../authoring/conditions.md).

### Referencing Notebook Metadata Values

The expression can read a value from the {{notebook}}'s custom metadata
(the custom fields on the Info panel in the {{Notebook}} Editor) using
the `_METADATA.` prefix: `{_METADATA.Field-Name}`. The `@` popup
lists the available fields under **Notebook metadata**.

Every metadata value is text, so it can be joined with `&` and compared
directly, e.g. `{_METADATA.season} & '/' & {Site-Code}`. If the
{{notebook}} has no custom field with that name, the editor reports an
error; at run time a missing value leaves the result blank. A custom
field that an expression references cannot be removed from the Info
panel until the expression is changed.

### Using Constants

Mathematical constants such as `{_CONSTANT.PI}` can be used in any
arithmetic inside the expression (for example within a conditional). See

### Handling Blank Fields

A blank field normally leaves the result blank. Give a reference a
default to use instead, e.g. `{Site-Code, 'unknown'} & '-' & {Plot}`, or
test for a blank with `isBlank`, e.g.
`isBlank({Depth}) ? 'Not measured' : 'Measured'`. The functions `avg`,
`sum`, `min`, `max` and `count` skip blank fields and can be used in any
arithmetic inside the expression. See
[Handling Blank Fields](../number-fields/computed-number-field.md#handling-blank-fields)
in the Computed Number documentation.

### Shared Field Options

Configure any of the shared field options as needed.

For settings shared across all field types — including Annotation,
Uncertainty, Conditions, Copy value to new records, and Display in child
records — see
[Field Options](../shared-settings/field-options.md).

## Tips

- **Type `@` to build expressions** rather than typing
  references by hand. Selecting a field by its Field Heading inserts the exact
  braced reference, so you avoid typos.
- **Pick choice values from the popup** after `==` or `!=` so the stored
  option value is exact.
- **Nest ternaries for classifications** — thresholds like
  Low/Medium/High are a natural fit, as in the example above.
- **The result stays blank until all referenced fields have values.**
  This is intentional — a partially complete record shows no value rather
  than a misleading partial calculation.
- **Computed Texts are read-only for data collectors.** They see the
  generated text but cannot edit it, keeping the value consistent with
  its inputs.
- **String comparisons are exact, including case.** `{vegType} == 'hedge'`
  will not match a value of `Hedge` — the expression takes the other branch
  with no error. When comparing against fixed values, prefer a Choice field
  for the input so the values are exact by construction.
