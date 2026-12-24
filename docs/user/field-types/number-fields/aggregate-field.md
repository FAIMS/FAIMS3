# Aggregate of Related Records

_How to add and configure an Aggregate of Related Records field in the
{{Notebook}} Editor._

---

## What This Field Does

An Aggregate of Related Records field calculates one number from a number
field on the records linked through a
[Related Records](../relationship-fields/related-records.md) field on the
same form. For example, a Site form with Reading child records can show
the mean depth of its Readings, how many there are, or the latest one.

The value is read-only for data collectors. It follows the linked records:
when a linked record is added, edited or deleted, the new value shows the
next time the record is viewed, in the record list, and in CSV and
spatial exports, without the record being opened or saved again.

Child and Linked relations are both supported, whether the Related
Records field allows one link or many.

## Adding the Field

To add this field, open the
[ADD A FIELD dialog](../shared-settings/adding-a-field.md), navigate to the
**NUMBERS** tab, and click the **Aggregate of Related Records** card. Then
click the **ADD FIELD** button in the lower right.

The form needs a Related Records field before the aggregate can be
configured, so add that first.

## Configuring the Field

Click the field's **grey header bar** to expand it and see its settings.
For an overview of the settings shared by all fields — including Field Heading,
Helper Text, Export Title, and the field toolbar — see
[Field Identity](../shared-settings/field-identity.md) and
[Field Toolbar](../shared-settings/field-toolbar.md).

Give the field a meaningful Field Heading (the title collectors see), review
the auto-populated Export Title (the CSV/GIS column header), and add any
desired Helper Text.

### Aggregate-Specific Settings

| Setting                   | What It Does                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Related records field** | The Related Records field on this form whose linked records are read.                                            |
| **Field to aggregate**    | A number field on the linked form. Computed Numbers and other aggregate fields can be chosen.                    |
| **Function**              | How the values are combined. See [Functions](#functions).                                                        |
| **Order records by**      | Shown for First record, Last record and First value that settled. A number or date field on the linked form.     |
| **Tolerance field**       | Shown for First value that settled. A number field on this form holding the tolerance.                           |
| **Minimum gap**           | Shown for First value that settled. The least distance in the ordering between the two values that are compared. |

Choose the Related records field first. The Field to aggregate picker then
lists the number fields of the linked form. Changing the Related records
field clears the Field to aggregate and the ordering field, because they
belong to the linked form.

### Functions

| Function                     | Result                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------- |
| **Mean (average)**           | The average of the values.                                                    |
| **Minimum**                  | The smallest value.                                                           |
| **Maximum**                  | The largest value.                                                            |
| **Sum**                      | The total of the values.                                                      |
| **First record**             | The value from the first record.                                              |
| **Last record**              | The value from the last record.                                               |
| **Count of values**          | How many linked records have a value.                                         |
| **First value that settled** | The first value close enough to an earlier one. See [below](#settled-values). |

Blank values, values that are not numbers, and deleted records are left
out. With no values to combine, the field is blank, except Count of
values, which is 0.

### Record Order

First record and Last record depend on the order the records are read
in. Without an ordering field, that is the order the records were linked
in. With one, records are read lowest or earliest first, and a record
with no value in the ordering field is left out.

### Settled Values

First value that settled suits a measurement repeated until it stops
changing. It reads the records in order and gives the first value that
is within the tolerance of an earlier value. It needs:

- **Order records by**: the field that puts the records in sequence,
  such as a time or a reading number.
- **Tolerance field**: a number field on this form. It can be a number
  the collector enters or a Computed Number.
- **Minimum gap** (optional): how far apart in the ordering the two
  compared values must be, in the ordering field's units. When ordering
  by a date, the gap is in minutes. Each value is compared with the
  latest earlier value at least this far back.

A later value moving outside the tolerance does not change the result.
While no value has settled the field is blank. While the tolerance field
is blank, the field tells the collector which field it is waiting on.

### Using the Value Elsewhere

An aggregate is a number field, so other fields can read it:

- A [Computed Number](computed-number-field.md) or Computed Text on the
  same form can reference it in its expression.
- A Templated String on the same form can include it.
- A child record can reference its parent's aggregate with `_PARENT.`.
- It can be used in
  [field and section conditions](../../authoring/conditions.md).

A Templated String that includes an aggregate updates when the record is
next saved, because templated strings are stored on save.

### Shared Field Options

Configure any of the shared field options as needed.

For settings shared across all field types — including Annotation,
Uncertainty, Conditions, Copy value to new records, and Display in child
records — see
[Field Options](../shared-settings/field-options.md).

## Tips

- **The Editor flags broken settings.** If a chosen field is later
  deleted or moved to another form, the field shows an **Error** chip
  and a warning naming what is missing.
- **A linked record that has not synced does not change the value.**
  The field keeps its last saved value until every linked record can be
  read.
- **Large numbers of linked records take longer to list and export.**
  Each record with an aggregate reads its linked records.
- **Aggregates are read-only for data collectors.** They see the result
  but cannot edit it.
