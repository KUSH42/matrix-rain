# AC-3 measurement: lowest bright pixel per lane strip vs projected head, three thresholds.
# Erase samples count only after the erase head is more than one row below the letter row.
import json, numpy as np
from PIL import Image
for gpu in ('webgpu', 'webgl2'):
    J = json.load(open(f'ac3b/{gpu}-ac3b.json')); rs = J['sc']['rs']
    print(gpu, 'backend', J['backend'])
    for T in (90, 130, 170):
        worst, n, up, bad = 0.0, 0, 0, []
        for ph in ('rev', 'clr'):
            last = {}
            for fr in [f for f in J['frames'] if f['tag'].startswith(ph)]:
                im = np.asarray(Image.open(f"ac3b/{gpu}-{fr['tag']}.png").convert('RGB')).astype(int).max(axis=2)
                for e in fr['exp']:
                    c = J['sc']['cols'][e['lane']]; x, y = e['head']; row = e['dn'][1] - y
                    if not (20 < y < im.shape[0] - 20): continue
                    if ph == 'clr' and (fr['t'] - c['tE']) * c['speed'] <= rs * c['scale']: continue
                    if ph == 'rev' and (fr['t'] - c['tW']) * c['speed'] < -rs * c['scale']: continue  # head still above mask row 0 is fine too, keep
                    strip = im[:, int(x) - 5:int(x) + 6]
                    rows = np.nonzero((strip > T).sum(axis=1) >= 2)[0]
                    if not len(rows): bad.append((fr['tag'], e['lane'], 'none')); continue
                    yb = int(rows.max()); err = (yb - row / 2 - y) / row
                    n += 1; worst = max(worst, abs(err))
                    if abs(err) > 1: bad.append((fr['tag'], e['lane'], round(err, 2)))
                    if e['lane'] in last and yb < last[e['lane']] - 1: up += 1; bad.append((fr['tag'], e['lane'], 'up'))
                    last[e['lane']] = yb
        print(f'  T={T}: samples {n}, worst {worst:.2f} rows, upward moves {up}, flagged {bad}')
