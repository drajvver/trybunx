import unittest
from types import SimpleNamespace
import numpy as np
from ocr.discovery import candidates


class DiscoveryTests(unittest.TestCase):
    def test_separate_digits_and_clock(self):
        boxes = np.array([[[x, 5], [x + 15, 25]] for x in (10, 35, 100)])
        result = SimpleNamespace(boxes=boxes, txts=['0', '2', '09:13'], scores=[.98]*3)
        self.assertEqual(list(candidates(result)), [((10, 5, 50, 25), (0, 2))])

    def test_ignores_different_rows(self):
        boxes = np.array([[[10, 5], [25, 25]], [[35, 45], [50, 65]]])
        result = SimpleNamespace(boxes=boxes, txts=['1', '2'], scores=[.95]*2)
        self.assertEqual(list(candidates(result)), [])

    def test_discovery_recovers_a_high_contrast_panel_without_text_boxes(self):
        import cv2
        from unittest.mock import patch
        from ocr.discovery import discover

        image = np.full((400, 640, 3), 110, np.uint8)
        image[20:50, 20:110] = 0
        cv2.putText(image, '0-1', (25, 45), cv2.FONT_HERSHEY_SIMPLEX, .7, (255,)*3)
        encoded = cv2.imencode('.png', image)[1].tobytes()

        def engine(_image, use_det, **kwargs):
            if use_det:
                return SimpleNamespace(boxes=None)
            return SimpleNamespace(txts=['0-1'], scores=[.99])

        reader = SimpleNamespace(engine=engine)
        params = dict(ffmpeg_path='ffmpeg', input_path='test.mp4', duration=600)
        with patch('ocr.discovery.subprocess.check_output', return_value=encoded):
            roi = discover(params, reader)
        self.assertAlmostEqual(roi['x'], 20/640)
        self.assertAlmostEqual(roi['width'], 90/640)
