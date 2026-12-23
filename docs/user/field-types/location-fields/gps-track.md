# GPS Track

_How to add and configure a GPS Track field in the {{Notebook}} Editor._

---

## What This Field Does

A GPS Track field records the path a collector takes, as a line made of
regular GPS points. Use it for transects, survey routes, or boundaries
that are easier to walk than to draw.

Tracking carries on in the background, so collectors can fill out the rest
of the form, move to another section, or open a child record. A bar at the
top of the screen shows the track and its controls. Tap the bar to see
which form and field a track belongs to, or to go back to it.

- **Several tracks can record at once**, such as one for the whole survey
  and another for a single fence line. The bar has room for one of them, so tap
  it to see the controls for each, or to use **Stop & save all**.
- **Points are saved as the track records**, and again when it is paused or
  stopped.
- **A stopped track can be continued.** New points are added to the end of
  the same line, until it reaches its point limit.
- **Tracks have a point limit.** Collectors are warned at 90% of it, and
  recording stops and saves when the track gets there.
- **Each field holds one track.** To record a different one, collectors must
  first use **Remove Track**, which asks them to confirm and can't be undone.
- **Leaving the record** for the record list or an unrelated record asks
  whether to stay, stop and save, or keep tracking. Tracks must be saved
  before leaving the {{notebook}}.

## Adding the Field

To add this field, open the
[ADD A FIELD dialog](../shared-settings/adding-a-field.md), navigate to the
**LOCATION** tab, and click the **GPS Track** card. Then click the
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

Give the field a meaningful Field Heading. Collectors see it in the bar while
the track records, so it should tell one track from another.

### GPS Track-Specific Settings

| Setting                              | What It Does                                                                                                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Refresh Rate (seconds)**           | How often to record a point, from 1 to 3600 seconds. The default is 5.                                                                                                       |
| **Auto-Save Interval (seconds)**     | How often to save new points, from 5 to 3600 seconds. The default is 30.                                                                                                     |
| **Minimum Distance Filter (meters)** | Skips points closer than this to the previous one. The default, 0, keeps every point.                                                                                        |
| **Maximum Points**                   | Stops recording at this many points, from 10 up to the maximum your administrator allows (17,280 unless changed). The default, 5760, is 8 hours at the default Refresh Rate. |
| **Button Label Text**                | Custom text for the start button. If left empty, a default label is used.                                                                                                    |
| **Enable high-accuracy GPS**         | Asks the device for its most accurate location, which uses more battery. On by default.                                                                                      |

### Shared Field Options

Configure any of the shared field options as needed.

For settings shared across all field types — including Required,
Annotation, Uncertainty, Conditions, and Copy value to new records — see
[Field Options](../shared-settings/field-options.md).

## Exported Data

The track appears as a line in spatial exports. In CSV exports, these columns
are added after the field's own, each starting with its Export Title:

| Column ending                         | Contents                      |
| ------------------------------------- | ----------------------------- |
| `_point_count`                        | Number of points in the track |
| `_start_latitude`, `_start_longitude` | Where the track starts        |
| `_end_latitude`, `_end_longitude`     | Where the track ends          |

## Tips

- **For long tracks, record fewer points.** The whole track is saved each
  time, so a track lasting many hours uses less storage and battery with a
  longer Refresh Rate and Auto-Save Interval, or a Minimum Distance Filter.
  Turning off high-accuracy GPS also saves battery, but makes the line rougher.
- **Keep the app open and the screen on.** Phones may stop location updates
  while the app is in the background or the screen is locked, which leaves a
  gap in the track. Tracking carries on by itself when you return.
- **Works best on mobile devices** — desktop browsers provide less accurate
  location data.
