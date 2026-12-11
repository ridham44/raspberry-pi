# Room temperature + humidity for the office dashboard (MicroPython on the FireBeetle 2 ESP32-P4).
# DHT11: VCC -> 3V3, DATA -> IO 4, GND -> GND.  Wi-Fi name/password come from wifi.json on the board
# ({"ssid": "...", "password": "..."}; copied there by pcedge/esp32_env/flash.py, never stored in git).
# Serves {"ok":true,"temp_c":25.0,"humidity":48,...} at http://office-env.local/env (read by the edge app reports).
import json
import time

import dht
import machine
import network
import socket

SENSOR = dht.DHT11(machine.Pin(4))
HOST = "office-env"
state = {"t": None, "h": None, "ok_at": 0, "boot": time.time()}
wlan = network.WLAN(network.STA_IF)


def wifi_cfg():
    try:
        with open("wifi.json") as f:
            return json.load(f)
    except OSError:
        return None


def connect():
    cfg = wifi_cfg()
    if not cfg:
        print("no wifi.json on the board: readings only on USB")
        return False
    try:
        network.hostname(HOST)                 # also the mDNS name: office-env.local
    except Exception:
        pass
    wlan.active(True)
    if not wlan.isconnected():
        wlan.connect(cfg["ssid"], cfg["password"])
        for _ in range(40):
            if wlan.isconnected():
                break
            time.sleep(0.5)
    print("wifi", "connected, ip " + wlan.ifconfig()[0] if wlan.isconnected() else "FAILED")
    return wlan.isconnected()


def read():
    try:
        SENSOR.measure()
        state["t"], state["h"], state["ok_at"] = SENSOR.temperature(), SENSOR.humidity(), time.time()
    except OSError:
        pass                                   # keep the last good value; "ok" turns false after a minute


def body():
    ok = state["t"] is not None and time.time() - state["ok_at"] < 60
    return json.dumps({"ok": ok, "temp_c": state["t"], "humidity": state["h"],
                       "uptime_s": time.time() - state["boot"], "ip": wlan.ifconfig()[0] if wlan.isconnected() else None})


def serve():
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", 80))
    s.listen(4)
    s.settimeout(1)
    return s


def main():
    connect()
    srv = serve()
    last = 0
    while True:
        now = time.time()
        if now - last >= 5:                    # DHT11: at most one reading per second
            last = now
            read()
            print("temp", state["t"], "C  humidity", state["h"], "%  ip",
                  wlan.ifconfig()[0] if wlan.isconnected() else "-")
            if wifi_cfg() and not wlan.isconnected():   # router restart: reconnect by itself
                connect()
        try:
            c, _ = srv.accept()
        except OSError:
            continue
        try:
            c.settimeout(3)
            req = c.recv(512)
            path = req.split(b" ")[1] if b" " in req else b"/"
            if path.startswith(b"/env"):
                c.send(b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\n\r\n")
                c.send(body().encode())
            else:
                c.send(b"HTTP/1.0 404 Not Found\r\n\r\nuse /env")
        except OSError:
            pass
        finally:
            c.close()


main()
