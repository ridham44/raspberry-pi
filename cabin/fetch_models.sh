#!/bin/bash
# Downloads all pre-trained models for Cabin Monitor into ~/RASPI2/cabin/models
cd ~/RASPI2/cabin && mkdir -p models && cd models
get() {  # get <file> <url...>  (tries each URL until one works)
  local f=$1; shift
  [ -s "$f" ] && { echo "have  $f"; return 0; }
  for u in "$@"; do
    curl -fsSL --retry 3 -o "$f.part" "$u" && mv "$f.part" "$f" && { echo "ok    $f  ($(du -h "$f" | cut -f1))"; return 0; }
  done
  rm -f "$f.part"; echo "FAIL  $f"; return 1
}
R=https://github.com/ultralytics/assets/releases/download/v8.3.0
get yolo11n-pose.pt $R/yolo11n-pose.pt
get yolo11n.pt      $R/yolo11n.pt
M=https://storage.googleapis.com/mediapipe-models
get face_landmarker.task    $M/face_landmarker/face_landmarker/float16/1/face_landmarker.task
get gesture_recognizer.task $M/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
get kinetics_600_labels.txt https://raw.githubusercontent.com/tensorflow/models/master/official/projects/movinet/files/kinetics_600_labels.txt
if [ ! -s movinet_a0_stream.tflite ]; then
  get movinet_a0_stream.tflite \
    "https://tfhub.dev/tensorflow/lite-model/movinet/a0/stream/kinetics-600/classification/tflite/float16/2?lite-format=tflite" \
    "https://tfhub.dev/tensorflow/lite-model/movinet/a0/stream/kinetics-600/classification/tflite/float16/1?lite-format=tflite" \
  || { curl -fsSL -o mv.tgz "https://www.kaggle.com/api/v1/models/google/movinet/tfLite/a0-stream-kinetics-600-classification-tflite-float16/2/download" \
       && tar -xzf mv.tgz && f=$(ls *.tflite 2>/dev/null | grep -v movinet_a0_stream | head -1) && [ -n "$f" ] && mv "$f" movinet_a0_stream.tflite \
       && echo "ok    movinet_a0_stream.tflite (kaggle)"; rm -f mv.tgz; }
fi
# sanity: TFLite files start with 'TFL3' at byte 4
[ -s movinet_a0_stream.tflite ] && { head -c 8 movinet_a0_stream.tflite | tail -c 4 | grep -q TFL3 && echo "movinet file OK" || { echo "movinet file INVALID"; rm -f movinet_a0_stream.tflite; }; }
ls -la
