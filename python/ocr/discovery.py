"""Find persistent score graphics in broadcast margins, excluding clocks."""
import re
import subprocess

from ocr.neural import _parse_score


def candidates(result):
    digits = []
    if result.boxes is None:
        return
    for text, box, confidence in zip(result.txts, result.boxes, result.scores):
        if confidence < 0.65:
            continue
        x, y = box.min(axis=0).tolist()
        right, bottom = box.max(axis=0).tolist()
        h = bottom - y
        text = text.strip()
        if re.fullmatch(r"\d", text):
            digits.append((x, y, right, bottom, text))
        elif not re.search(r"\d\d[:：]\d\d", text):
            score = _parse_score(text, 15, allow_compact=True)
            if score and h > 5 and right - x < 5*h:
                yield (x, y, right, bottom), score

    for left in digits:
        for right in digits:
            h = left[3] - left[1]
            if (0.5*h < right[0]-left[0] < 4*h and abs(left[1]-right[1]) < h*0.4
                    and abs(left[3]-right[3]) < h*0.4):
                yield (left[0], min(left[1], right[1]), right[2], max(left[3], right[3])), (int(left[4]), int(right[4]))


def discover(params, reader):
    import cv2
    import numpy as np
    groups = []
    frames = {}
    for fraction in (0.16, 0.33, 0.48, 0.68, 0.84):
        raw = subprocess.check_output([
            params["ffmpeg_path"], "-v", "error", "-nostdin", "-ss",
            str(params["duration"] * fraction), "-i", params["input_path"],
            "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"
        ], timeout=45)
        if not raw:
            continue
        frame = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        frames[fraction] = frame
        height, width = frame.shape[:2]
        band = height // 5
        margins = np.vstack((frame[:band], frame[-band:]))
        result = reader.engine(margins, use_det=True, use_cls=False)
        for (x, y, r, b), score in list(candidates(result)) or panel_candidates(margins, reader):
            h = b-y
            if y >= band:
                y += height - 2*band
                b += height - 2*band
            cx, cy = (x+r)/2, (y+b)/2
            group = next((g for g in groups if abs(g[0]-cx) < h*.6 and abs(g[1]-cy) < h*.5), None)
            if group is None:
                group = (cx, cy, {})
                groups.append(group)
            group[2][fraction] = (score, x, y, r, b)
    for _, _, hits in sorted(groups, key=lambda g: -len(g[2])):
        values = list(hits.values())
        if len(values) < 2:
            continue
        # Detection may miss a single zero. Verify a proposed region on
        # independent frames with recognition alone before accepting it.
        x, y, r, b = np.median([v[1:] for v in values], axis=0)
        if len(values) == 2:
            for fraction, frame in frames.items():
                if fraction in hits:
                    continue
                patch = frame[round(y):round(b), round(x):round(r)]
                read = reader.engine(patch, use_det=False, use_cls=False)
                if read.txts and read.scores[0] >= 0.8:
                    score = _parse_score(read.txts[0], 15, allow_compact=True)
                    if score:
                        hits[fraction] = (score, x, y, r, b)
            if len(hits) < 3:
                continue
        scores = [hits[f][0] for f in sorted(hits)]
        if any(a > c or b > d for (a,b),(c,d) in zip(scores, scores[1:])):
            continue
        # Match only stable pixels of the graphic. Ignore changing digits,
        # transparent backgrounds and small changes from video compression.
        patches = np.stack([cv2.resize(cv2.cvtColor(frames[f][round(y):round(b), round(x):round(r)],
                            cv2.COLOR_BGR2GRAY), (48, 24), interpolation=cv2.INTER_AREA) for f in hits])
        stable = patches.std(axis=0) < 15
        if stable.mean() > 0.4:
            reader.score_template = (np.median(patches, axis=0), stable)
        reader.score_crops = [(0, 0, 1, 1)]
        return dict(x=x/width, y=y/height, width=(r-x)/width, height=(b-y)/height)
    return None


def panel_candidates(image, reader):
    """Retry high-contrast rectangular graphics when text detection missed digits."""
    import cv2
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    boxes = []
    for mode, threshold in ((cv2.THRESH_BINARY_INV, 40), (cv2.THRESH_BINARY, 215)):
        _, mask = cv2.threshold(gray, threshold, 255, mode)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            x, y, w, h = cv2.boundingRect(contour)
            if (h >= 18 and h <= gray.shape[0] / 3 and 1.2 <= w / h <= 6
                    and cv2.contourArea(contour) > 0.85 * w * h):
                boxes.append((x, y, w, h))
    for x, y, w, h in sorted(boxes, key=lambda box: -box[2] * box[3])[:6]:
        patch = image[y:y+h, x:x+w]
        read = reader.engine(patch, use_det=False, use_cls=False)
        if read.txts and read.scores[0] >= .75:
            text = read.txts[0].strip()
            if re.fullmatch(r"\d\s*[-:|–]\s*\d", text):
                yield (x, y, x+w, y+h), _parse_score(text, 15)
