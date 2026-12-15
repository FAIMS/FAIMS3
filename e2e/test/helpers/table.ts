import {$, browser} from '@wdio/globals';

const NEXT_PAGE_LABEL = 'Go to next page';
const FIND_ROW_TIMEOUT_SENTINEL = '__FIND_TABLE_ROW_TIMEOUT__';

/** An XPath string literal for `text`, whatever quotes it contains. */
function xpathLiteral(text: string): string {
  if (!text.includes("'")) {
    return `'${text}'`;
  }
  if (!text.includes('"')) {
    return `"${text}"`;
  }
  return `concat(${text
    .split("'")
    .map(part => `'${part}'`)
    .join(', "\'", ')})`;
}

/**
 * Find the first data-table row whose text contains `text`.
 *
 * Control Centre tables show one server page at a time, so the row may not
 * be on the page that loads first. While the row is not on the current page
 * this presses Next; it fails once the last page has been read (or `timeout`
 * passes) without a match.
 *
 * Some tables have a search box (`web-data-table-search`) that searches
 * names on the server shortly after typing stops. A spec may type there
 * first to shorten the walk, then call this to wait for the row; lists
 * without the box (archive, members, invites) need the walk.
 */
export async function findTableRow(
  text: string,
  options: {timeout?: number} = {}
) {
  const timeout = options.timeout ?? 20000;
  const rowSelector = `//tbody/tr[contains(., ${xpathLiteral(text)})]`;
  let pagesRead = 1;

  try {
    await browser.waitUntil(
      async () => {
        // Check rows and advance pagination atomically in one synchronous
        // browser tick so a page load completing between two WebDriver calls
        // cannot enable Next and skip past a matching row on the current page.
        const step = await browser.execute(
          (needle: string, nextLabel: string) => {
            const rows = document.querySelectorAll('tbody tr');
            for (const row of rows) {
              if ((row.textContent ?? '').includes(needle)) {
                return 'found' as const;
              }
            }
            // Next is disabled while a page is loading and on the last page, so
            // this only moves on once the current page has been read in full.
            const next = Array.from(document.querySelectorAll('button')).find(
              button =>
                Array.from(button.querySelectorAll('span')).some(
                  span => span.textContent === nextLabel
                )
            );
            if (next && !next.disabled) {
              next.click();
              return 'advanced' as const;
            }
            return 'waiting' as const;
          },
          text,
          NEXT_PAGE_LABEL
        );
        if (step === 'found') {
          return true;
        }
        if (step === 'advanced') {
          pagesRead += 1;
        }
        return false;
      },
      {
        timeout,
        interval: 100,
        timeoutMsg: FIND_ROW_TIMEOUT_SENTINEL,
      }
    );
  } catch (err) {
    if (err instanceof Error && err.message === FIND_ROW_TIMEOUT_SENTINEL) {
      throw new Error(
        `Expected a table row containing "${text}" (read ${pagesRead} page(s))`
      );
    }
    throw err;
  }
  return $(rowSelector);
}

/**
 * Find the table row matching `text` and click its first cell (the Name column)
 * to trigger the row's `onRowClick` handler. Clicking `<tr>` directly hits its
 * horizontal center, which can land inside nested link cells (e.g. Team or
 * Template) that call `e.stopPropagation()`.
 */
export async function clickTableRow(
  text: string,
  options: {timeout?: number} = {}
): Promise<void> {
  const timeout = options.timeout ?? 15000;
  const row = await findTableRow(text, {timeout});
  const firstCell = row.$('td:first-child');
  const target = (await firstCell.isExisting()) ? firstCell : row;
  await target.waitForClickable({timeout});
  await target.click();
}
