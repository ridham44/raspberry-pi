"""Bake a word list into YOLOE (open-vocabulary detector) so it finds things COCO has no class for, e.g. tiffin boxes.
The text encoder (models/yoloe/mobileclip_blt.ts, 600 MB) is only needed here, once; the saved model runs without it.

    cabin\\.venv\\Scripts\\python.exe cabin\\tools\\make_yoloe_vocab.py lunch
    -> cabin/models/yoloe/yoloe-11s-lunch.pt
"""
import os
import sys
from pathlib import Path

VOCABS = {
    # lunch in the office: Indian steel tiffins and what is eaten from them, plus things on a lunch table
    "lunch": ["tiffin box", "steel lunch box", "lunch box", "plate", "steel plate", "bowl", "cup", "glass",
              "water bottle", "spoon", "food", "roti", "rice", "fruit", "snack", "phone", "laptop"],
    # the office kitchen (9 Dec): the team eats sitting on the floor; the COCO model called the microwave 'tv' and
    # has no stool / bucket / ladder. Lunch words + what stands in the kitchen ('person' so people are not
    # mistaken for objects; the monitor drops that label).
    "kitchen": ["person", "tiffin box", "steel lunch box", "lunch box", "plate", "steel plate", "bowl", "cup", "glass",
                "water bottle", "spoon", "food", "roti", "rice", "fruit", "snack", "phone",
                "microwave oven", "refrigerator", "stool", "plastic chair", "bucket", "ladder", "electric kettle",
                "cardboard box", "sink"],
    # safety notifications (11 Dec, product): smoking and fire on any camera. 'person', 'pen', 'phone' and 'lamp'
    # are decoys so a pen at the mouth or a bright lamp is not called a cigarette or a flame; the monitor only
    # alerts on cigarette / fire / smoke.
    "safety": ["person", "cigarette", "lit cigarette", "pen", "phone", "lighter", "fire", "flame", "smoke", "lamp", "light bulb"],
}

name = sys.argv[1] if len(sys.argv) > 1 else "lunch"
words = VOCABS[name]
ydir = Path(__file__).resolve().parents[1] / "models" / "yoloe"
os.chdir(ydir)                                   # ultralytics looks for mobileclip_blt.ts here
from ultralytics import YOLOE                    # noqa: E402

m = YOLOE("yoloe-11s-seg.pt")
m.set_classes(words, m.get_text_pe(words))
out = ydir / f"yoloe-11s-{name}.pt"
m.save(str(out))
print("saved", out, "classes:", words)
