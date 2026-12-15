"""独立回读 electron.cjs 与 sunOutageExports.test.mjs 导出的同名三件文件。"""
import argparse
import math
import re
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

import docx
import openpyxl


def require(ok, context):
    if not ok:
        raise ValueError(context)


def model(text):
    """Excel 日期批注和 ICS 描述中的事件日 F10.7、亮温和门限角。"""
    return tuple(float(v) if v != '—' else None for v in (
        re.search(r'F10\.7 ([\d.]+)', text)[1],
        re.search(r'(\d+) K · F10\.7', text)[1],
        re.search(r'θ_th ([\d.]+|—)', text)[1],
    ))


def calendar_events(path):
    raw = path.read_bytes().decode('utf-8-sig')
    require(max(len(line.encode('utf-8')) for line in raw.splitlines()) <= 75, 'ICS line length')
    events = {}
    ids = set()
    for block in re.findall(r'BEGIN:VEVENT(.*?)END:VEVENT', re.sub(r'\r?\n[ \t]', '', raw), re.S):
        fields = dict(line.split(':', 1) for line in block.split('BEGIN:VALARM')[0].splitlines() if ':' in line)
        uid = fields['UID']
        require(uid not in ids, uid)
        ids.add(uid)
        ms = [float(fields['X-SATSIM-' + k + '-MS']) for k in ('START', 'PEAK', 'END')]
        require(ms[0] <= ms[1] <= ms[2] and ms[0] < ms[2], uid)
        duration = (ms[2] - ms[0]) / 1000
        # JS Math.round 对半秒向正方向舍入。日历标准字段至少保留一秒。
        sec = [math.floor(t / 1000 + .5) for t in ms]
        epoch = datetime(1970, 1, 1)
        for key, t in [('DTSTART', sec[0]), ('DTEND', max(sec[0] + 1, sec[2]))]:
            require(fields[key] == (epoch + timedelta(seconds=t)).strftime('%Y%m%dT%H%M%SZ'), uid)
        times = tuple(epoch + timedelta(milliseconds=math.floor(m + .5) if duration < 1 else 1000 * s)
                      for m, s in zip(ms, sec))
        desc = fields['DESCRIPTION']
        utc = ' / '.join(t.isoformat(' ', timespec='milliseconds' if duration < 1 else 'seconds') for t in times)
        key = (fields['LOCATION'], times)
        require('(UTC) ' + utc in desc and key not in events, uid)
        events[key] = (duration, model(desc))
    require(events and len(events) == raw.count('BEGIN:VEVENT'), 'ICS event count')
    return events


def wall_time(day, field, zone):
    # 每个端点可单独带跨日日期和偏移，不能把同一个 UTC 偏移套给夏令时两侧。
    stamp, sep, suffix = field.partition(' UTC')
    offset = suffix if sep else zone.removeprefix('UTC')
    offset = offset.replace('−', '-') or '0'
    parts = offset.lstrip('+-').split(':')
    minutes = int(parts[0]) * 60 + (int(parts[1]) if len(parts) > 1 else 0)
    local = datetime.fromisoformat(stamp if ' ' in stamp else day + ' ' + stamp)
    utc = local - timedelta(minutes=-minutes if offset.startswith('-') else minutes)
    return local, utc


def word_events(path, events):
    tables = docx.Document(path).tables
    site, zone = None, None
    local = {}
    for tab in tables:
        rows = [[cell.text for cell in row.cells] for row in tab.rows]
        if rows[0][0] in ('地球站', 'Earth station'):
            site = re.split(r'（| \(', rows[0][-1])[0]
        elif rows[-1][0] in ('时标', 'Time scale'):
            zone = rows[-1][-1]
        elif len(rows[0]) >= 8:
            for row in rows[1:]:
                wall, utc = zip(*(wall_time(row[1][:10], x, zone) for x in row[2:5]))
                key = (site, utc)
                require(key not in local and key in events, key)
                duration, expected = events[key]
                mins, secs = re.fullmatch(r'(?:(\d+)m)?(?:([\d.]+)s)?', row[5]).groups()
                shown = 60 * int(mins or 0) + float(secs or 0)
                require(abs(shown - duration) <= (0.00051 if duration < 1 else .5), key)
                values = tuple(float(x) if x != '—' else None for x in row[7].split(' · '))
                require(values == expected, (key, values, expected))
                local[key] = wall
    require(local.keys() == events.keys(), 'Word event count')
    return local, len(tables)


def excel_events(path, events, local):
    book = openpyxl.load_workbook(path)
    counts = Counter()
    for sheet in book:
        require(sheet.max_column == 9, sheet.title)
        site = None
        for row in sheet.iter_rows(min_row=4):
            site = row[1].value or site
            note = row[5].comment.text
            stamps = note.splitlines()[0].split('(UTC) ')[1].split(' / ')
            key = (site, tuple(datetime.fromisoformat(s) for s in stamps))
            duration, expected = events[key]
            counts[key] += 1
            require(abs(float(re.search(r'(?m)^([\d.]+) s', note)[1]) - duration) <= .00051, key)
            require(model(note) == expected and row[8].value == math.floor(duration / 60 + .5), key)
            start, _, end = local[key]
            day = row[5].value
            require(datetime.combine(day, row[6].value) == start, key)
            finish = row[7].value
            if isinstance(finish, datetime):
                finish = day + (finish - datetime(1899, 12, 31))
            else:
                finish = datetime.combine(day, finish)
            require(finish == end, key)
    require(counts == Counter(events.keys()), 'Excel event count')
    return [sheet.max_row - 3 for sheet in book]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('paths', nargs='+', type=Path, help='同名三件文件所在目录，或其中的 xlsx 路径')
    total = 0
    for path in parser.parse_args().paths:
        files = sorted(path.glob('*.xlsx')) if path.is_dir() else [path]
        require(files, path)
        for xlsx in files:
            events = calendar_events(xlsx.with_suffix('.ics'))
            local, tables = word_events(xlsx.with_suffix('.docx'), events)
            counts = excel_events(xlsx, events, local)
            print(f'{xlsx.stem}  sheets {counts}  tables {tables}  events {len(events)}  OK')
            total += len(events)
    print(f'Total events {total}')


if __name__ == '__main__':
    main()
