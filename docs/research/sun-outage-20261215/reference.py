"""独立检查定轨窗口。运行方式、输入数据和边界条件见同目录 README。"""
import hashlib
import json
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
from scipy.optimize import brentq, minimize_scalar
from scipy.stats import ncx2
from skyfield.api import Loader, wgs84
from skyfield.data import iers
from skyfield.framelib import itrs

ROOT = Path(__file__).resolve().parents[3]
SITES = [(39.9042, 116.4074, 130.5), (39.47, 75.99, 87.5),
         (1.35, 103.82, 105.5), (-1.29, 36.82, 36), (-23.55, -46.63, -70),
         (40.42, -3.70, -30), (-33.87, 151.21, 145)]
ANT = [(3.8, 1.8, 65), (12.5, 2.4, 150), (19.45, 4.5, 270), (40, 9, 450)]
SEASONS = [(y, s, date(y, m, d)) for y in (2020, 2024, 2026)
           for s, m, d in [('vernal', 3, 20), ('autumnal', 9, 23)]]
DATES = [d + timedelta(days=k) for _, _, d in SEASONS for k in range(-40, 41)]
DAY = 86400
AU = 149597870.7


def node(code, data):
    pre = "const s=require('./packages/core/utils/sunOutageCalculator.js');" \
          "const x=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"
    return json.loads(subprocess.check_output(['node', '-e', pre + code],
                      input=json.dumps(data).encode(), cwd=ROOT))


def unit(x):
    return x / np.linalg.norm(x, axis=-1, keepdims=True)


def angle(u, v):
    return np.degrees(2 * np.arcsin(np.linalg.norm(u - v, axis=-1) / 2))


def kernel(theta, width, radius):
    # 圆盘内的归一化二维高斯概率，独立于生产实现的 Simpson 和 I0 近似。
    a = 8 * np.log(2) / width**2
    return ncx2.cdf(a * radius**2, 2, a * np.square(theta))


def check_kernel():
    theta = np.arange(5001) / 10000
    for f, d, temp in ANT + [(40, m, 450) for m in [18, 34, 50]]:
        width = 20.98547 / (f * d)
        calc, tb = node("""console.log(JSON.stringify([
            x.t.map(t=>s.couplingAt(t,x.w,0.53312)),s.solarTempAt(x.f,120,0.53312)]))""",
            dict(t=theta.tolist(), w=width, f=f))
        ref = kernel(theta, width, 0.26656)
        err = 10 * np.log10((temp + tb * np.asarray(calc)) / (temp + tb * ref))
        print(f'K {f:g} GHz {d:g} m   maxK={max(calc):.9f} '
              f'maxAbsK={max(abs(ref-calc)):.3g} maxAbsDb={max(abs(err)):.6g}')


def statistics(rows, title):
    print(title, 'n=', len(rows), '  |error| mean / P95 / max')
    for j, name in enumerate(['start_s', 'peak_s', 'end_s', 'duration_s', 'sep_deg', 'loss_dB']):
        v = np.array([r[j] for r in rows.values()])
        worst = list(rows)[np.argmax(abs(v))]
        print(f'{name:12} {np.mean(abs(v)):.6f} {np.percentile(abs(v),95):.6f} '
              f'{max(abs(v)):.6f}  bias={v.mean():+.6f}  worst={worst}')


def position(observer, sun, ts, idx, second):
    y, m, d = np.array([(DATES[i].year, DATES[i].month, DATES[i].day) for i in idx]).T
    t = ts.utc(y, m, d, 0, 0, second)
    return observer.at(t).observe(sun).apparent().frame_xyz(itrs).au.T, t.dut1


