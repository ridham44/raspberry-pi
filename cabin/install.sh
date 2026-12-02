#!/bin/bash
# Installs the AI libraries for Cabin Monitor into ~/RASPI2/cabin/venv (CPU-only PyTorch, no NVIDIA/CUDA).
cd ~/RASPI2/cabin
[ -d venv ] || python3 -m venv --system-site-packages venv
. venv/bin/activate
pip install -U pip wheel
echo "=== torch (CPU only)"
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu && echo TORCH_OK || echo TORCH_FAIL
echo "=== ultralytics"
pip install ultralytics lap && echo ULTRA_OK || echo ULTRA_FAIL
echo "=== mediapipe"
pip install mediapipe && echo MP_OK || echo MP_FAIL
echo "=== litert"
pip install ai-edge-litert && echo LITERT_OK || { pip install tflite-runtime && echo TFLITE_OK || echo LITERT_FAIL; }
python -c "import ultralytics,torch;print('ultralytics',ultralytics.__version__,'torch',torch.__version__,'cuda',torch.cuda.is_available())"
python -c "import mediapipe as m;print('mediapipe',m.__version__)"
python -c "from ai_edge_litert.interpreter import Interpreter;print('litert ok')" 2>/dev/null || python -c "import tflite_runtime;print('tflite ok')"
du -sh venv
echo INSTALL_DONE
