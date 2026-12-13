"""Read only a supplied screenshot; crop excludes UI, no user-map discovery."""
import sys

import cv2
import numpy as np

image = cv2.imread(sys.argv[1])
roi = image[33:234, 13:284].copy()
lab = cv2.cvtColor(roi, cv2.COLOR_BGR2LAB).astype(np.float32)
# Broad chromatic mask for measuring the visible warm-colored icon, not production detection.
warm = (lab[:, :, 1] > 122) & (lab[:, :, 2] > 142) & (lab[:, :, 0] > 100)
num, labels, stats, centers = cv2.connectedComponentsWithStats(warm.astype(np.uint8), 8)
for i in range(1, num):
    if stats[i, 4] < 30:
        continue
    ys, xs = np.nonzero(labels == i)
    print('visible warm component', stats[i].tolist(), centers[i].tolist())
    print('Lab percentiles', np.percentile(lab[labels == i], [10, 50, 90], axis=0).tolist())
    for x, y in [(int(centers[i, 0]), int(centers[i, 1])), (130, 110), (135, 112)]:
        color = lab[y, x]
        # Reproduce the original full-Lab distance gate for diagnosis only.
        binary = (np.linalg.norm(lab - color, axis=2) <= 12).astype(np.uint8)
        _, segmented, ss, _ = cv2.connectedComponentsWithStats(binary, 8)
        k = segmented[y, x]
        print('center', x, y, 'Lab', color.tolist(), 'distance12 component area', int(ss[k, 4]) if k else 0, 'visible area', len(xs))