def run(data_dir):
    for name in ('de440s.bsp', 'finals2000A.all'):
        print(name, hashlib.sha256((data_dir/name).read_bytes()).hexdigest())
    load = Loader(str(data_dir))
    ts = load.timescale(builtin=False)
    with open(data_dir/'finals2000A.all', 'rb') as f:
        iers.install_polar_motion_table(ts, iers.parse_x_y_dut1_from_finals_all(f))
    ephem = load('de440s.bsp')
    earth, sun = ephem['earth'], ephem['sun']
    idx = np.arange(len(DATES))
    radii = 0.26656 / np.linalg.norm(position(earth, sun, ts, idx, 43200)[0], axis=1)
    # 固定 F10.7=120 及同一流量谱，单独检查天文几何、耦合积分和事件搜索。
    flux = node('console.log(JSON.stringify(x.map(f=>s.solarFluxAt(f,120))))', [a[0] for a in ANT])
    models = {}
    for (f, d, temp), power in zip(ANT, flux):
        width = 20.98547 / (f * d)
        tb = power * 1e-22 * (0.299792458/f)**2 / (2*1.380649e-23*np.pi*np.radians(radii)**2)
        lo, hi = np.zeros_like(tb), 6 * width + 2 * radii
        for _ in range(42):
            mid = (lo + hi) / 2
            active = tb * kernel(mid, width, radii) > temp * (10**0.1 - 1)
            lo, hi = np.where(active, mid, lo), np.where(active, hi, mid)
        models[f] = width, tb/temp, (lo + hi)/2

    actual, target, continuous, parallax, corrected = {}, {}, {}, {}, {}
    residuals, angles = [], []
    # 所选站的日凌均远离地平线及 UTC 日界。太阳在预计合日时刻前后 50 分钟
    # 用 9 个节点插值，在每个参考起点、峰值、终点再直接调用 Skyfield 校验。
    grid = np.linspace(-3000, 3000, 9)
    vand = np.vander(grid/3000, increasing=True)
    for lat, lon, slot in SITES:
        site = wgs84.latlon(lat, lon)
        xyz = site.itrs_xyz.km
        obs = earth + site
        lam = np.radians(slot)
        sat = unit(42164.17 * np.array([np.cos(lam), np.sin(lam), 0]) - xyz)
        center = DAY * (0.5 - np.arctan2(sat[1], sat[0]) / (2*np.pi))
        assert 3000 < center < DAY-3000
        specs = [dict(lat=lat, lon=lon, satLon=slot, customFreq=f, diameter=d, sysTemp=temp,
                      year=y, season=s, degThreshold=1, f107=120)
                 for y, s, _ in SEASONS for f, d, temp in ANT]
        stamps = np.array([(dt-date(1970, 1, 1)).days*DAY for dt in DATES])
        production, geocentric, distance = node("""
            const rows=x.specs.map(p=>{const r=s.calculateSunOutage(p)
              if (r.error || r.satEl < 10) throw Error(JSON.stringify(p))
              return r.dailyResults})
            console.log(JSON.stringify([rows,x.ms.map(t=>s.sunEcefAt(t)),x.ms.map(t=>s.sunDistAuAt(t))]))
            """, dict(specs=specs, ms=((stamps[:, None]+center+grid)*1000).ravel().tolist()))
        for spec, days in zip(specs, production):
            for rec in days:
                def seconds(key):
                    h, m, s = map(int, rec[key+'TimeUTC'].split(':'))
                    return h*3600 + m*60 + s
                key = (lat, spec['customFreq'], rec['date'])
                actual[key] = np.array([seconds(k) for k in ('start', 'peak', 'end')] +
                                       [rec['durationSec'], rec['peakSeparation'], rec['peakCNdeg']])
        ref, dut = position(obs, sun, ts, np.repeat(idx, len(grid)), np.tile(center+grid, len(idx)))
        u = np.array(geocentric)
        para = unit(u - xyz / (np.array(distance)[:, None]*AU))
        # 单独评估站心视差与 UT1 修正，保持原太阳赤经赤纬，不给产品改公式。
        phi = np.radians(dut*360.98564736629/DAY)
        x, y, z = u.T
        rot = np.stack((x*np.cos(phi)+y*np.sin(phi), y*np.cos(phi)-x*np.sin(phi), z), axis=1)
        proto = unit(rot - xyz / (np.array(distance)[:, None]*AU))
        for vec in (u, para, proto):
            angles.append(angle(unit(ref), vec)*3600)
        checks = []
        for vec, dest in ((unit(ref), target), (u, continuous), (para, parallax), (proto, corrected)):
            coeff = np.linalg.solve(vand, vec.reshape(-1, len(grid), 3))
            for i, dt in enumerate(DATES):
                def direction(t):
                    return unit(np.polynomial.polynomial.polyval(t/3000, coeff[i]))

                def sep(t):
                    return angle(sat, direction(t))

                peak = minimize_scalar(sep, bounds=(-3000, 3000), method='bounded',
                                       options={'xatol': 1e-5}).x
                closest = sep(peak)
                for f, (width, ratio, th) in models.items():
                    if closest >= th[i]:
                        continue
                    a = brentq(lambda t: sep(t)-th[i], -3000, peak)
                    b = brentq(lambda t: sep(t)-th[i], peak, 3000)
                    loss = 10*np.log10(1+ratio[i]*kernel(closest, width, radii[i]))
                    key = (lat, f, dt.isoformat())
                    dest[key] = np.array([center+a, center+peak, center+b, b-a, closest, loss])
                    if dest is target:
                        checks.extend((i, center+t, direction(t)) for t in (a, peak, b))
        ids, sec, approx = zip(*checks)
        exact = position(obs, sun, ts, ids, np.asarray(sec))[0]
        residuals.extend(angle(unit(exact), np.asarray(approx))*3600)

    print('max reference interpolation error (arcsec)', max(residuals))
    assert max(residuals) < 0.001
    for tag, values in zip(['engine', 'site', 'site+UT1'], np.array(angles).reshape(len(SITES), 3, -1).transpose(1, 0, 2)):
        print('direction arcsec', tag, values.size, np.percentile(values, [50, 95, 100]))
    rounded = {key: np.array([round(a), round(p), round(b), round(b)-round(a), round(s, 3), round(d, 2)])
               for key, (a, p, b, _, s, d) in corrected.items()}
    for tag, records in [('engine', actual), ('geocentric, continuous roots', continuous),
                         ('site, continuous roots', parallax), ('site+UT1, continuous roots', corrected),
                         ('site+UT1, rounded', rounded)]:
        print(tag, 'reference', len(target), 'found', len(records),
              'missed', sorted(target.keys()-records.keys()), 'extra', sorted(records.keys()-target.keys()))
        diff = {k: records[k]-v for k, v in target.items() if k in records}
        statistics(diff, tag)
        if records is not actual:
            continue
        for f, _, _ in ANT:
            subset = np.array([abs(v) for k, v in diff.items() if k[1] == f])
            print(f, len(subset), 'P95', np.percentile(subset, 95, axis=0).round(5))


if __name__ == '__main__':
    check_kernel()
    run(Path(sys.argv[1]))
