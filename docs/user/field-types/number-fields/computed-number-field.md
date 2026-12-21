# Computed Number

_How to add and configure a Computed Number field in the {{Notebook}}
Editor._

---

## What This Field Does

A Computed Number derives a number from an expression over other fields
in the form (and, for child records, fields on the record's parent) —
for example, multiplying a mass field by a count, or
averaging two measurements. The generated value is read-only for data
collectors; they see the result but cannot edit it, and it updates
automatically as the fields it references change.

The field stays blank until every field its expression references has a
usable value, so a partially filled form shows no result rather than a
misleading one. An expression can allow for a field that may be left
blank; see [Handling Blank Fields](#handling-blank-fields).

## Adding the Field

To add this field, open the
[ADD A FIELD dialog](../shared-settings/adding-a-field.md), navigate to the **NUMBERS**
tab, and click the **Computed Number** card. Then click the **ADD FIELD**
button in the lower right.

```{screenshot} field-types-design/computed-number-01-add-field.png
:alt: Adding a Computed Number — the NUMBERS tab in the ADD A FIELD dialog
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

```{screenshot} field-types-design/computed-number-02-configured.png
:alt: Computed Number configuration in the {{Notebook}} Editor
:align: right
:width: 100%
```

### Computed Number-Specific Settings

The Computed Number's key feature is the **Expression** editor, which
defines the calculated value. Field references are stored as braces
around the field's storage id (for example `{f_a1b2c3}`), but the
editor shows each complete reference as a **chip** with that field's
Field Heading. Hover a chip for the field's type, export title, and storage id.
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

| Setting            | What It Does                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Expression**     | The calculation: literals, operators, and field chips. The stored form uses single-brace storage ids (e.g. `{f_a1b2c3} * {f_c4d5e6}`). |
| **@**              | Type `@` in the expression to search and insert fields, parent and linked record fields, notebook metadata, functions and constants.   |
| **Choice options** | After `==` or `!=` on a choice field, type a quote to pick from that field's options.                                                  |

The expression is typed and checked when the {{notebook}} is designed —
mixing types is reported as an error in the Editor. The overall
expression must produce a **number**. The operators are:

- **Arithmetic** (`+ - * / % ^`, where `^` is exponentiation) — numbers only, with parentheses and a
  leading minus.
- **Concatenation** (`&`) — text only (useful inside conditions).
- **Comparisons** (`< > <= >=`) — two numbers or two texts, producing
  true/false; equality (`==`, `!=`) requires matching types.
- **Logic** (`&&`, `||`, `!`) — true/false values only.
- **Conditionals** — a ternary `condition ? ifTrue : ifFalse`, e.g.
  `{Depth} > 0 ? {Depth} * 12 : 0`. The condition must be true/false and
  both branches must have the same type.

Text and checkbox fields can be referenced anywhere in the expression —
only the final result must be a number. For example,
`{vegType} == 'plot' ? 3 : 5` is a valid Computed Number.

Referenced fields are normally in the same form as the Computed Number;
fields on the record's parent can also be referenced (see below). A
Computed Number can reference other Computed Number and Computed Text
fields in the same form, and the `@` popup lists them. It cannot
reference a Templated String in the same form.

### Referencing Other Computed Fields

A computed field can build on another computed field in the same form,
for example a `Volume` field of `{Area} * {Depth}` where `Area` is itself
a Computed Number. The fields are worked out in dependency order, so the
order they appear in the form does not matter. If a field the expression
depends on is blank, this field is blank too.

Computed fields cannot depend on each other in a circle. If `Area`
references `Volume` and `Volume` references `Area`, the Editor shows a
**Circular reference** error on each field, naming the chain, and those
fields stay blank for data collectors until the circle is removed.

### Referencing Parent Record Values

When the form is a child of another form (linked through a
Child-relation Related Records field), the expression can reference
fields on the record's parent by prefixing the field's reference with
`_PARENT.`, e.g. `{_PARENT.Calibration-Factor} * {Reading}`. The
`@` popup lists the available parent fields by Field Heading
under **Parent fields**.

Parent references are type checked like any other reference. They may
point at the parent's computed fields and, unlike same-form references,
at its Templated Strings. A referenced computed field gives its current
value; a referenced Templated String gives its stored value.

If a record has no parent, or its parent has been deleted, a parent
reference has no value and the result stays blank, matching the
behaviour for missing same-form values. The computed value is worked
out from the parent's current
values when the record is viewed and in CSV and spatial exports, so a
change to the parent shows without reopening the record. The value is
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
`{Wet-Mass-g} - {Core-Calibration.Cutter-Mass-g}` subtracts the linked
record's cutter mass. The `@` popup lists the available fields
under **Linked record fields**.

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
that, the stored value of the furthest record is used. A field that
references the same field on another record of the same form (for
example a running level that adds to the previous sample's level) has
no starting value, so it stays blank.

The same reference can be used in
[field and section conditions](../../authoring/conditions.md).

### Referencing Notebook Metadata Values

The expression can read a value from the {{notebook}}'s custom metadata
(the custom fields on the Info panel in the {{Notebook}} Editor) using
the `_METADATA.` prefix: `{_METADATA.Field-Name}`. The `@` popup
lists the available fields under **Notebook metadata**.

Every metadata value is text, so a metadata reference is typed as text:
it can be compared and used in conditionals (for example
`{_METADATA.units} == 'imperial' ? {Depth-in} * 25.4 : {Depth-mm}`), but
not used directly in arithmetic. If the {{notebook}} has no custom field
with that name, the editor reports an error; at run time a missing value
leaves the result blank. A custom field that an expression references
cannot be removed from the Info panel until the expression is changed.

### Using Constants

Mathematical constants can be used in the expression with the
`_CONSTANT.` prefix, e.g. `{_CONSTANT.PI} * {Radius} ^ 2`. The `@` popup
lists them under **Constants**. The available
constants mirror JavaScript's `Math` constants:

| Constant            | Value           |
| ------------------- | --------------- |
| `_CONSTANT.PI`      | π ≈ 3.14159     |
| `_CONSTANT.E`       | e ≈ 2.71828     |
| `_CONSTANT.SQRT2`   | √2 ≈ 1.41421    |
| `_CONSTANT.SQRT1_2` | 1/√2 ≈ 0.707107 |
| `_CONSTANT.LN2`     | ln 2            |
| `_CONSTANT.LN10`    | ln 10           |
| `_CONSTANT.LOG2E`   | log₂ e          |
| `_CONSTANT.LOG10E`  | log₁₀ e         |

Constants are numbers and names are case-sensitive; an unknown name is
reported as an error in the Editor.

### Handling Blank Fields

A blank field normally leaves the whole result blank. The expression can
allow for a field that may be left blank, such as an optional field or
one hidden by a condition, in three ways:

| Syntax                             | What It Does                                                          |
| ---------------------------------- | --------------------------------------------------------------------- |
| `{Depth, 0}`                       | A default: the value after the comma is used when the field is blank. |
| `isBlank({Depth})`                 | True when the field is blank.                                         |
| `avg({A}, {B}, {C})`               | The average of the fields that have a value.                          |
| `sum(...)`, `min(...)`, `max(...)` | The total, smallest or largest of the fields that have a value.       |
| `count({A}, {B}, {C})`             | How many of the fields have a value.                                  |

**Defaults.** The default must be a number, text in quotes, or
`true`/`false`, matching the field's type: `{Depth, 0}` or
`{Site-Code, 'unknown'}`. To set one in the Editor, hover the field's
chip and enter a **Value when blank**. The chip then shows the heading
and the default. Clear the value to remove the default. Parent, linked
record and metadata references take a default the same way, e.g.
`{_PARENT.Calibration-Factor, 1}`.

**Functions.** Type `@` and choose a function, then type `@` again for
each field. Searching for a word such as "average"
or "total" finds the matching function. Between the fields, the commas are
added for you. `avg`, `sum`, `min`, `max` and `count` skip blank fields,
so `avg({A}, {B}, {C}, {D})` with `B` blank is the average of the other
three. To count a blank field as zero instead, give it a default:
`avg({A, 0}, {B, 0}, {C, 0}, {D, 0})`. If every field is blank, `avg`,
`sum`, `min` and `max` are blank and `count` is 0. Only a field
reference written directly inside the function is skipped:
`avg({A} * 2, {B})` is blank when `A` is blank.

**Blank checks.** `isBlank` is used in a conditional, e.g.
`isBlank({Depth}) ? 0 : {Depth} * 12`, or to guard a comparison, e.g.
`!isBlank({Depth}) && {Depth} > 10`.

A field still needs a value wherever it is used without one of these.
In `{A} + avg({A}, {B})` the first `{A}` has no default, so the result
is blank when `A` is blank.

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
- **Use `avg` for optional measurements.** `avg({A}, {B}, {C})` averages
  only the fields that were answered, where `({A} + {B} + {C}) / 3` stays
  blank until all three are.
- **The result stays blank until all referenced fields have values.**
  This is intentional — a partially complete record shows no value rather
  than a misleading partial calculation.
- **Type mismatches are reported in the Editor** — if an expression mixes
  types (e.g. multiplying a text field), fix it before publishing.
- **Computed Numbers are read-only for data collectors.** They see the
  calculated result but cannot edit it, keeping the value consistent with
  its inputs.
