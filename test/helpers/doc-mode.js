// The doc page's Read / Comment / Edit switch heads the ⋯ menu (it left the
// bar, where it read as a second comment button beside Comment). The mode on
// screen is .tdoc-document-app[data-mode].
const modeSelector = (value) => `.tdoc-document-app[data-mode="${value}"]`;

async function chooseMode(page, label) {
  const value = label.toLowerCase();
  if (await page.locator(modeSelector(value)).count()) return;
  await page.locator('.tdoc-bar #tdoc-more-btn').click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  await page.locator(modeSelector(value)).waitFor();
}

// A phone views and comments only (shell/src/phone.js): its ⋯ has no Edit.
// Checks that, then picks Comment, the most a phone may do.
async function phoneHasNoEdit(page) {
  await page.locator('.tdoc-bar #tdoc-more-btn').click();
  await page.getByRole('menuitemradio', { name: 'Comment', exact: true }).waitFor();
  const edits = await page.getByRole('menuitemradio', { name: 'Edit', exact: true }).count();
  await page.keyboard.press('Escape');
  if (edits) throw new Error('Edit is offered on a phone');
  await chooseMode(page, 'Comment');
}

module.exports = { chooseMode, modeSelector, phoneHasNoEdit };
