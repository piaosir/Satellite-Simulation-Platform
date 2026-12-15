"""IMCCE 官方 VSOP87D.ear 的确定性幅值截断，不使用对照样本拟合。"""
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
TARGET = ROOT / 'packages/core/data/sunEarth.json'
SOURCE = 'https://ftp.imcce.fr/pub/ephem/planets/vsop87/VSOP87D.ear'
TAU_MAX = 0.201  # 1900–2200 及相邻日，儒略千年
ANGULAR = 1e-8  # rad
RADIAL = 1e-7   # AU


def truncate(raw, angular=ANGULAR, radial=RADIAL):
    lbr = [[], [], []]
    count = 0
    for line in raw.decode('ascii').splitlines():
        if 'VSOP87 VERSION' in line:
            v, k = map(int, re.search(r'D4\s+EARTH\s+VARIABLE (\d).*?\*T\*\*(\d)', line).groups())
            if k != len(lbr[v-1]):
                raise ValueError('invalid VSOP series')
            terms = []
            lbr[v-1].append(terms)
        elif line.strip():
            a, b, c = map(float, line.split()[-3:])
            count += 1
            if abs(a) * TAU_MAX**k >= (radial if v == 3 else angular):
                terms.extend([a, b, c])
    if count != 2425:
        raise ValueError(f'unexpected number of coefficients: {count}')
    return dict(source=SOURCE, sha256=hashlib.sha256(raw).hexdigest(), tauMax=TAU_MAX,
                angularRad=angular, radialAu=radial, lbr=lbr)


if __name__ == '__main__':
    table = truncate(Path(sys.argv[1]).read_bytes())
    lbr = table.pop('lbr')
    print('L, B, R retained', [sum(map(len, powers)) // 3 for powers in lbr])
    rows = [',\n    '.join(json.dumps(terms, separators=(',', ':')) for terms in powers) for powers in lbr]
    data = json.dumps(table, indent=2)[:-2] + ',\n  "lbr": [[\n    ' + '\n  ], [\n    '.join(rows) + '\n  ]]\n}\n'
    assert json.loads(data)['lbr'] == lbr
    TARGET.write_text(data, encoding='ascii', newline='\n')
