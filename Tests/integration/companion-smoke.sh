#!/bin/sh
# Run only inside a disposable browser test container, with the matching local API.
# The fixture extension has no website permissions. It only reads its own bundled page.
set -eu
fixture=$(mktemp -d)
cd "$fixture"
mkdir extension
python3 - <<'PY'
import json
from pathlib import Path
manifest = json.loads(Path('/opt/marketplace/Extension/manifest.json').read_text())
manifest['permissions'] = ['nativeMessaging']
manifest.pop('host_permissions')
manifest.pop('action')
manifest.pop('icons')
Path('extension/manifest.json').write_text(json.dumps(manifest))
PY
echo '<title>vector-synthetic-page</title>' > extension/fixture.html
cat > extension/background.js <<'JS'
chrome.runtime.onInstalled.addListener(() => {
  chrome.tabs.create({url:chrome.runtime.getURL('fixture.html')});
});
JS
cat > extension/fixture.js <<'JS'
const port = chrome.runtime.connectNative('com.vector.marketplace');
port.onMessage.addListener(m => {
  if (m.method === 'status') port.postMessage({
    id:m.id, ok:true, value:{connected:true, tabConnected:false, readiness:document.title}
  });
});
port.postMessage({event:'hello', version:chrome.runtime.getManifest().version});
JS
echo '<script src="fixture.js"></script>' >> extension/fixture.html
exec chromium --headless --no-first-run --disable-background-networking --disable-sync \
  --user-data-dir="$fixture/test-data" --load-extension="$fixture/extension" about:blank
