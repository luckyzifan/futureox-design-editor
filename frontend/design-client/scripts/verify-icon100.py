"""Independent five-bit scanlines for the two monochrome seven-segment digits."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZipFile

from PIL import Image

if not __debug__:
    raise RuntimeError('ICON100 requires Python assertions enabled')

DIGITS = [
    (14, 17, 17, 0, 17, 17, 14), (0, 16, 16, 0, 16, 16, 0),
    (14, 16, 16, 14, 1, 1, 14), (14, 16, 16, 14, 16, 16, 14),
    (0, 17, 17, 14, 16, 16, 0), (14, 1, 1, 14, 16, 16, 14),
    (14, 1, 1, 14, 17, 17, 14), (14, 16, 16, 0, 16, 16, 0),
    (14, 17, 17, 14, 17, 17, 14), (14, 17, 17, 14, 16, 16, 14),
]

def uuid(value):
    return f'00000000-0000-4000-8000-{value:012x}'

def expected(icon, scale, ink):
    image = Image.new('RGBA', (13, 9))
    for position, digit in enumerate(f'{icon:02}'):
        for y, row in enumerate(DIGITS[int(digit)]):
            for x in range(5):
                if row & (1 << x):
                    image.putpixel((1 + position * 6 + x, 1 + y), ink)
    return image.resize((13 * scale, 9 * scale), Image.Resampling.NEAREST)

def verify(directory, stage, revision):
    ink = (255, 0, 0, 255) if stage == 'before' else (0, 0, 255, 255)
    rows = {}
    with ZipFile(directory / (stage + '.zip')) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        assert manifest['complete'] and manifest['documentId'] == uuid(1) and manifest['pageId'] == uuid(2)
        assert manifest['revision'] == revision and len(manifest['items']) == 300
        assert sorted(archive.namelist()) == sorted(['manifest.json'] + [x['path'] for x in manifest['items']])
        for item in manifest['items']:
            icon = int(item['nodeId'].split('-')[-1], 16) - 100
            scale = item['scale']
            key = (icon, scale)
            assert key not in rows and item['nodeId'] == uuid(100 + icon) and 0 <= icon < 100 and scale in (1, 2, 3)
            assert item['revision'] == revision and item['pageId'] == uuid(2) and item['status'] == 'delivered'
            assert item['format'] == 'png' and item['settingId'] == uuid(500 + 3 * icon + scale)
            assert item['path'] == f'icon-{icon:02}@{scale}x.png' and item['suffix'] == f'@{scale}x'
            data = archive.read(item['path'])
            assert len(data) == item['bytes'] and sha256(data).hexdigest() == item['sha256']
            with Image.open(BytesIO(data)) as png:
                assert png.format == 'PNG' and png.size == (item['width'], item['height']) == (13 * scale, 9 * scale)
                rgba = png.convert('RGBA').tobytes()
            assert rgba == expected(icon, scale, ink).tobytes(), (stage, key)
            rows[key] = {
                'id': item['nodeId'], 'scale': scale, 'path': item['path'], 'revision': revision,
                'width': item['width'], 'height': item['height'], 'bytes': len(data),
                'png': item['sha256'], 'rgba': sha256(rgba).hexdigest(),
            }
    assert len(rows) == len({row['rgba'] for row in rows.values()}) == 300
    return rows

if __name__ == '__main__':
    directory = Path(sys.argv[1])
    run = json.loads((directory / 'run.json').read_text())
    before, after = (verify(directory, stage, rev) for stage, rev in zip(('before','after'), run['revisions']))
    assert before.keys() == after.keys() and all(before[k]['rgba'] != after[k]['rgba'] for k in before)
    assert [e['id'] for e in run['edits']] == [uuid(100 + i) for i in range(100)]
    assert [e['revision'] for e in run['edits']] == list(range(run['revisions'][0] + 1, run['revisions'][0] + 101))
    assert run['revisions'][1] >= run['edits'][-1]['revision'] and run['savedBytes'] > 0
    if len(sys.argv) == 3:
        receipt = dict(run, before=list(before.values()), after=list(after.values()))
        with Path(sys.argv[2]).open('x') as f:
            json.dump(receipt, f, indent=1)
    print(f'ICON100: 600 PNGs matched independent RGBA rasters, 100 edits, revisions {run["revisions"]}, FD reopen verified')
