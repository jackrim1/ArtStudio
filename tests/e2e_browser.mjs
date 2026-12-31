/**
 * Headless Chromium E2E test for Art Studio (Index Page -> Photos / Art Tutor & Artworks / Line Drawing).
 *
 * Usage:
 *   NODE_PATH=/Users/j/code/fourwords/node_modules node tests/e2e_browser.mjs [--url http://localhost:8000] [--screenshots /tmp/e2e]
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  const candidates = [
    'playwright',
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter).map((d) => path.join(d, 'playwright')) : []),
    '/Users/j/code/fourwords/node_modules/playwright',
  ];
  for (const id of candidates) {
    try {
      return require(id);
    } catch {
      // try next location
    }
  }
  throw new Error('Could not resolve playwright. Set NODE_PATH or install playwright.');
}
const { chromium } = loadPlaywright();

const args = process.argv.slice(2);
function getArg(name, fallback = null) {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
}

const BASE_URL = getArg('--url', 'http://localhost:8000');
const SCREENSHOT_DIR = getArg('--screenshots', null);
const CHROME_PATH =
  process.env.CHROME_EXECUTABLE ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

if (SCREENSHOT_DIR) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function maybeShot(page, filename) {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename), fullPage: false });
}

async function checkNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth + 1,
    `[${label}] horizontal overflow: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`
  );
}

async function run() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
  });

  const consoleErrors = [];
  const pageErrors = [];
  const httpErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().includes('/api/studies')) {
        httpErrors.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on('dialog', (dialog) => dialog.accept());

    // 1. Load Index Page -> Photos tab default
    console.log(`1. Opening ${BASE_URL} ...`);
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('#index-view:not(.hidden)');
    assert.ok(await page.locator('#tab-photos.active').isVisible(), 'Photos tab should be active');
    const demoCount = await page.locator('#index-demo-photos-grid .ref-card').count();
    assert.equal(demoCount, 3, `Expected 3 demo photos, got ${demoCount}`);
    await checkNoHorizontalOverflow(page, 'Photos Index 1440');

    // 2. Click a Demo Photo -> Art Tutor opens and renders study canvas
    console.log('2. Testing Photos -> Art Tutor flow ...');
    await page.locator('#index-demo-photos-grid .ref-card .ref-card-thumb').first().click();
    await page.waitForSelector('#studio-view:not(.hidden)');
    await page.waitForFunction(() => {
      const c = document.getElementById('study-canvas');
      return c && c.width > 100 && c.height > 100;
    }, { timeout: 15000 });
    await checkNoHorizontalOverflow(page, 'Art Tutor 1440');

    // Return to Photos index
    await page.click('#btn-back-index');
    await page.waitForSelector('#index-view:not(.hidden)');

    // 3. Switch to Artworks tab -> compact cards, direct thumbnail click (no modal), direct tool icons
    console.log('3. Testing Artworks tab: compact thumbnails + direct workspace & tool links ...');
    await page.click('#tab-artworks');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    const sampleArtCount = await page.locator('#index-sample-artworks-grid .ref-card').count();
    assert.equal(sampleArtCount, 3, `Expected 3 sample artworks, got ${sampleArtCount}`);
    await checkNoHorizontalOverflow(page, 'Artworks Index 1440');
    await maybeShot(page, 'e2e_artworks_index.png');

    const winterCard = page.locator('#index-sample-artworks-grid .ref-card', {
      hasText: 'London · Winter Sun',
    });
    const cardBox = await winterCard.boundingBox();
    assert.ok(cardBox && cardBox.width <= 240, `Expected compact artwork card width <= 240px, got ${cardBox?.width}`);
    assert.ok(await winterCard.locator('.act-lines').isVisible(), 'Expected Line Drawing icon link on card');
    assert.ok(await winterCard.locator('.act-pbn').isVisible(), 'Expected Paint-by-Numbers icon link on card');
    assert.ok(await winterCard.locator('.act-layers').isVisible(), 'Expected Layer Simulator icon link on card');

    // Clicking the thumbnail opens the main artwork workspace directly (NOT a lightbox modal)
    await winterCard.locator('.ref-card-thumb').click();
    await page.waitForSelector('#line-drawing-view:not(.hidden)');
    assert.equal(
      await page.locator('#style-modal:not(.hidden)').count(),
      0,
      'Clicking artwork thumbnail must open artwork workspace, not lightbox modal'
    );
    assert.equal((await page.textContent('#ld-ref-title')).trim(), 'London · Winter Sun');

    // Return to Artworks and verify direct Layer Simulator icon link on London · Sunset Terrace
    await page.click('#ld-btn-back');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    const sunsetCard = page.locator('#index-sample-artworks-grid .ref-card', {
      hasText: 'London · Sunset Terrace',
    });
    assert.ok(
      await sunsetCard.locator('.act-layers.is-ready').isVisible(),
      'Expected ready dot on London · Sunset Terrace Layer Simulator icon'
    );
    await sunsetCard.locator('.act-layers').click();
    await page.waitForSelector('#layer-sim-workspace:not(.hidden)');
    await page.waitForFunction(
      () => document.querySelectorAll('#ls-filmstrip .ls-thumb-card').length === 5,
      { timeout: 15000 }
    );

    // Return to Artworks and verify direct Paint-by-Numbers icon link on London · Winter Sun
    await page.click('#ld-btn-back');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    await winterCard.locator('.act-pbn').click();
    await page.waitForSelector('#pbn-workspace:not(.hidden)');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#pbn-palette-list .pbn-swatch-row').length >= 6 &&
        document.getElementById('pbn-loading-scrim')?.classList.contains('hidden'),
      { timeout: 60000 }
    );

    // Return to Artworks then open Line Drawing workspace via the Line Drawing icon button
    await page.click('#ld-btn-back');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    console.log('4. Opening Line Drawing workspace for London · Winter Sun ...');
    await winterCard.locator('.btn-line-drawing').click();
    await page.waitForSelector('#line-drawing-view:not(.hidden)');
    assert.equal(
      (await page.textContent('#ld-ref-title')).trim(),
      'London · Winter Sun'
    );

    // Check view-mode buttons are NEVER clipped at 1440x900 or 1100x800
    for (const [vw, vh] of [
      [1440, 900],
      [1100, 800],
    ]) {
      await page.setViewportSize({ width: vw, height: vh });
      await checkNoHorizontalOverflow(page, `Line Drawing ${vw}x${vh}`);
      const segRects = await page.evaluate(() =>
        [...document.querySelectorAll('#ld-view-modes .seg')].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: el.textContent.trim(),
            left: r.left,
            right: r.right,
            width: r.width,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        })
      );
      assert.equal(segRects.length, 4, 'Expected 4 view mode buttons');
      for (const btn of segRects) {
        assert.ok(btn.left >= 0, `[${vw}] button "${btn.text}" clipped on left (${btn.left})`);
        assert.ok(btn.right <= vw, `[${vw}] button "${btn.text}" clipped on right (${btn.right})`);
        assert.ok(
          btn.scrollWidth <= btn.clientWidth + 2,
          `[${vw}] button "${btn.text}" text truncated (${btn.scrollWidth} > ${btn.clientWidth})`
        );
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // 5. Generate with exact user settings: Edge 95, Focus 12, "path . people . trees . windows"
    console.log('5. Generating line drawing with multi-phrase prompt ...');
    await page.fill('#ld-subject', 'path . people . trees . windows');
    await page.evaluate(() => {
      const th = document.getElementById('ld-threshold');
      th.value = '95';
      th.dispatchEvent(new Event('input', { bubbles: true }));
      const fo = document.getElementById('ld-focus');
      fo.value = '12';
      fo.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await page.textContent('#ld-threshold-val'), '95');
    assert.equal(await page.textContent('#ld-focus-val'), '12');

    await page.click('#ld-btn-generate');
    await page.waitForSelector('#ld-status.ok', { timeout: 60000 });
    const statusText = (await page.textContent('#ld-status')).trim();
    console.log(`   Status: ${statusText}`);
    assert.ok(!statusText.includes('isolated 1 subject'), `Regression: only 1 subject found (${statusText})`);
    assert.match(statusText, /matched \d+ subjects|isolated \d+ subjects/);

    // Verify result image loaded cleanly at upscaled crisp resolution
    const imgInfo = await page.evaluate(() => {
      const img = document.getElementById('ld-result-img');
      return {
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      };
    });
    assert.ok(imgInfo.complete && imgInfo.naturalWidth >= 500 && imgInfo.naturalHeight >= 700,
      `Unexpected line drawing dimensions: ${JSON.stringify(imgInfo)}`);
    await maybeShot(page, 'e2e_ld_side_by_side.png');

    // 6. Test all 4 view modes (Line Drawing, Overlay + opacity slider, Original, Side-by-Side)
    console.log('6. Checking Line Drawing, Overlay, Original, Side-by-Side modes ...');
    await page.click('#ld-view-modes .seg[data-mode="lines"]');
    assert.ok(await page.locator('#ld-ref-pane.hidden').count() === 1);
    assert.ok(await page.locator('#ld-result-pane:not(.hidden)').isVisible());

    await page.click('#ld-view-modes .seg[data-mode="overlay"]');
    assert.ok(await page.locator('#ld-view-modes .seg[data-mode="overlay"].active').count() === 1);
    assert.ok(await page.locator('#ld-view-modes .seg[data-mode="lines"].active').count() === 0);
    assert.ok(await page.locator('#ld-overlay-pane:not(.hidden)').isVisible());
    assert.ok(await page.locator('#ld-overlay-opacity-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(160);
    await maybeShot(page, 'e2e_ld_overlay.png');

    await page.click('#ld-view-modes .seg[data-mode="original"]');
    assert.ok(await page.locator('#ld-ref-pane:not(.hidden)').isVisible());
    assert.ok(await page.locator('#ld-result-pane.hidden').count() === 1);

    await page.click('#ld-view-modes .seg[data-mode="side-by-side"]');
    assert.ok(await page.locator('#ld-ref-pane:not(.hidden)').isVisible());
    assert.ok(await page.locator('#ld-result-pane:not(.hidden)').isVisible());

    // 7. Follow-on Paint-by-Numbers UX (clean borderless masses, cross-hover, isolate+step, merge/reset, modes, save)
    console.log('7. Testing Paint-by-Numbers follow-on workspace UX ...');
    await page.click('#ld-btn-pbn');
    await page.waitForSelector('#pbn-workspace:not(.hidden)');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#pbn-palette-list .pbn-swatch-row').length >= 6 &&
        document.getElementById('pbn-loading-scrim')?.classList.contains('hidden'),
      { timeout: 60000 }
    );
    const initialSwatchCount = await page.locator('#pbn-palette-list .pbn-swatch-row').count();
    console.log(`   PBN loaded: ${initialSwatchCount} colours (${(await page.textContent('#pbn-summary-line')).trim()})`);

    // Check PBN view-mode buttons are unclipped at 1440x900 and 1100x800
    for (const [vw, vh] of [
      [1440, 900],
      [1100, 800],
    ]) {
      await page.setViewportSize({ width: vw, height: vh });
      await checkNoHorizontalOverflow(page, `PBN ${vw}x${vh}`);
      const pbnSegs = await page.evaluate(() =>
        [...document.querySelectorAll('#pbn-view-modes .seg')].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: el.textContent.trim(),
            left: r.left,
            right: r.right,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        })
      );
      assert.equal(pbnSegs.length, 4, 'Expected 4 PBN view mode buttons');
      for (const btn of pbnSegs) {
        assert.ok(btn.left >= 0, `[PBN ${vw}] button "${btn.text}" clipped left`);
        assert.ok(btn.right <= vw, `[PBN ${vw}] button "${btn.text}" clipped right`);
        assert.ok(
          btn.scrollWidth <= btn.clientWidth + 2,
          `[PBN ${vw}] button "${btn.text}" truncated (${btn.scrollWidth} > ${btn.clientWidth})`
        );
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    const canvasBox = await page.locator('#pbn-canvas').boundingBox();
    const refBox = await page.locator('#pbn-ref-img').boundingBox();
    assert.ok(canvasBox && canvasBox.width > 120 && canvasBox.height > 120);
    assert.ok(refBox && Math.abs(canvasBox.height - refBox.height) < 6,
      `Side-by-side heights should match closely: ref=${refBox?.height}, canvas=${canvasBox.height}`);

    // Hover Colour Masses canvas -> reveals outline + # pill + bottom inspector bar
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.52, canvasBox.y + canvasBox.height * 0.48);
    await page.waitForSelector('#pbn-inspector-active:not(.hidden)');
    const inspText = (await page.textContent('#pbn-inspector-active')).trim();
    assert.match(inspText, /#\d+.*Val\s+\d+\.\d+\/9/s, `Unexpected inspector text: ${inspText}`);
    await maybeShot(page, 'e2e_pbn_hover.png');

    // Cross-hover on Original Artwork image -> also drives inspector & outline
    await page.mouse.move(refBox.x + refBox.width * 0.3, refBox.y + refBox.height * 0.25);
    await page.waitForSelector('#pbn-inspector-active:not(.hidden)');
    const crossInspText = (await page.textContent('#pbn-inspector-active')).trim();
    assert.match(crossInspText, /#\d+.*Val\s+\d+\.\d+\/9/s);

    // Move mouse away, then click swatch #1 -> isolates + shows stepper -> step next -> Esc clears
    await page.mouse.move(10, 10);
    await page.locator('#pbn-palette-list .pbn-swatch-row .pbn-swatch-main').first().click();
    await page.waitForSelector('#pbn-stepper:not(.hidden)');
    assert.equal((await page.textContent('#pbn-step-text')).trim(), `#1 of ${initialSwatchCount}`);
    await page.click('#pbn-step-next');
    assert.equal((await page.textContent('#pbn-step-text')).trim(), `#2 of ${initialSwatchCount}`);
    await maybeShot(page, 'e2e_pbn_isolated.png');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#pbn-stepper', { state: 'hidden' });

    // Instant client-side Merge two swatches + Reset
    await page.click('#pbn-btn-merge');
    await page.waitForSelector('#pbn-merge-banner:not(.hidden)');
    await page.locator('#pbn-palette-list .pbn-swatch-row .pbn-swatch-main').nth(0).click();
    await page.locator('#pbn-palette-list .pbn-swatch-row .pbn-swatch-main').nth(1).click();
    assert.equal(
      await page.locator('#pbn-palette-list .pbn-swatch-row').count(),
      initialSwatchCount - 1,
      'Merging two swatches should reduce palette count by 1'
    );
    await page.waitForSelector('#pbn-btn-reset-merges:not(.hidden)');
    await page.click('#pbn-btn-reset-merges');
    assert.equal(
      await page.locator('#pbn-palette-list .pbn-swatch-row').count(),
      initialSwatchCount,
      'Reset should restore original palette count'
    );

    // Overlay mode (with Blend slider) & Print Sheet mode (with Ink darkness slider)
    await page.click('#pbn-view-modes .seg[data-mode="overlay"]');
    assert.equal(await page.locator('#pbn-view-modes .seg[data-mode="overlay"].active').count(), 1);
    assert.ok(await page.locator('#pbn-overlay-opacity-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(160);
    await maybeShot(page, 'e2e_pbn_overlay.png');

    await page.click('#pbn-view-modes .seg[data-mode="sheet"]');
    assert.equal(await page.locator('#pbn-view-modes .seg[data-mode="sheet"].active').count(), 1);
    assert.ok(await page.locator('#pbn-ink-opacity-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(160);
    await maybeShot(page, 'e2e_pbn_sheet.png');

    // Save Print Sheet to artwork -> verify saved card with PBN badge in Lines view -> clean up
    await page.click('#pbn-btn-save');
    await page.waitForSelector('#pbn-status.ok', { timeout: 15000 });
    assert.match((await page.textContent('#pbn-status')).trim(), /Saved print sheet/i);
    await page.click('#pbn-btn-back-lines');
    await page.waitForSelector('#ld-workspace:not(.hidden)');
    await page.waitForSelector('#ld-saved-list .ld-saved-card');
    assert.match((await page.textContent('#ld-saved-list .ld-saved-card')).trim(), /PBN/i);
    // Clean up saved PBN card so Step 8 tests a fresh saved line drawing count
    await page.locator('#ld-saved-list .ld-saved-card .act-del').first().click();
    await page.waitForFunction(
      () => document.querySelectorAll('#ld-saved-list .ld-saved-card').length === 0
    );

    // 8. Test localized multi-phrase prompt ("people . windows") -> isolated subjects
    console.log('8. Testing localized multi-phrase prompt ("people . windows") ...');
    await page.fill('#ld-subject', 'people . windows');
    await page.click('#ld-btn-generate');
    await page.waitForFunction(
      () => {
        const s = document.getElementById('ld-status');
        return s && s.classList.contains('ok') && s.textContent.includes('isolated');
      },
      { timeout: 60000 }
    );
    console.log(`   Status: ${(await page.textContent('#ld-status')).trim()}`);
    await maybeShot(page, 'e2e_ld_people_windows.png');

    // 8. Save to artwork -> Saved strip -> Artworks tab count -> Delete saved drawing
    console.log('8. Testing Save to artwork, badge count, and Delete ...');
    await page.click('#ld-btn-save');
    await page.waitForSelector('#ld-saved-list .ld-saved-card');
    assert.equal(await page.locator('#ld-saved-list .ld-saved-card').count(), 1);
    assert.equal((await page.textContent('#ld-saved-count')).trim(), '(1)');

    // Return to Artworks tab and confirm icon count badge updated to 1
    await page.click('#ld-btn-back');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    const winterLinesBtn = page
      .locator('#index-sample-artworks-grid .ref-card', { hasText: 'London · Winter Sun' })
      .locator('.btn-line-drawing');
    assert.equal(
      (await winterLinesBtn.locator('.ref-tool-badge').textContent()).trim(),
      '1',
      'Expected line drawing badge count "1" on artwork card'
    );
    assert.ok(
      await winterLinesBtn.evaluate((el) => el.classList.contains('has-artifact')),
      'Expected .has-artifact highlight on line drawing icon button'
    );

    // Re-open and delete the saved drawing
    await page
      .locator('#index-sample-artworks-grid .ref-card', { hasText: 'London · Winter Sun' })
      .locator('.btn-line-drawing')
      .click();
    await page.waitForSelector('#ld-saved-list .ld-saved-card');
    await page.locator('#ld-saved-list .ld-saved-card .act-del').first().click();
    await page.waitForFunction(
      () => document.querySelectorAll('#ld-saved-list .ld-saved-card').length === 0
    );

    // 9. Test Step 3 Layered Painting Simulator ($0 Pre-Rendered London Sunset Terrace Demo)
    console.log('9. Testing Step 3 Layer Simulator demo progression & view modes ...');
    await page.click('#ld-btn-back');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    await page
      .locator('#index-sample-artworks-grid .ref-card', { hasText: 'London · Sunset Terrace' })
      .locator('.btn-line-drawing')
      .click();
    await page.waitForSelector('#line-drawing-view:not(.hidden)');
    await page.click('#ld-step-layers');
    await page.waitForSelector('#layer-sim-workspace:not(.hidden)');
    await page.waitForFunction(
      () => document.querySelectorAll('#ls-filmstrip .ls-thumb-card').length === 5,
      { timeout: 15000 }
    );
    await checkNoHorizontalOverflow(page, 'Layer Simulator 1440');

    // Verify Split Wipe, New Paint OKLab diff, Line Overlay + opacity slider
    await page.locator('#ls-filmstrip .ls-thumb-card').nth(4).click();
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 4 / 4');
    await page.click('#ls-view-modes .seg[data-mode="wipe"]');
    assert.ok(await page.locator('#ls-wipe-handle:not(.hidden)').isVisible());
    await page.waitForTimeout(150);
    await maybeShot(page, 'e2e_ls_wipe.png');

    await page.click('#ls-view-modes .seg[data-mode="diff"]');
    assert.ok(await page.locator('#ls-diff-thresh-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(200);
    await maybeShot(page, 'e2e_ls_diff.png');

    await page.click('#ls-view-modes .seg[data-mode="lines"]');
    assert.ok(await page.locator('#ls-line-opacity-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(150);
    await maybeShot(page, 'e2e_ls_lines.png');

    // Turn Stage 4 directly into a Line Drawing defaulting to Edge 99 & Focus 1
    assert.ok(await page.locator('#ls-btn-stage-lines:not(.hidden)').isVisible());
    await page.click('#ls-btn-stage-lines');
    await page.waitForSelector('#ld-workspace:not(.hidden)');
    assert.ok(await page.locator('#ld-stage-source-banner:not(.hidden)').isVisible());
    assert.equal(await page.inputValue('#ld-threshold'), '99');
    assert.equal(await page.inputValue('#ld-focus'), '1');
    await page.waitForSelector('#ld-status.ok', { timeout: 20000 });
    await page.click('#ld-btn-back-to-stage');
    await page.waitForSelector('#layer-sim-workspace:not(.hidden)');
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 4 / 4');

    // Click "Mix in Shed →" -> routes into Paint Mixer tab
    await page.locator('#ls-mixes-list .ls-mix-btn').first().click();
    await page.waitForSelector('#index-mixer-pane:not(.hidden)', { timeout: 10000 });

    // Open v1 Linear Bench (3D) & verify high-def macro CAD inspector controls
    await page.click('[data-mx-subtab="simulator"]');
    await page.waitForSelector('#mx-iso-host canvas.mx-iso-webgl', { timeout: 10000 });
    await page.click('[data-iso-cam="plunger"]');
    await page.waitForSelector('#mx-iso-ch-select', { timeout: 5000 });
    await page.click('[data-iso-cam="thrust"]');
    await page.click('[data-iso-cam="nozzle"]');
    await page.click('[data-iso-mode="design"]');
    await page.waitForSelector('#mx-iso-tel-stroke', { timeout: 5000 });
    await page.click('#mx-iso-toggle-cutaway');
    await page.click('#mx-iso-toggle-latches');
    await page.click('#mx-iso-toggle-slop');
    await page.locator('#mx-iso-stroke-slider').fill('42');
    await page.locator('#mx-iso-stroke-slider').dispatchEvent('input');
    assert.ok((await page.textContent('#mx-iso-stroke-val')).includes('42.0'));

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(httpErrors, [], `HTTP >=400 errors: ${httpErrors.join('; ')}`);

    console.log('ALL E2E BROWSER CHECKS PASSED!');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
