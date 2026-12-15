"""从 IERS finals2000A.all Bulletin A 导出日凌用离线快照，保留逐日数据。"""
import hashlib
import json
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
TARGET = ROOT / 'packages/core/data/sunEop.json'


def snapshot(raw):
    # https://maia.usno.navy.mil/ser7/readme.finals2000A
    values = []
    first = predicted = None
    for line in raw.decode('ascii').splitlines():
        if not line[58:68].strip():
            continue  # 表尾保留了若干天的空行
        mjd = int(float(line[7:15]))
        if first is None:
            first = mjd
        if mjd != first + len(values) // 3:
            raise ValueError(f'non-consecutive day at MJD {mjd}')
        if line[16] not in 'IP' or line[57] not in 'IP':
            raise ValueError(f'unknown EOP flags at MJD {mjd}')
        if predicted is None and (line[16] == 'P' or line[57] == 'P'):
            predicted = mjd
        dut1, x, y = float(line[58:68]), float(line[18:27]), float(line[37:46])
        if not (abs(dut1) < 1 and abs(x) < 1 and abs(y) < 1):
            raise ValueError(f'invalid DUT1 / polar motion at MJD {mjd}')
        values.extend([round(dut1 * 10000), round(x * 1000), round(y * 1000)])
    if first != 41684 or not predicted or predicted < 61041:
        raise ValueError('expected a complete, recent finals2000A.all')
    header = dict(source='IERS finals2000A.all Bulletin A',
                  sha256=hashlib.sha256(raw).hexdigest(),
                  firstMjd=first, predictedMjd=predicted,
                  fields=['dut1_100us', 'xp_mas', 'yp_mas'])
    rows = [','.join(map(str, values[i:i+42])) for i in range(0, len(values), 42)]
    result = json.dumps(header, indent=2)[:-2] + ',\n  "daily": [\n    ' + ',\n    '.join(rows) + '\n  ]\n}\n'
    if json.loads(result)['daily'] != values:
        raise ValueError('failed to serialize EOP')
    epoch = date(1858, 11, 17)
    print('start / first prediction / last sample',
          *(epoch + timedelta(days=m) for m in [first, predicted, mjd]))
    return result


if __name__ == '__main__':
    data = snapshot(Path(sys.argv[1]).read_bytes())
    TARGET.write_text(data, encoding='ascii', newline='\n')
