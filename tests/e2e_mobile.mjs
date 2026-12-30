/**
 * Headless Chromium Mobile E2E test (iPhone 390x844 touch viewport) for Art Studio.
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
  return !(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1);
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

    console.log(`1. Opening ${BASE_URL} at 390x844 mobile viewport ...`);
    const rootRes = await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    assert.match(rootRes.headers()['cache-control'] || '', /no-cache/i, 'Root HTML must send Cache-Control: no-cache');

    // Verify cache-busted CSS and JS URLs loaded cleanly
    const assetUrls = await page.evaluate(() => ({
      css: document.querySelector('link[rel="stylesheet"]')?.getAttribute('href') || '',
      js: document.querySelector('script[type="module"]')?.getAttribute('src') || '',
    }));
    assert.match(assetUrls.css, /styles\.css\?v=[0-9a-f]+/, `Expected versioned CSS, got ${assetUrls.css}`);
    assert.match(assetUrls.js, /src\/app\.js\?v=[0-9a-f]+/, `Expected versioned JS, got ${assetUrls.js}`);

    await page.waitForSelector('#index-view:not(.hidden)');
    await assertNoOverflow(page, 'Mobile Photos 390');
    await maybeShot(page, 'mobile_photos.png');

    // 2. Switch to Artworks tab and verify non-overlapping header + both upload triggers
    console.log('2. Testing Mobile Artworks tab & Upload Artwork ...');
    await page.locator('#tab-artworks').tap();
    await page.waitForSelector('#index-artworks-pane:not(.hidden)');
    await assertNoOverflow(page, 'Mobile Artworks 390');

    const tabsBox = await page.locator('.index-nav-tabs').boundingBox();
    const addBtnBox = await page.locator('#index-add-artwork-btn').boundingBox();
    const uploadCardBox = await page.locator('#index-artworks-grid .ref-upload-card').boundingBox();

    assert.ok(tabsBox && addBtnBox && uploadCardBox, 'Expected nav tabs, + Add Artwork button, and upload card visible');
    assert.ok(!rectsOverlap(tabsBox, addBtnBox), `Header tabs and + Add Artwork overlap: ${JSON.stringify({ tabsBox, addBtnBox })}`);
    assert.ok(addBtnBox.x + addBtnBox.width <= 391, `+ Add Artwork clipped right: ${JSON.stringify(addBtnBox)}`);
    assert.ok(uploadCardBox.width >= 300, `Upload card should span full mobile width: ${uploadCardBox.width}`);

    // Upload a real artwork image via the file input wired to the mobile upload buttons
    await page.setInputFiles('#index-artwork-upload', SAMPLE_ART);
    await page.waitForFunction(
      () => document.querySelectorAll('#index-artworks-grid .ref-card').length === 1,
      { timeout: 10000 }
    );
    await assertNoOverflow(page, 'Mobile Artworks after upload');
    await maybeShot(page, 'mobile_artworks.png');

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
