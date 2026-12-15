"""python docs/research/sun-outage-acceptance/coupling.py"""
import json
from pathlib import Path
import subprocess
import numpy as np
from scipy.stats import ncx2


def main():
    root = Path(__file__).resolve().parents[3]
    data = json.loads(subprocess.check_output(['node', '-e', """
        const { couplingAt, solarTempAt } = require('./packages/core/utils/sunRadio.js')
        const cases = [[3.95,0.6,65],[12.5,2.4,150],[19.45,4.5,270],...[9,18,34,50].map(d=>[40,d,450])]
        const grid = Array.from({length:5001},(_,i)=>i/10000)
        console.log(JSON.stringify(cases.map(([f,d,sys])=>({
          f, d, sys, Tb:solarTempAt(f,120,0.53312),
          k:grid.map(theta=>couplingAt(theta,20.98547/(f*d),0.53312))}))))
        """], cwd=root))
    angles = np.arange(5001) / 10000
    print('GHz D_m max_abs(K) max_abs(dB) min(K) max(K) upward_steps')
    for case in data:
        f, d = case['f'], case['d']
        ratio = case['Tb'] / case['sys']
        k = np.asarray(case['k'])
        sigma = 20.98547 / (f*d) / np.sqrt(8*np.log(2))
        ref = ncx2.cdf((0.26656/sigma)**2, 2, (angles/sigma)**2)
        delta = np.abs(k-ref).max()
        db = np.abs(10*np.log10((1+k*ratio)/(1+ref*ratio))).max()
        up = int((np.diff(k) > 0).sum())
        print(f, d, f'{delta:.4g}', f'{db:.4g}', f'{k.min():.4g}', f'{k.max():.5g}', up)
        assert up == 0 and delta < 1e-11 and db < 1e-10 and k.min() >= 0 and k.max() <= 1


if __name__ == '__main__':
    main()
