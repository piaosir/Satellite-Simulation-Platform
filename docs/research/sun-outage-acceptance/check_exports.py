"""独立回读 electron.cjs 与 sunOutageExports.test.mjs 导出的同名三件文件。"""
import argparse
import math
import re
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

import docx
import openpyxl
from docx.text.paragraph import Paragraph


HEADERS = {
    ('日期', '开始时刻', '最小夹角时刻', '结束时刻', '时长'): '：',
    ('Date', 'Start time', 'Closest approach', 'End time', 'Duration'): ': ',
}


def require(ok, context):
    if not ok:
        raise ValueError(context)


def model(text):
    """Excel 日期批注、Word 时刻提示和 ICS 描述中的最小夹角及门限角。"""
    require('纯几何' in text or 'Geometric' in text, text)
    require('ITU-R S.1525-1' in text, text)
    angle = float(re.search(r'(?:最小夹角|Minimum separation) ([\d.]+) °', text)[1])
    threshold = float(re.search(r'θ_th = \(θ_3dB \+ 0\.48°\)/2 = ([\d.]+) °', text)[1])
    require(0 <= angle <= threshold, (angle, threshold))
    return angle, threshold


def antenna(text):
    """按每站频率和口径复核波束全宽，用未舍入的全宽推算附件 2 的几何门限。"""
    freq, diameter = map(float, re.search(r'([\d.]+) GHz · ([\d.]+) m', text).groups())
    width = 70 * 0.299792458 / (freq * diameter)
    shown = float(re.search(r'θ_3dB ([\d.]+) °', text)[1])
    require(abs(shown - width) <= .00051, (shown, width))
    return freq, diameter, (width + 0.48) / 2


def duration_clock(duration):
    """按原始毫秒差求时长，避免跨日或夏令时变更导致的时钟差。"""
    short = duration < 1
    ms = math.floor(duration * 1000 + .5) if short else math.floor(duration + .5) * 1000
    hours, rest = divmod(ms // 1000, 3600)
    minutes, seconds = divmod(rest, 60)
    return f'{hours:02}:{minutes:02}:{seconds:02}' + (f'.{ms % 1000:03}' if short else '')


def ics_text(value):
    return re.sub(r'\\([nN\\;,])', lambda m: '\n' if m[1] in 'nN' else m[1], value)


def calendar_row(desc):
    for labels, sep in HEADERS.items():
        pattern = '\n'.join(re.escape(k + sep) + '(.+)' for k in labels)
        match = re.search('^' + pattern + '$', desc, re.M)
        if match:
            date, *rest = match.groups()
            stamp = re.fullmatch(r'(\d{4}-\d{2}-\d{2}) \((UTC[^)]*)\)', date)
            require(stamp, date)
            return (stamp[1], *rest), stamp[2]
    raise ValueError(desc)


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
        desc = ics_text(fields['DESCRIPTION'])
        row, zone = calendar_row(desc)
        require(tuple(wall_time(row[0], t, zone)[1] for t in row[1:4]) == times, uid)
        require(row[4] == duration_clock(duration), uid)
        if zone != 'UTC':
            utc = ' / '.join(t.isoformat(' ', timespec='milliseconds' if duration < 1 else 'seconds') for t in times)
            require('(UTC) ' + utc in desc, uid)
        key = (ics_text(fields['LOCATION']), times)
        require(key not in events, uid)
        values = model(desc)
        freq, diameter, threshold = antenna(desc)
        require(abs(values[1] - threshold) <= .00051, key)
        events[key] = (duration, values, (freq, diameter), row, zone)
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
    doc = docx.Document(path)
    site = station_zone = zone = None
    local = {}
    for block in doc.iter_inner_content():
        if isinstance(block, Paragraph):
            style = block.style.style_id if block.style else None
            if style == 'Heading2':
                site, _, station_zone = block.text.partition('\t')
                zone = None
            elif style == 'Heading3':
                zone = block.text.partition('\t')[2] or station_zone
            continue
        header = tuple(cell.text for cell in block.rows[0].cells)
        require(site and zone and header in HEADERS, (site, zone, header))
        for record in block.rows[1:]:
            cells = record.cells
            row = tuple(cell.text for cell in cells)
            wall, utc = zip(*(wall_time(row[0], x, zone) for x in row[1:4]))
            key = (site, utc)
            require(key not in local and key in events, key)
            _, expected, params, schedule, tz = events[key]
            require(row == schedule and zone == tz, (key, row, schedule, zone, tz))
            tips = cells[2]._tc.xpath('.//w:hyperlink/@w:tooltip')
            require(len(tips) == 1, key)
            require(model(tips[0]) == expected and antenna(tips[0])[:2] == params, key)
            local[key] = wall
    require(local.keys() == events.keys(), 'Word event count')
    return local, len(doc.tables)


def excel_events(path, events, local):
    book = openpyxl.load_workbook(path)
    counts = Counter()
    for sheet in book:
        require(sheet.max_column == 9, sheet.title)
        site, station = None, None
        for row in sheet.iter_rows(min_row=4):
            if row[1].value:
                site = row[1].value
                station = antenna(row[1].comment.text)[:2]
            note = row[5].comment.text
            stamps = note.splitlines()[0].split('(UTC) ')[1].split(' / ')
            key = (site, tuple(datetime.fromisoformat(s) for s in stamps))
            duration, expected, params, *_ = events[key]
            require(station == params, key)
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
