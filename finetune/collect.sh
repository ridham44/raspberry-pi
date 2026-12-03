#!/bin/bash
# one snapshot per NVR camera every 90 s for 60 min (training images)
OUT="$1"; PW="$2"
START=${3:-1}; END=${4:-40}
for round in $(seq $START $END); do
  for ch in $(seq 1 11); do
    curl -s -k -g --digest -u "admin:$PW" -m 10 -o "$OUT/ch$(printf %02d $ch)_r$(printf %02d $round).jpg" "https://192.168.0.200/cgi-bin/snapshot.cgi?channel=$ch"
  done
  sleep 90
done
echo "collected $(ls "$OUT" | wc -l) images"
