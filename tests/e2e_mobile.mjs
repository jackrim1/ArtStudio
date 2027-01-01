/**
 * Headless Chromium Mobile E2E test (iPhone 390x844 touch viewport) for Art Studio:
 *   1. Cache-busting headers & versioned assets
 *   2. Mobile Index header, Artworks tab, and Artwork Upload
 *   3. Mobile Line Drawing workspace (full-width views, swipe compare, collapsible controls, CTA)
 *   4. Mobile Paint-by-Numbers workspace (tap-to-inspect, inline Isolate, stepper, horizontal palette rail, Original toggle, Print Sheet, Save)
 *
 * Usage:
 *   node tests/e2e_mobile.mjs [--url http://localhost:8000] [--screenshots /tmp/e2e_mobile]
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
      // try next
    }
  }
  throw new Error('Could not resolve playwright.');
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
const SAMPLE_ART = '/Users/j/code/colour-eye/assets/styles/london-winter-sun.jpg';

if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function maybeShot(page, name) {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, name), fullPage: false });
}

async function assertNoOverflow(page, label) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    scrollWidth <= innerWidth + 1,
    `[${label}] horizontal overflow: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`
  );
}

function rectsOverlap(a, b) {
  return !(
    a.x + a.width <= b.x + 1 ||
    b.x + b.width <= a.x + 1 ||
    a.y + a.height <= b.y + 1 ||
    b.y + b.height <= a.y + 1
  );
}

async function dispatchHorizontalSwipe(page, selector, dx) {
  await page.evaluate(
    ({ sel, deltaX }) => {
      const el = document.querySelector(sel);
      const r = el.getBoundingClientRect();
      const x1 = r.left + r.width * 0.5;
      const y1 = r.top + r.height * 0.5;
      const x2 = x1 + deltaX;
      const tStart = new Touch({ identifier: 1, target: el, clientX: x1, clientY: y1 });
      const tEnd = new Touch({ identifier: 1, target: el, clientX: x2, clientY: y1 });
      el.dispatchEvent(new TouchEvent('touchstart', { touches: [tStart], changedTouches: [tStart], bubbles: true }));
      el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [tEnd], bubbles: true }));
    },
    { sel: selector, deltaX: dx }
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
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().includes('/api/studies')) {
        httpErrors.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on('dialog', (dialog) => dialog.accept());

    // 1. Mobile Index + Cache-busting
    console.log(`1. Opening ${BASE_URL} at 390x844 mobile viewport ...`);
    const rootRes = await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    assert.match(rootRes.headers()['cache-control'] || '', /no-cache/i, 'Root HTML must send Cache-Control: no-cache');

    const assetUrls = await page.evaluate(() => ({
      css: document.querySelector('link[rel="stylesheet"]')?.getAttribute('href') || '',
      js: document.querySelector('script[type="module"]')?.getAttribute('src') || '',
    }));
    assert.match(assetUrls.css, /styles\.css\?v=[0-9a-f]+/, `Expected versioned CSS, got ${assetUrls.css}`);
    assert.match(assetUrls.js, /src\/app\.js\?v=[0-9a-f]+/, `Expected versioned JS, got ${assetUrls.js}`);

    // Verify nested ES module imports (like ./api.js) are also cache-busted
    const ldSrc = await page.evaluate(async () => (await fetch('/src/lineDrawing.js')).text());
    assert.match(ldSrc, /from '\.\/api\.js\?v=[0-9a-f]+'/, 'Nested ./api.js import must be versioned');

    await page.waitForSelector('#index-view:not(.hidden)');
    await assertNoOverflow(page, 'Mobile Photos 390');
    await maybeShot(page, 'mobile_photos.png');

    // 2. Artworks tab + Artwork upload
    console.log('2. Testing Mobile Artworks tab & Upload Artwork ...');
    await page.locator('#tab-artworks').tap();
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    await assertNoOverflow(page, 'Mobile Artworks 390');

    const tabsBox = await page.locator('.index-nav-tabs').boundingBox();
    const addBtnBox = await page.locator('#index-add-artwork-btn').boundingBox();
    const uploadCardBox = await page.locator('#index-artworks-grid .ref-upload-card').boundingBox();

    assert.ok(tabsBox && addBtnBox && uploadCardBox, 'Expected nav tabs, + Add Artwork button, and upload card visible');
    assert.ok(!rectsOverlap(tabsBox, addBtnBox), 'Header tabs and + Add Artwork must not overlap');
    assert.ok(addBtnBox.x + addBtnBox.width <= 391, '+ Add Artwork clipped right');
    assert.ok(uploadCardBox.width >= 300, 'Upload card should span full mobile width');

    // Open & close Send to Art Studio Share Sheet setup modal on mobile (zero overflow)
    await page.locator('#btn-open-shortcut-modal').tap();
    await page.waitForSelector('#shortcut-modal:not(.hidden)');
    await assertNoOverflow(page, 'Mobile Shortcut Modal 390');
    await page.locator('#shortcut-modal-close').tap();
    await page.waitForSelector('#shortcut-modal', { state: 'hidden' });

    await page.setInputFiles('#index-artwork-upload', SAMPLE_ART);
    await page.waitForFunction(
      () => document.querySelectorAll('#index-artworks-grid .ref-card').length === 1,
      { timeout: 10000 }
    );
    await assertNoOverflow(page, 'Mobile Artworks after upload');
    const uploadedCard = page.locator('#index-artworks-grid .ref-card').first();
    assert.ok(await uploadedCard.locator('.act-lines').isVisible(), 'Expected Line Drawing icon on mobile card');
    assert.ok(await uploadedCard.locator('.act-pbn').isVisible(), 'Expected PBN icon on mobile card');
    assert.ok(await uploadedCard.locator('.act-layers').isVisible(), 'Expected Layer Simulator icon on mobile card');
    await maybeShot(page, 'mobile_artworks.png');

    // 3. Mobile Line Drawing workspace — tapping thumbnail opens artwork workspace directly (no modal)
    console.log('3. Testing Mobile Line Drawing workspace & swipe compare ...');
    await uploadedCard.locator('.ref-card-thumb').tap();
    await page.waitForSelector('#line-drawing-view:not(.hidden)');
    assert.equal(await page.locator('#style-modal:not(.hidden)').count(), 0, 'Mobile thumbnail tap should not open modal');
    await assertNoOverflow(page, 'Mobile Line Drawing initial');

    // Desktop Side-by-Side button should be hidden on mobile
    assert.equal(await page.locator('#ld-view-modes .seg[data-mode="side-by-side"]').isVisible(), false);

    // Pick Whole image preset & generate
    await page.locator('#ld-prompt-presets .pill[data-prompt=""]').tap();
    await page.locator('#ld-btn-generate').tap();
    await page.waitForSelector('#ld-status.ok', { timeout: 60000 });
    await assertNoOverflow(page, 'Mobile Line Drawing generated');

    // Controls fold should auto-collapse so Turn into Paint-by-Numbers CTA is immediately visible
    const ldFoldOpen = await page.evaluate(() => document.getElementById('ld-controls-fold')?.open);
    assert.equal(ldFoldOpen, false, 'Line Drawing settings fold should auto-collapse after generation on mobile');
    await page.waitForTimeout(350);
    const pbnBtnBox = await page.locator('#ld-btn-pbn').boundingBox();
    assert.ok(pbnBtnBox && pbnBtnBox.y + pbnBtnBox.height < 844, `Turn into PBN CTA should be visible above fold (y=${pbnBtnBox?.y})`);
    await maybeShot(page, 'mobile_ld_result.png');

    // Swipe left on stage -> switches Lines -> Overlay
    await dispatchHorizontalSwipe(page, '#ld-stage-well', -120);
    assert.equal(await page.locator('#ld-view-modes .seg[data-mode="overlay"].active').count(), 1);
    assert.ok(await page.locator('#ld-overlay-opacity-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(160);
    await maybeShot(page, 'mobile_ld_overlay.png');

    // 4. Mobile Paint-by-Numbers workspace
    console.log('4. Testing Mobile Paint-by-Numbers tap-to-inspect, horizontal palette & swipe ...');
    await page.locator('#ld-btn-pbn').tap();
    await page.waitForSelector('#pbn-workspace:not(.hidden)');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#pbn-palette-list .pbn-swatch-row').length >= 6 &&
        document.getElementById('pbn-loading-scrim')?.classList.contains('hidden'),
      { timeout: 60000 }
    );
    await assertNoOverflow(page, 'Mobile PBN loaded');

    // Verify full-width Colour Masses (not Side-by-Side), collapsed tuning fold, and horizontal scrollable palette rail right below canvas
    assert.equal(await page.locator('#pbn-view-modes .seg[data-mode="side-by-side"]').isVisible(), false);
    assert.equal(await page.locator('#pbn-ref-pane').isVisible(), false, 'Original pane hidden in mobile Masses default');
    const pbnFoldOpen = await page.evaluate(() => document.getElementById('pbn-tune-fold')?.open);
    assert.equal(pbnFoldOpen, false, 'PBN fine-tuning fold should start collapsed on mobile');

    const railMetrics = await page.evaluate(() => {
      const list = document.getElementById('pbn-palette-list');
      const r = list.getBoundingClientRect();
      return { scrollWidth: list.scrollWidth, clientWidth: list.clientWidth, top: r.top, bottom: r.bottom };
    });
    assert.ok(
      railMetrics.scrollWidth > railMetrics.clientWidth + 40,
      `Expected horizontal scrollable palette rail, got ${JSON.stringify(railMetrics)}`
    );
    assert.ok(
      railMetrics.bottom <= 844,
      `Horizontal palette rail should fit inside initial iPhone viewport (bottom=${railMetrics.bottom})`
    );

    // Tap right on the Colour Masses canvas -> reveals outline + # pill + inspector bar with Isolate button
    const canvasBox = await page.locator('#pbn-canvas').boundingBox();
    assert.ok(canvasBox && canvasBox.width >= 240, `Expected full-width mobile canvas, got ${canvasBox?.width}`);
    await page.touchscreen.tap(canvasBox.x + canvasBox.width * 0.52, canvasBox.y + canvasBox.height * 0.48);
    await page.waitForSelector('#pbn-inspector-active:not(.hidden)');
    assert.ok(await page.locator('#pbn-insp-isolate').isVisible(), 'Inline Isolate button should appear on mobile tap');
    await maybeShot(page, 'mobile_pbn_tap.png');

    // Tap inline Isolate button -> opens stepper -> step next
    await page.locator('#pbn-insp-isolate').tap();
    await page.waitForSelector('#pbn-stepper:not(.hidden)');
    const beforeStep = (await page.textContent('#pbn-step-text')).trim();
    await page.locator('#pbn-step-next').tap();
    const afterStep = (await page.textContent('#pbn-step-text')).trim();
    assert.notEqual(afterStep, beforeStep, 'Stepper should advance to next colour');
    const expectedNum = afterStep.split(' ')[0];
    assert.equal((await page.textContent('#pbn-insp-num')).trim(), expectedNum, 'Inspector bar should match stepped colour');
    await maybeShot(page, 'mobile_pbn_isolated.png');
    await page.locator('#pbn-step-clear').tap();
    await page.waitForSelector('#pbn-stepper', { state: 'hidden' });

    // Tap Original peek button -> shows Original full-width; tap again -> returns to Masses
    await page.locator('#pbn-btn-peek-orig').tap();
    assert.ok(await page.locator('#pbn-ref-pane').isVisible(), 'Tapping Original should display original painting');
    assert.equal(await page.locator('#pbn-canvas-pane').isVisible(), false);
    await page.locator('#pbn-btn-peek-orig').tap();
    assert.ok(await page.locator('#pbn-canvas-pane').isVisible(), 'Tapping Original again should return to Masses');

    // Switch to Print Sheet mode & verify ink darkness slider
    await page.locator('#pbn-view-modes .seg[data-mode="sheet"]').tap();
    assert.ok(await page.locator('#pbn-ink-opacity-wrap:not(.hidden)').isVisible());
    await page.waitForTimeout(160);
    await maybeShot(page, 'mobile_pbn_sheet.png');

    // Save Print Sheet to artwork on mobile
    await page.locator('#pbn-btn-save').scrollIntoViewIfNeeded();
    await page.locator('#pbn-btn-save').tap();
    await page.waitForSelector('#pbn-status.ok', { timeout: 15000 });

    // 5. Mobile Step 3 Layer Simulator (3 step pills fit cleanly, $0 London Demo, view modes)
    console.log('5. Testing Mobile Step 3 Layer Simulator ...');
    await page.locator('#ld-step-layers').tap();
    await page.waitForSelector('#layer-sim-workspace:not(.hidden)');
    await assertNoOverflow(page, 'Mobile Layer Simulator empty 390');
    await page.locator('#ls-btn-load-demo').tap();
    await page.waitForFunction(
      () => document.querySelectorAll('#ls-filmstrip .ls-thumb-card').length === 5,
      { timeout: 15000 }
    );
    await assertNoOverflow(page, 'Mobile Layer Simulator demo 390');
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 1 / 4');
    assert.ok(await page.locator('#ls-swipe-hint').isVisible(), 'Mobile swipe hint should be visible');
    assert.equal((await page.textContent('#ls-swipe-hint')).trim(), 'Swipe painting to step');

    // Swipe left advances stage & syncs active filmstrip thumbnail
    await dispatchHorizontalSwipe(page, '#ls-stage-well', -120);
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 2 / 4');
    assert.equal(
      await page.locator('#ls-filmstrip .ls-thumb-card.active').getAttribute('data-idx'),
      '2'
    );

    // Clamps cleanly at the final stage (no wraparound to Stage 0)
    await dispatchHorizontalSwipe(page, '#ls-stage-well', -120);
    await dispatchHorizontalSwipe(page, '#ls-stage-well', -120);
    await dispatchHorizontalSwipe(page, '#ls-stage-well', -120);
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 4 / 4');

    // Swipe right steps back
    await dispatchHorizontalSwipe(page, '#ls-stage-well', 120);
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 3 / 4');

    // Split Wipe mode keeps curtain drag isolated from stage swipe
    await page.locator('#ls-view-modes .seg[data-mode="wipe"]').tap();
    assert.ok(await page.locator('#ls-wipe-handle:not(.hidden)').isVisible());
    assert.equal((await page.textContent('#ls-swipe-hint')).trim(), 'Drag painting to wipe');
    await dispatchHorizontalSwipe(page, '#ls-stage-well', -120);
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 3 / 4');

    // New Paint mode allows horizontal stage swiping again
    await page.locator('#ls-view-modes .seg[data-mode="diff"]').tap();
    assert.ok(await page.locator('#ls-diff-thresh-wrap:not(.hidden)').isVisible());
    await dispatchHorizontalSwipe(page, '#ls-stage-well', 120);
    assert.equal((await page.textContent('#ls-stage-indicator')).trim(), 'Stage 2 / 4');
    await maybeShot(page, 'mobile_ls_demo.png');

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(httpErrors, [], `HTTP >=400 errors: ${httpErrors.join('; ')}`);
    console.log('ALL MOBILE E2E CHECKS PASSED!');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('MOBILE E2E FAILED:', err);
  process.exit(1);
});
