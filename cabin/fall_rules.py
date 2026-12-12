"""Rules that decide "lying down" and "fell down". Kept apart from cabin_monitor.py so they can be tested on
saved snapshots without loading every model.

Lesson from 12 Dec 2026 (Development camera, 7 false "Person fell down" alerts): a woman SITTING at the very
bottom edge of the picture showed only head and shoulders. The pose model guessed her hip points on the frame
edge, so the shoulder->hip line came out sideways and she was taken as lying. Two rules now prevent that:
  1. a person whose box touches the frame edge is cut off -> never "lying" (legs / hips cannot be seen);
  2. a fall also needs the head to go DOWN: the top of the box must drop by a good part of the person's
     upright height. Leaning or slouching in a chair does not do that; falling does.
"""
import numpy as np

LSHO, RSHO, LHIP, RHIP, LKNE, RKNE, LANK, RANK = 5, 6, 11, 12, 13, 14, 15, 16

EDGE_BOTTOM = 0.03      # box within 3 % of the bottom of the picture = cut off
EDGE_SIDE = 0.015       # ... or within 1.5 % of the left / right side
HIP_CONF = 0.5          # hip points must be this sure to count for "lying"
HEAD_DROP = 0.25        # a fall: box top drops by >= 25 % of the person's upright height


def cut_off(box, frame_wh):
    """True when the person's box touches the bottom or a side of the picture (part of the body is outside)."""
    if not frame_wh:
        return False
    w, h = frame_wh
    x1, _, x2, y2 = box
    return y2 >= h * (1 - EDGE_BOTTOM) or x1 <= w * EDGE_SIDE or x2 >= w * (1 - EDGE_SIDE)


def lying(box, kps, kconf, frame_wh=None, min_conf=0.4):
    """Lying = the torso (shoulders -> hips) is horizontal, or the whole flat body is visible.
    Returns True / False, or None when it cannot be judged (body cut off by the frame edge)."""
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
    pt = lambda i, c=min_conf: kps[i] if kconf[i] >= c else None   # noqa: E731
    sh = [pt(LSHO), pt(RSHO)]
    hp = [pt(LHIP, HIP_CONF), pt(RHIP, HIP_CONF)]
    an = [pt(LANK), pt(RANK)]
    flat = False
    if all(v is not None for v in sh + hp):
        torso = np.mean(sh, 0) - np.mean(hp, 0)
        flat = abs(torso[0]) > abs(torso[1]) * 1.2
    elif bw > bh * 1.6 and all(v is not None for v in an):
        flat = True
    if flat and cut_off(box, frame_wh):
        return None
    return flat


def head_dropped(upright_box, lying_box):
    """A fall moves the head down: the top of the box drops by >= HEAD_DROP of the upright height."""
    if upright_box is None:
        return False
    uh = max(1.0, upright_box[3] - upright_box[1])
    return (lying_box[1] - upright_box[1]) >= HEAD_DROP * uh
