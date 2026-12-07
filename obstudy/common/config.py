"""Settings: config.yaml with ${NAME} filled in from .env / the environment. Secrets live only in .env."""
import logging
import os
import re
from logging.handlers import RotatingFileHandler
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def load_env():
    try:
        from dotenv import load_dotenv
        load_dotenv(ROOT / ".env")            # obstudy/.env first (optional), then the project .env with all keys
        load_dotenv(ROOT.parent / ".env")
    except ImportError:                       # python-dotenv missing: plain environment variables still work
        pass


def _expand(v):
    if isinstance(v, str):
        return re.sub(r"\$\{(\w+)\}", lambda m: os.environ.get(m.group(1), ""), v)
    if isinstance(v, dict):
        return {k: _expand(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_expand(x) for x in v]
    return v


def load_config(path=None):
    load_env()
    raw = yaml.safe_load(Path(path or ROOT / "config.yaml").read_text(encoding="utf-8"))
    return _expand(raw)


def resolve(p):
    """Paths in config.yaml are relative to the project folder."""
    p = Path(p)
    return p if p.is_absolute() else ROOT / p


def setup_logging(cfg):
    lc = cfg.get("logging", {})
    f = resolve(lc.get("file", "logs/obstudy.log"))
    f.parent.mkdir(parents=True, exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s", "%Y-%m-%d %H:%M:%S")
    root = logging.getLogger()
    root.setLevel(lc.get("level", "INFO"))
    for h in (RotatingFileHandler(f, maxBytes=5_000_000, backupCount=3, encoding="utf-8"), logging.StreamHandler()):
        h.setFormatter(fmt)
        root.addHandler(h)
    for noisy in ("ultralytics", "uvicorn.access"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def redact(url):
    """Hide the password in an RTSP url before it is logged or shown."""
    return re.sub(r"//([^:/@]+):[^@]*@", r"//\1:***@", str(url))
