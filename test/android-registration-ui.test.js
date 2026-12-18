const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const androidRoot = path.join(__dirname, '..', 'android', 'app', 'src', 'main');
const layout = fs.readFileSync(path.join(androidRoot, 'res', 'layout', 'activity_main.xml'), 'utf8');
const activity = fs.readFileSync(
  path.join(androidRoot, 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt'),
  'utf8'
);

test('registration status and errors are rendered inside the visible setup panel', () => {
  const setupPanel = layout.match(/<LinearLayout\s+android:id="@\+id\/setupPanel"[\s\S]*?<\/LinearLayout>/)?.[0];
  assert.ok(setupPanel, 'setup panel should exist');
  assert.match(setupPanel, /android:id="@\+id\/setupStatusText"/);
  assert.match(activity, /findViewById<TextView>\(R\.id\.setupStatusText\)\.apply \{[\s\S]*?text\s*=/);
  assert.match(activity, /findViewById<TextView>\(R\.id\.setupStatusText\)\.apply \{[\s\S]*?visibility\s*=\s*View\.VISIBLE/);
});

test('invalid URLs and registration failures update the visible setup status', () => {
  const validation = activity.match(/if \(!isHttpsUrl\(url\)\) \{([\s\S]*?)return@setOnClickListener/);
  assert.ok(validation, 'URL validation branch should exist');
  assert.match(validation[1], /R\.id\.setupStatusText/);
  const catchBlock = activity.match(/catch \(error: Exception\) \{([\s\S]*?)\n\s*}\n\s*}\n\s*}/);
  assert.ok(catchBlock, 'registration error handler should exist');
  assert.match(catchBlock[1], /R\.id\.setupStatusText/);
});
