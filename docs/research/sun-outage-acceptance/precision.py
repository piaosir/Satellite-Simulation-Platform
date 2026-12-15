"""补充原 reference.py 的连续时间、日内插值、极移及擦边统计。原参考和测试矩阵不变。"""
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
from scipy.optimize import brentq, minimize_scalar
from skyfield.api import Loader, wgs84
from skyfield.data import iers
from skyfield.framelib import itrs

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'sun-outage-20261215'))
from reference import DATES, SITES, ANT, SEASONS, DAY, angle, kernel, node, position, statistics, unit


def stations():
    # 保持原分点 ±40 日、7 站、4 天线、3 年 6 季；单列擦边样本，不纳入总体。
    for lat, lon, slot in SITES:
        yield (lat, lon, slot), np.arange(len(DATES)), ANT, SEASONS
    day = date(2026, 10, 7)
    for lat in (42.2059, 42.22, 42.222, 42.23):
        yield (lat, 116.4074, 130.5), np.array([DATES.index(day)]), [ANT[1]], [(2026, 'autumnal', day)]


def historical_directions(ts, earth, sun):
    # 跳出验收矩阵，固定高海拔站，按 7 天零 1 小时取样以覆盖各季及昼夜。
    start = (date(1973, 1, 2) - date(1970, 1, 1)).days * DAY
    end = (date(2026, 12, 10) - date(1970, 1, 1)).days * DAY
    seconds = np.arange(start, end, 7 * DAY + 3600)
    site = (27.98, 86.92, 8848)
    obs = earth + wgs84.latlon(*site)
    # 每个 UTC 民用日分别构造。直接累加 SI 秒会多次穿过闰秒，与 Unix 时间不等价。
    days = [date(1970, 1, 1) + timedelta(days=int(s // DAY)) for s in seconds]
    y, m, d = np.array([(dt.year, dt.month, dt.day) for dt in days]).T
    t = ts.utc(y, m, d, 0, 0, seconds % DAY)
    target = unit(obs.at(t).observe(sun).apparent().frame_xyz(itrs).au.T)
    actual = node("console.log(JSON.stringify(x.ms.map(t=>s.sunTopocentricAt(t,...x.site))))",
                  dict(ms=(seconds * 1000).tolist(), site=site))
    errors = angle(np.array(actual), target) * 3600
    print('historical P50/P95/max arcsec', len(errors), np.percentile(errors, [50, 95, 100]))


def run(data):
    load = Loader(str(data))
    ts = load.timescale(builtin=False)
    with (data / 'finals2000A.all').open('rb') as f:
        iers.install_polar_motion_table(ts, iers.parse_x_y_dut1_from_finals_all(f))
    ephem = load('de440s.bsp')
    earth, sun = ephem['earth'], ephem['sun']
    historical_directions(ts, earth, sun)
    radii = 0.26656 / np.linalg.norm(position(earth, sun, ts, np.arange(len(DATES)), 43200)[0], axis=1)
    flux = node('console.log(JSON.stringify(x.map(f=>s.solarFluxAt(f,120))))', [a[0] for a in ANT])
    power = dict(zip((a[0] for a in ANT), flux))
    grid = np.linspace(-3000, 3000, 9)
    vand = np.vander(grid / 3000, increasing=True)
    target, exact, rounded = {}, {}, {}
    probes, residuals = [], []
    for site_spec, ids, antennas, seasons in stations():
        lat, lon, slot = site_spec
        grazing = site_spec not in SITES
        site = wgs84.latlon(lat, lon)
        xyz = site.itrs_xyz.km
        obs = earth + site
        sat = unit(42164.17 * np.array([np.cos(np.radians(slot)), np.sin(np.radians(slot)), 0]) - xyz)
        center = DAY * (0.5 - np.arctan2(sat[1], sat[0]) / (2 * np.pi))
        specs = [dict(lat=lat, lon=lon, satLon=slot, customFreq=f, diameter=d, sysTemp=temp,
                      year=y, season=s, degThreshold=1, f107=120)
                 for y, s, _ in seasons for f, d, temp in antennas]
        stamps = np.array([(DATES[i] - date(1970, 1, 1)).days * DAY for i in ids])
        production = node("""
            const rows=x.map(p=>{const r=s.calculateSunOutage(p)
              if (r.error || r.satEl < 10) throw Error(JSON.stringify(p))
              return r.dailyResults})
            console.log(JSON.stringify(rows))
            """, specs)
        rows = {}
        for spec, events in zip(specs, production):
            for rec in events:
                key = (lat, spec['customFreq'], rec['date'])
                assert key not in rows
                midnight = (date.fromisoformat(rec['date']) - date(1970, 1, 1)).days * DAY
                times = [(rec[k + 'Ms'] - midnight * 1000) / 1000 for k in ('start', 'peak', 'end')]
                rows[key] = np.array(times + [rec['durationExactSec'], rec['peakSeparationExact'],
                                              rec['peakCNdegExact']])
                assert abs(times[2] - times[0] - rec['durationExactSec']) < 1e-8
                if not grazing:
                    rounded[key] = np.array([sum(x * int(y) for x, y in zip([3600, 60, 1],
                                             rec[k + 'TimeUTC'].split(':'))) for k in ('start', 'peak', 'end')]
                                             + [rec['durationSec'], rec['peakSeparation'], rec['peakCNdeg']])
        if not grazing:
            exact.update(rows)
        grid_times = np.tile(center + grid, len(ids))
        ref = unit(position(obs, sun, ts, np.repeat(ids, len(grid)), grid_times)[0])
        if not grazing:
            values = node("""const {probe}=require('./docs/research/sun-outage-acceptance/probe.cjs')
                         console.log(JSON.stringify(probe(x)))""",
                          dict(ms=((stamps[:, None] + center + grid) * 1000).ravel().tolist(), station=xyz.tolist()))
            top, no_pole, interpolation, short_series = map(np.array, zip(*values))
            probes.append([angle(top, ref) * 3600, angle(no_pole, ref) * 3600,
                           angle(top, no_pole) * 3600, interpolation, angle(short_series, ref) * 3600])
        coeff = np.linalg.solve(vand, ref.reshape(-1, len(grid), 3))
        checks = []
        for i, day in enumerate(ids):
            def direction(t):
                return unit(np.polynomial.polynomial.polyval(t / 3000, coeff[i]))

            def sep(t):
                return angle(sat, direction(t))

            peak = minimize_scalar(sep, bounds=(-3000, 3000), method='bounded', options={'xatol': 1e-5}).x
            closest = sep(peak)
            for f, d, temp in antennas:
                key = (lat, f, DATES[day].isoformat())
                width, radius = 20.98547 / (f * d), radii[day]
                tb = power[f] * 1e-22 * (0.299792458 / f)**2 / (2 * 1.380649e-23 * np.pi * np.radians(radius)**2)
                # 以 scipy.stats.ncx2 直接测恶化，在每个参考日独立求解 1 dB 交点。
                def loss(t):
                    return 10 * np.log10(1 + tb * kernel(sep(t), width, radius) / temp)

                peak_db = loss(peak)
                if peak_db <= 1:
                    if grazing:
                        print('grazing', key, 'peak dB', peak_db, 'no reference window', 'actual', rows.get(key))
                        assert key not in rows
                    continue
                a = brentq(lambda t: loss(t) - 1, -3000, peak)
                b = brentq(lambda t: loss(t) - 1, peak, 3000)
                values = np.array([center + a, center + peak, center + b, b - a, closest, peak_db])
                if grazing:
                    print('grazing', key, 'reference', values, 'actual', rows.get(key))
                    assert key in rows
                else:
                    target[key] = values
                checks.extend((day, center + t, direction(t)) for t in (a, peak, b))
        if checks:
            indices, seconds, approx = zip(*checks)
            direct = position(obs, sun, ts, indices, np.asarray(seconds))[0]
            residuals.extend(angle(unit(direct), np.asarray(approx)) * 3600)

    print('max reference interpolation error (arcsec)', max(residuals))
    assert max(residuals) < 0.001
    for label, row in zip(['site', 'without polar motion', 'polar motion effect', 'interpolation', 'short series'],
                          np.array(probes).transpose(1, 0, 2)):
        print(label, 'arcsec', row.size, 'P50/P95/max', np.percentile(row, [50, 95, 100]))
    print('reference', len(target), 'actual', len(exact),
          'missing', sorted(target.keys() - exact.keys()), 'extra', sorted(exact.keys() - target.keys()))
    assert len(target) == 1204 and target.keys() == exact.keys()
    for name, records in [('continuous', exact), ('displayed', rounded)]:
        diff = {k: records[k] - v for k, v in target.items()}
        statistics(diff, name)
        for label, col, values in [('GHz', 1, ANT), ('latitude', 0, SITES)]:
            for value, *_ in values:
                subset = np.array([abs(v) for k, v in diff.items() if k[col] == value])
                print(name, label, value, len(subset), 'P95', np.percentile(subset, 95, axis=0).round(6))
        worst = max(target, key=lambda k: abs(diff[k][3]))
        print('worst duration', worst, target[worst], records[worst])
        p95 = np.percentile(np.abs(np.array(list(diff.values()))), 95, axis=0)
        assert np.all(p95[:4] <= [0.6, 0.6, 0.6, 1.0])


if __name__ == '__main__':
    run(Path(sys.argv[1]))
