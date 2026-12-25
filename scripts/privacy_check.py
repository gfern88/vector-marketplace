"""Reject accidental private artifacts before publishing source or CI artifacts.

This supplements human review. It does not prove the absence of all secrets.
"""
from pathlib import Path
import hashlib
import re
import sys

root = Path(__file__).resolve().parents[1]
skip = {'.git', 'node_modules', 'build'}
rules = {
    'personal home path': re.compile(r'/' + r'Users/[^/\s]+/'),
    'real Marketplace identifier': re.compile(r'facebook\.com/(?:messages/t|marketplace/item)/\d{7,}'),
    'private key': re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
    'GitHub token': re.compile(r'gh[pousr]_[A-Za-z0-9]{30,}'),
    'provider secret': re.compile(r'sk-' + r'(?:proj-|ant-)?[A-Za-z0-9_-]{32,}'),
    'AWS access key': re.compile(r'AKIA[A-Z0-9]{16}'),
    'known private pickup address': re.compile(r'145\s+Mutual\s+Street', re.IGNORECASE),
}
failures = []
checked = 0
for path in root.rglob('*'):
    relative = path.relative_to(root)
    if not path.is_file() or any(part in skip for part in relative.parts):
        continue
    if path.suffix in {'.sqlite', '.db', '.log', '.pem', '.key', '.p12', '.pfx'} or path.name.startswith('.env'):
        failures.append((str(relative), 'private artifact type'))
    # Reviewed Latin variable font from @fontsource-variable/inter 5.3.2.
    # A replacement binary must be reviewed again.
    if relative.as_posix() == 'Web/platform/inter.woff2' and hashlib.sha256(path.read_bytes()).hexdigest() == (
        '7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90'
    ):
        continue
    # Familjen Grotesk Latin variable, @fontsource-variable/familjen-grotesk 5.3.1.
    if relative.as_posix() == 'Web/platform/familjen-grotesk.woff2' and hashlib.sha256(path.read_bytes()).hexdigest() == (
        '414d5dfe5f3d02a327f99ad9121bd77ae931b5b754565578fb0ce4fede2de268'
    ):
        continue
    if path.suffix == '.png':
        continue
    try:
        text = path.read_text()
    except UnicodeError:
        failures.append((str(relative), 'unexpected binary requires review'))
        continue
    checked += 1
    for name, pattern in rules.items():
        if pattern.search(text):
            failures.append((str(relative), name))
for path, rule in failures:
    print(f'REVIEW: {path}: {rule}')
print(f'Privacy scan: {checked} text files, {len(failures)} findings. Matched values are not printed.')
sys.exit(bool(failures))
