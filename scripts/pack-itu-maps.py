"""python scripts/pack-itu-maps.py <external-cache> [--check] (Python 3.10+, numpy).

Fetch official supplements if absent. --check compares every packed cell with
its source grid and verifies the manifest without touching the runtime files.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from urllib.request import urlretrieve
from zipfile import ZipFile

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'resources' / 'itu'
URL = 'https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.{}!!ZIP-E.zip'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('cache', type=Path)
parser.add_argument('--check', action='store_true')
args = parser.parse_args()
args.cache.mkdir(parents=True, exist_ok=True)
manifest = {'version': 3, 'files': {}}


def digest(data):
    return sha256(data).hexdigest()


def archive(code, *nested):
    p = args.cache / (code + '.zip')
    if not p.exists():
        tmp = p.with_suffix('.part')
        urlretrieve(URL.format(code), tmp)
        with ZipFile(tmp) as z:
            if not z.namelist():
                raise ValueError(f'Empty archive: {code}')
        tmp.replace(p)
    z = ZipFile(p)
    for name in nested:
        z = ZipFile(BytesIO(z.read(name)))
    return z


def pack(filename, recommendation, code, archive, names, dtype, scale, unit,
         shape, origin, step, *, axes=None, bicubic=False, missing=None, **metadata):
    rows, cols = shape
    lat, lon = origin
    dy, dx = step
    if axes:
        np.testing.assert_array_equal(np.loadtxt(archive.open(axes[0])),
                                      np.broadcast_to(lat + np.arange(rows)[:, None] * dy, shape))
        np.testing.assert_array_equal(np.loadtxt(archive.open(axes[1])),
                                      np.broadcast_to(lon + np.arange(cols) * dx, shape))
    sources, chunks = [], []
    for name in names:
        raw = archive.read(name)
        arr = np.loadtxt(BytesIO(raw))
        if arr.shape != shape or np.isinf(arr).any() or (np.isnan(arr).any() and not missing):
            raise ValueError(f'Invalid grid {name}')
        if not bicubic and not missing and arr.min() < 0:
            raise ValueError(f'Unexpected missing or negative cell in {name}')
        # Same binary64 values after decimal decoding, including every zero.
        packed = arr.astype(dtype) if dtype == '<f8' else np.rint(arr * scale).astype(dtype)
        np.testing.assert_array_equal(packed.astype(float) / scale, arr)
        chunks.append(packed.tobytes())
        sources.append({'file': name, 'sha256': digest(raw)})
    data = b''.join(chunks)
    path = OUT / filename
    if args.check:
        if path.read_bytes() != data:
            raise ValueError(f'Packed grid mismatch: {filename}')
    else:
        path.write_bytes(data)
    manifest['files'][filename] = dict(
        recommendation=recommendation, url=URL.format(code), sources=sources,
        sha256=digest(data), dtype=dtype, scale=scale, unit=unit,
        shape=[len(names), rows, cols], latitude=[lat, lat + dy * (rows - 1)],
        longitude=[lon, lon + dx * (cols - 1)], step=list(step), missing=missing,
        interpolation='P.1144-13 Annex 1 ' + ('§2 bicubic' if bicubic else '§1 bilinear'),
        heightCorrection=None, **metadata)
    print(filename, len(names)*rows*cols, 'cells', digest(data))


def rain_grid(version):
    return archive(version, f'R-REC-P.{version[:5]}-Maps.zip', 'P.837_R001_Maps.zip')


rain = rain_grid('837-8-202509-I')
old = rain_grid('837-7-201706-S')
if rain.read('R001.TXT') != old.read('R001.TXT'):
    raise ValueError('Check the P.837-7 ValEx reference before using it for P.837-8')
pack('p837_r001_v2.bin', 'ITU-R P.837-8', '837-8-202509-I', rain, ['R001.TXT'],
     '<u4', 1000, 'mm/h', (1441, 2881), (-90, -180), (.125, .125),
     axes=['LAT_R001.TXT', 'LON_R001.TXT'], integrationSeconds=60, annualPercent=0.01,
     identicalSource={'url': URL.format('837-7-201706-S'), 'sha256': digest(old.read('R001.TXT'))})

iso = '839-4-201309-I'
pack('p839_h0.bin', 'ITU-R P.839-4', iso, archive(iso), ['h0.txt'],
     '<u2', 1000, 'km', (121, 241), (90, 0), (-1.5, 1.5), axes=['Lat.txt', 'Lon.txt'])

topo = '1511-3-202408-I'
for part, filename, source, shape, scale, pad in [
        (1, 'topo_v1.bin', 'TOPO.dat', (2164, 4324), 1, 1.5),
        (2, 'egm2008.bin', 'EGM2008.txt', (2165, 4325), 10, 2)]:
    pack(filename, 'ITU-R P.1511-3', topo, archive(topo, f'R-REC-P1511-3-{part}.zip'),
         [source], '<i2', scale, 'm', shape, (90+pad/12, -180-pad/12), (-1/12, 1/12),
         bicubic=True, extendedGrid=True, datum='MSL' if part == 1 else 'WGS84 geoid undulation')

cloud = '840Part01-0-202308-I'
p = [.01, .02, .03, .05, .1, .2, .3, .5, 1, 2, 3, 5, 10, 20, 30, 50, 60, 70, 80, 90, 95, 99, 100]
pack('p840_annual.bin', 'ITU-R P.840-9 Part 01', cloud, archive(cloud),
     ['L_'+str(q).replace('.', '')+'.TXT' for q in p] + ['L_mean.TXT', 'L_std.TXT'],
     '<u2', 1000, 'kg/m²', (721, 1441), (-90, -180), (.25, .25),
     layers=p+['mean', 'std'], probabilityInterpolation='linear L vs log10(p%)')

ref = '453-14-201908-I'
annual = archive(ref, 'P.453_NWET_Maps.zip', 'P.453_NWET_Maps_Annual.zip')
pack('p453_nwet.bin', 'ITU-R P.453-14', ref, annual, ['NWET_Annual_50.TXT'],
     '<u4', 1000, 'N-unit', (241, 481), (-90, -180), (.75, .75),
     axes=['LAT_N.TXT', 'LON_N.TXT'], annualPercent=50)

monthly = 'P_453_Monthly/03_Beta/'
months = list(range(1, 13))
pack('p453_pl.bin', 'ITU-R P.453-14', ref, archive(ref),
     [monthly + f'Beta_{m:02}_v1.txt' for m in months],
     '<f8', 1, '%', (241, 481), (90, 0), (-.75, .75),
     axes=[monthly + 'lat0d75.txt', monthly + 'lon0d75.txt'], months=months)

logn = '840Part14-0-202308-I'
pack('p840_logn_v1.bin', 'ITU-R P.840-9 Part 14', logn, archive(logn),
     ['mL.TXT', 'sL.TXT', 'PL.TXT'], '<f8', 1, ['1', '1', '%'],
     (721, 1441), (-90, -180), (.25, .25), missing='NaN in mL and sL')

target = OUT / 'maps.json'
if args.check:
    if manifest != json.loads(target.read_text(encoding='utf8')):
        raise ValueError('ITU map manifest mismatch')
else:
    target.write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
