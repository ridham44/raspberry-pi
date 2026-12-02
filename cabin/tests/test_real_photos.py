"""Real-photo regression test (your office photos). Runs the full pipeline: YOLO11n + YOLOE + plate check,
pose, identity and the hand-at-mouth eating check, then compares with what a person sees in the photos.
Run with the project environment:  .venv\Scripts\python tests\test_real_photos.py
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CASES = [  # folder, expected final state, must-have notes in the event log
    ("side_person_eating", "PERSON_AND_FOOD_PRESENT", ["sat down", "started eating"]),
    ("top_plate_snacks", "PERSON_AND_FOOD_PRESENT", ["sat down"]),
]
ok_all = True
for folder, expect, notes in CASES:
    d = HERE / "data" / folder
    cmd = [sys.executable, "-I", str(ROOT / "replay_table.py"), "--images", str(d), "--zone-file", str(d / "zone.json"),
           "--hold", "8", "--yoloe", "--yoloe-model", str(ROOT / "models/yoloe/yoloe-11s-seg.pt"), "--reid", "--eating",
           "--expect", expect]
    p = subprocess.run(cmd, cwd=str(ROOT / "models/yoloe"), capture_output=True, text=True)
    ev = json.loads((ROOT / "models/yoloe" / f"{folder}_events.json").read_text())
    got = " | ".join(n for e in ev for n in e["notes"])
    missing = [n for n in notes if n not in got]
    ok = p.returncode == 0 and not missing
    ok_all &= ok
    final = next((l for l in p.stdout.splitlines() if l.startswith("final state")), p.stderr[-300:])
    print(f"{'PASS' if ok else 'FAIL'}  {folder:<20} expected {expect}  ->  {final.split('   ')[0]}"
          + (f"  missing events: {missing}" if missing else ""))
sys.exit(0 if ok_all else 1)
