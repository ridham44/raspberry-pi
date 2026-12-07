"""Which hardware runs the models: NVIDIA GPU (CUDA) if present, else Intel OpenVINO, else plain PyTorch on CPU."""
import importlib.util
import logging
import platform

log = logging.getLogger("device")


def cpu_name():
    try:
        if platform.system() == "Windows":
            import winreg
            k = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
            return winreg.QueryValueEx(k, "ProcessorNameString")[0].strip()
        for ln in open("/proc/cpuinfo", encoding="utf-8"):
            if ln.startswith("model name"):
                return ln.split(":", 1)[1].strip()
    except Exception:
        pass
    return platform.processor() or "CPU"


def detect(requested="auto"):
    """Returns {"backend": pytorch|onnx|openvino, "device": "cuda:0"|"cpu", "label": shown in the UI}."""
    import torch
    cuda = torch.cuda.is_available()
    has_ov = importlib.util.find_spec("openvino") is not None
    has_ort = importlib.util.find_spec("onnxruntime") is not None
    req = (requested or "auto").lower()
    if req == "auto":
        req = "pytorch" if cuda else "openvino" if has_ov else "pytorch"
    if req == "openvino" and not has_ov:
        log.warning("OpenVINO not installed: using PyTorch"); req = "pytorch"
    if req == "onnx" and not has_ort:
        log.warning("onnxruntime not installed: using PyTorch"); req = "pytorch"
    if req == "pytorch" and cuda:
        info = {"backend": "pytorch", "device": "cuda:0", "label": f"GPU: {torch.cuda.get_device_name(0)} (CUDA)"}
    else:
        name = {"pytorch": "PyTorch", "onnx": "ONNX Runtime", "openvino": "OpenVINO"}[req]
        info = {"backend": req, "device": "cpu", "label": f"CPU: {cpu_name()} ({name})"}
    log.info("inference on %s", info["label"])
    return info
