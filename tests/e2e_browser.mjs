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

    // 3. Switch to Artworks tab -> Lightbox -> Line Drawing workspace
    console.log('3. Testing Artworks tab + Lightbox ...');
    await page.click('#tab-artworks');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    const sampleArtCount = await page.locator('#index-sample-artworks-grid .ref-card').count();
    assert.equal(sampleArtCount, 2, `Expected 2 sample artworks, got ${sampleArtCount}`);
    await checkNoHorizontalOverflow(page, 'Artworks Index 1440');

    // Open Lightbox on London · Winter Sun and verify Line Drawing shortcut button exists
    const winterCard = page.locator('#index-sample-artworks-grid .ref-card', {
      hasText: 'London · Winter Sun',
    });
    await winterCard.locator('.ref-card-thumb').click();
    await page.waitForSelector('#style-modal:not(.hidden)');
    assert.ok(
      await page.locator('#modal-line-drawing-btn:not(.hidden)').isVisible(),
      'Lightbox should offer Line Drawing button for artworks'
    );
    await page.click('#modal-close');
    await page.waitForSelector('#style-modal', { state: 'hidden' });

    // 4. Open Line Drawing workspace via card button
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

    // 7. Follow-on Paint-by-Numbers flow (clean borderless masses + hover-to-reveal + sheet mode)
    console.log('7. Testing Paint-by-Numbers follow-on workspace + hover-to-reveal ...');
    await page.click('#ld-btn-pbn');
    await page.waitForSelector('#pbn-workspace:not(.hidden)');
    await page.waitForSelector('#pbn-status.ok', { timeout: 60000 });
    const pbnStatus = (await page.textContent('#pbn-status')).trim();
    console.log(`   PBN Status: ${pbnStatus}`);
    assert.ok((await page.locator('#pbn-palette-list .pbn-swatch-row').count()) >= 6);
    const canvasBox = await page.locator('#pbn-canvas').boundingBox();
    assert.ok(canvasBox && canvasBox.width > 120 && canvasBox.height > 120);
    // Hover center of canvas -> reveals section info badge without lines cluttering default view
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);
    await page.waitForSelector('#pbn-hover-badge:not(.hidden)');
    await maybeShot(page, 'e2e_pbn_side_by_side_hover.png');

    await page.click('#pbn-view-modes .seg[data-mode="sheet"]');
    await maybeShot(page, 'e2e_pbn_sheet.png');
    await page.click('#pbn-btn-back-lines');
    await page.waitForSelector('#ld-workspace:not(.hidden)');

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

    // Return to Artworks tab and confirm badge updated
    await page.click('#ld-btn-back');
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    const winterText = await page
      .locator('#index-sample-artworks-grid .ref-card', { hasText: 'London · Winter Sun' })
      .textContent();
    assert.match(winterText, /1 line guide/i);
    assert.match(winterText, /Line Drawing \(1\)/i);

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
