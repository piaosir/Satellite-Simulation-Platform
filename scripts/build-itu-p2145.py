"""Pack and verify ITU-R P.2145-0 Parts 1 + 14. Python 3 + NumPy.
Usage: python scripts/build-itu-p2145.py Part01.zip Part14.zip
"""
from pathlib import Path
import hashlib
import io
import json
import struct
import sys
import zipfile
import zlib

import numpy as np

ROOT = Path(__file__).resolve().parents[1] / 'resources' / 'itu'
OUT = ROOT / 'p2145'
PROBS = [0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5,
         10, 20, 30, 50, 60, 70, 80, 90, 95, 99]
ROWS, COLS = 721, 1441
TILE = 48


def sha(data):
    return hashlib.sha256(data).hexdigest()


def extract(z, fields, prefix=''):
    for file in z.namelist():
        if file.lower().endswith('.zip'):
            extract(zipfile.ZipFile(io.BytesIO(z.read(file))), fields, prefix + file + '/')
        elif file.lower().endswith('.txt') and '&' not in file:
            name = Path(file).stem
            raw = z.read(file)
            if name in fields:
                assert fields[name][0] == sha(raw), 'Inconsistent duplicate ' + name
                continue
            g = np.loadtxt(io.BytesIO(raw))
            assert g.shape == (ROWS, COLS) and np.isfinite(g).all(), file
            # Lossless integer encoding. Reject any change in the source precision.
            for scale in [1000, 1000000]:
                q = np.rint(g * scale)
                if np.abs(q).max() < 2 ** 31 and np.array_equal(q / scale, g):
                    break
            else:
                raise ValueError('Unsupported grid precision: ' + file)
            fields[name] = sha(raw), prefix + file, scale, q.astype('<i4')


def main(paths):
    if len(paths) != 2:
        raise SystemExit(__doc__)
    OUT.mkdir(parents=True, exist_ok=True)
    fields = {}
    manifest = {
        'recommendation': 'ITU-R P.2145-0 (08/2022)', 'version': 1,
        'lat': [-90, 90, 0.25], 'lon': [-180, 180, 0.25], 'shape': [ROWS, COLS],
        'unit': {'P': 'hPa', 'T': 'K', 'RHO': 'g/m³', 'V': 'kg/m²', 'Z_ground': 'km',
                 'PSCH': 'km', 'TSCH': 'K/km', 'VSCH': 'km', 'kV': '1', 'lambdaV': 'kg/m²'},
        'probabilityPct': PROBS, 'missing': None, 'tile': TILE,
        'interpolation': 'P.2145-0 Annex §2.1(g,h), §2.2(f): bilinear, linear X vs log10(p)',
        'height': 'P.2145-0 Annex §2.1(f), §2.2(e): scale each corner before interpolation',
        'attribution': ('Derived from ECMWF Copernicus Climate Change Service data products. '
                        'Neither the European Commission nor ECMWF is responsible for the use or application of these maps.'),
        'sources': [], 'fields': [], 'files': {}
    }
    for part, path in zip(['01', '14'], paths):
        name = f'R-REC-P.2145Part{part}-0-202208-I!!ZIP-E.zip'
        manifest['sources'].append({'name': name, 'url': 'https://www.itu.int/dms_pubrec/itu-r/rec/p/' + name,
                                    'sha256': sha(Path(path).read_bytes())})
        extract(zipfile.ZipFile(path), fields, name + '/')
    expected = {'PSCH', 'TSCH', 'VSCH', 'Z_ground', 'kV', 'lambdaV'}
    for key in ('P', 'T', 'RHO', 'V'):
        for tag in ['std', 'mean'] + [str(x).replace('.', '') for x in PROBS]:
            expected.add(key + '_' + tag)
    assert set(fields) == expected, (set(fields) - expected, expected - set(fields))
    names = sorted(fields)
    for name in names:
        digest, file, scale, grid = fields[name]
        manifest['fields'].append({'name': name, 'file': file, 'sha256': digest, 'scale': scale})

    # 15 latitude strips, 30 independent deflate blocks per strip. The final
    # block on each axis also carries the endpoint. No duplicated boundaries.
    for r in range(0, ROWS - 1, TILE):
        chunks = []
        for c in range(0, COLS - 1, TILE):
            rs = slice(r, r + TILE if r + TILE < ROWS - 1 else ROWS)
            cs = slice(c, c + TILE if c + TILE < COLS - 1 else COLS)
            tile = np.stack([fields[n][3][rs, cs] for n in names])
            # Differences along longitude, byte planes for lossless compression.
            diff = tile.copy()
            diff[:, :, 1:] -= tile[:, :, :-1]
            planes = diff.view(np.uint8).reshape(-1, 4).T
            chunk = zlib.compress(planes.tobytes(), 6)
            decoded = np.frombuffer(zlib.decompress(chunk), np.uint8).reshape(4, -1).T.copy()
            decoded = decoded.view('<i4').reshape(tile.shape).cumsum(axis=2)
            assert np.array_equal(decoded, tile), (r, c)
            chunks.append(chunk)
        offsets = [4 * (len(chunks) + 1)]
        for chunk in chunks:
            offsets.append(offsets[-1] + len(chunk))
        strip = struct.pack('<' + 'I' * len(offsets), *offsets) + b''.join(chunks)
        name = str(r // TILE) + '.bin'
        manifest['files'][name] = sha(strip)
        (OUT / name).write_bytes(strip)
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    print('P.2145-0 annual fields verified:', len(fields), 'cells:', len(fields) * ROWS * COLS)


if __name__ == '__main__':
    main(sys.argv[1:])
