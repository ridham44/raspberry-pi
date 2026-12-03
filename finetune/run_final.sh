#!/bin/bash
# Final run (train.py, det then pose), started once the prelim resume has finished its eval.
cd /d/Work24/RASPI2/finetune
until grep -aq "EVAL pose_after" resume_prelim.log; do
  grep -aq Traceback resume_prelim.log && { echo "prelim failed, not starting final run"; exit 1; }
  sleep 60
done
for t in det pose; do
  python train.py D:/Work24/RASPI2/finetune D:/Work24/RASPI2/cabin/models $t > final_$t.log 2>&1 || { echo "final $t failed"; exit 1; }
done
echo "final runs done"
