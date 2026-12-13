import numpy as np

from gamepilot.core.depth_regions import relative_regions


def test_regions_use_inverted_median_not_metric_distance():
    depth = np.zeros((100, 100), np.float32)
    depth[40:60, 10:30] = 1
    depth[40:60, 40:60] = 0.5
    regions = relative_regions(depth)
    assert [item['distance'] for item in regions] == [0, 50, 100]
    assert [item['id'] for item in regions] == ['left', 'center', 'right']


def test_regions_ignore_outlier_and_missing_pixels():
    depth = np.ones((20, 20), np.float32)
    depth[8, 2] = 0
    assert relative_regions(depth)[0]['distance'] == 0
    assert all(item['distance'] is None for item in relative_regions(np.full((2, 2), np.nan)))
