// Room temperature + humidity for the office dashboard (pcedge/sensors.yaml, read by the edge app reports).
// Board: DFRobot FireBeetle 2 ESP32-P4 (Wi-Fi through its ESP32-C6), Arduino "esp32" core 3.1+.
// Sensor: DHT11 module  VCC -> 3V3,  DATA -> IO 4,  GND -> GND.
// Library: "DHT sensor library" by Adafruit.
// Wi-Fi must be 2.4 GHz (the C6 has no 5 GHz). Serves http://office-env.local/env
#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <DHT.h>

const char* SSID = "YOUR_2.4GHz_WIFI_NAME";
const char* PASS = "YOUR_WIFI_PASSWORD";

DHT dht(4, DHT11);
WebServer server(80);
float t = NAN, h = NAN;
unsigned long last = 0, lastOk = 0;

void handleEnv() {
  bool ok = !isnan(t) && millis() - lastOk < 60000;     // stale for a minute = report not ok
  String j = String("{\"ok\":") + (ok ? "true" : "false") + ",\"temp_c\":" + (isnan(t) ? "null" : String(t, 1)) +
             ",\"humidity\":" + (isnan(h) ? "null" : String(h, 0)) + ",\"uptime_s\":" + String(millis() / 1000) + "}";
  server.send(200, "application/json", j);
}

void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(SSID, PASS);
  Serial.print("Wi-Fi");
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  Serial.println(WiFi.status() == WL_CONNECTED ? " connected, IP " + WiFi.localIP().toString() : " FAILED");
}

void setup() {
  Serial.begin(115200);
  delay(500);
  dht.begin();
  connectWifi();
  MDNS.begin("office-env");
  server.on("/env", handleEnv);
  server.begin();
}

void loop() {
  server.handleClient();
  if (millis() - last > 5000) {                          // DHT11: at most one reading per second
    last = millis();
    float nt = dht.readTemperature(), nh = dht.readHumidity();
    if (!isnan(nt) && !isnan(nh)) { t = nt; h = nh; lastOk = millis(); }
    Serial.printf("temp %.1f C  humidity %.0f %%  ip %s\n", t, h, WiFi.localIP().toString().c_str());
    if (WiFi.status() != WL_CONNECTED) connectWifi();    // router restart: reconnect by itself
  }
}
