const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
const layout = fs.readFileSync(path.join(root, 'layout', 'activity_main.xml'), 'utf8');
const dimens = fs.readFileSync(path.join(root, 'values', 'dimens.xml'), 'utf8');

test('the terminal does not pin the NFC area to a fixed height', () => {
  // A fixed NFC height plus the action rows overflowed a 1080x2340 phone.
  const zoneStart = layout.indexOf('bg_nfc_zone');
  const openingTag = layout.slice(layout.lastIndexOf('<LinearLayout', zoneStart), layout.indexOf('>', zoneStart) + 1);
  assert.match(openingTag, /android:layout_height="0dp"/);
  assert.match(openingTag, /android:layout_weight="1"/);
  assert.doesNotMatch(openingTag, /android:layout_height="@dimen\/wwp_nfc_height"/);
});

test('the clock is sized to fit the narrowest supported phone width', () => {
  const match = dimens.match(/<dimen name="wwp_clock_text_size">(\d+)sp<\/dimen>/);
  assert.ok(match, 'clock dimension must exist');
  // Measured in the browser: "88:88:88" in monospace is ~4.8x the sp value in px,
  // so 54sp (260px at 1080px width) overflowed a 360dp phone.
  assert.ok(Number(match[1]) <= 46, `clock text size ${match[1]}sp is too wide for small phones`);
});
