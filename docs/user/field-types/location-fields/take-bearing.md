# Take bearing

_How to add and configure a Take bearing field in the {{Notebook}} Editor._

---

## What This Field Does

A Take bearing field captures a compass bearing in degrees (`0–360°`) using the
device's hardware compass, with an automatic fallback to manual entry when no
compass sensor is available. Use it for recording structural orientations,
transect directions, sightlines, or photographic azimuths.

Captured values are stored as structured JSON containing the rounded numeric
bearing (`value`), the capture method (`source`: `device-compass` or `manual`),
and the north reference (`type`: `true`, `magnetic`, or `unknown`). In
conditions, computed expressions, and templates, the field automatically
resolves to its numeric bearing value.

> **Important:** iOS and Android devices measure bearings from different norths.
> If your team uses both, see
> [True North and Magnetic North](#true-north-and-magnetic-north) before
> comparing bearings.

## Adding the Field

To add this field, open the
[ADD A FIELD dialog](../shared-settings/adding-a-field.md), navigate to the
**LOCATION** tab, and click the **Take bearing** card. Then click the
**ADD FIELD** button in the lower right.

> **Note:** The LOCATION tab may not be visible in the tab bar
> initially — click the **›** arrow button on the right side of the tab
> bar to scroll until it appears.

## Configuring the Field

Click the field's **grey header bar** to expand it and see its settings.
For an overview of the settings shared by all fields — including Field Heading,
Helper Text, Export Title, and the field toolbar — see
[Field Identity](../shared-settings/field-identity.md) and
[Field Toolbar](../shared-settings/field-toolbar.md).

Give the field a meaningful Field Heading (the title collectors see), review
the auto-populated Export Title (the CSV column header prefix), and add any
desired Helper Text.

### Take Bearing-Specific Settings

| Setting                        | What It Does                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **Precision (decimal places)** | Number of decimal places (`0`–`3`) stored and displayed for captured bearings. Defaults to `0` (whole degrees). |
| **Button Label Text**          | Custom text for the capture button. Defaults to **Take bearing** if left empty.                                 |
| **Allow manual override**      | When enabled (default), collectors on devices with a hardware compass can still switch to manual entry.         |

### Shared Field Options

Configure any of the shared field options as needed.

For settings shared across all field types — including Required,
Annotation, Uncertainty, Conditions, and Copy value to new records — see
[Field Options](../shared-settings/field-options.md).

## True North and Magnetic North

The north a bearing is measured from depends on how it was captured. The field
stores the bearing as measured and does not convert it:

| How the bearing was captured | North reference | Stored `type` |
| ---------------------------- | --------------- | ------------- |
| iOS app, device compass      | True north      | `true`        |
| Android app, device compass  | Magnetic north  | `magnetic`    |
| Web browser, device compass  | Magnetic north  | `magnetic`    |
| Manual entry, on any device  | Not recorded    | `unknown`     |

The difference between true and magnetic north is called magnetic declination.
It varies by location and changes slowly over time, and in some places it is
more than 10°. An iPhone and an Android phone pointed in the same direction can
therefore record different bearings.

### Comparing Bearings Across Devices

If you need to compare bearings, add a [Take point](take-gps-point.md) field to
the same form and ask collectors to capture it where they take the bearing. You
can then convert the magnetic bearings to true north after export:

1. Use the point's latitude and longitude, and the date of capture, to look up
   the declination in a geomagnetic model such as the World Magnetic Model.
2. Add the declination to each `magnetic` bearing, counting east as positive and
   west as negative: `true bearing = magnetic bearing + declination`.
3. If the result is below `0°` or is `360°` or more, add or subtract `360°`.

For example, a magnetic bearing of `90°` where the declination is `12°` east is
a true bearing of `102°`.

Bearings with the type `true` need no conversion. Bearings with the type
`unknown` cannot be converted reliably unless you know which north the collector
used, so consider asking for this in the field's Helper Text or in a separate
field.

> **Note:** Conditions, computed expressions, and templates use the stored number
> without checking its north reference, so they can also mix true and magnetic
> bearings.

## Collecting Data & Exporting

- **Live compass capture** — On devices with a hardware compass, tapping the
  capture button opens a live compass dial with a real-time degree and cardinal
  direction readout, labelled **True North** or **Magnetic North**. Tapping
  **Confirm** locks the rounded bearing into the field.
- **Manual fallback and override** — On devices without a hardware compass, the
  field automatically switches to a validated `0–360°` manual input. It also
  does so when compass access is denied or no compass signal arrives, and
  collectors can then tap **Use device compass** to try again. When **Allow manual override** is enabled,
  collectors can also choose **Enter manually** during live capture.
- **Clearing** — Tapping **Clear**, on a captured bearing or during manual
  entry, removes any bearing and returns the field to its capture button.
- **CSV export columns** — Each Take bearing field exports three columns based
  on its Export Title (`<ExportTitle>`):
  - `<ExportTitle>` — raw JSON object (`{value, source, type}`). This is the
    only column that includes the north reference (`type`).
  - `<ExportTitle>_value` — numeric bearing in degrees
  - `<ExportTitle>_source` — capture source (`device-compass` or `manual`)
