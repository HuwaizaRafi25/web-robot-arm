#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include "config.h"
#include "servoConfig.h"

// =========================================================================
// 1. KONFIGURASI WI-FI & BROKER MQTT (EMQX CLOUD SERVERLESS - TLS 8883)
// =========================================================================
const char* WIFI_SSID     = "LALA OCIZ";
const char* WIFI_PASS     = "rafihasnahany";

const char* MQTT_HOST     = "w0554b16.ala.eu-central-1.emqxsl.com"; // Ganti dari EMQX Cloud
const int   MQTT_PORT     = 8883;
const char* MQTT_USER     = "arm_uas";
const char* MQTT_PASS     = "AEC2GACOR!";

// Prefix unik kelompok (harus SAMA PERSIS dengan js/config.js di Web)
const char* TOPIC_CMD     = "polman/k6/arm/cmd";
const char* TOPIC_ACK     = "polman/k6/arm/ack";
const char* TOPIC_STATUS  = "polman/k6/arm/status";

// =========================================================================
// 2. KONFIGURASI 4 SERVO SESUAI KALIBRASI FISIK ROBOT ARM SEVEN
// =========================================================================
ServoConfig servos[4] = {
  ServoConfig(4, ServoRot::Normal,  0,  180), // 0: Base     (0-180, naik = ke kiri)
  ServoConfig(5, ServoRot::Normal,  0,   90), // 1: Shoulder (0-90,  naik = naik)
  ServoConfig(6, ServoRot::Reverse, 20, 180), // 2: Elbow    (20-180, naik = naik)
  ServoConfig(7, ServoRot::Reverse, 0,  100)  // 3: Grip     (0-100, 100 = buka, 0 = capit)
};

const float HOME_ANGLES[4] = { 90.0f, 60.0f, 100.0f, 100.0f }; // Base, Shoulder, Elbow, Grip
float curAngles[4]         = { 90.0f, 60.0f, 100.0f, 100.0f };
float tgtAngles[4]         = { 90.0f, 60.0f, 100.0f, 100.0f };

float angularSpeed = 110.0f; // derajat/detik (halus tapi responsif untuk tracking AI)
bool  isEstop      = false;
bool  isAiMode     = true;  // true = Mode AI, false = Mode Manual

// Pin 2 LED Indikator Mode (sesuaikan dengan pin fisik rangkaianmu)
constexpr int PIN_LED_AI     = 10;
constexpr int PIN_LED_MANUAL = 11;

void updateModeLeds() {
  digitalWrite(PIN_LED_AI,     isAiMode ? HIGH : LOW);
  digitalWrite(PIN_LED_MANUAL, isAiMode ? LOW  : HIGH);
}

WiFiClientSecure tlsClient;
PubSubClient mqtt(tlsClient);

unsigned long lastUpdateUs     = 0;
unsigned long lastReconnectMs  = 0;
unsigned long lastTelemetryMs  = 0;

// =========================================================================
// 3. PUBLISH ACK / TELEMETRI KE WEB (UNTUK PENGUKURAN LATENSI UAS)
// =========================================================================
void publishAck(int64_t webTs, uint32_t execUs, const char* stateMsg) {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["b"]       = roundf(curAngles[0] * 10.0f) / 10.0f;
  doc["s"]       = roundf(curAngles[1] * 10.0f) / 10.0f;
  doc["e"]       = roundf(curAngles[2] * 10.0f) / 10.0f;
  doc["g"]       = roundf(curAngles[3] * 10.0f) / 10.0f;
  doc["tb"]      = roundf(tgtAngles[0] * 10.0f) / 10.0f;
  doc["ts_arm"]  = roundf(tgtAngles[1] * 10.0f) / 10.0f;
  doc["te"]      = roundf(tgtAngles[2] * 10.0f) / 10.0f;
  doc["tg"]      = roundf(tgtAngles[3] * 10.0f) / 10.0f;
  doc["ts"]      = webTs;       // Echo timestamp web -> hitung RTT / End-to-End Latency
  doc["exec_us"] = execUs;      // Waktu eksekusi internal ESP32 (mikrodetik)
  doc["estop"]   = isEstop;
  doc["mode"]    = isAiMode ? "ai" : "manual";
  doc["state"]   = stateMsg;

  char out[256];
  serializeJson(doc, out, sizeof(out));
  mqtt.publish(TOPIC_ACK, out);
}

// =========================================================================
// 4. CALLBACK SAAT PERINTAH DARI WEB MASUK VIA MQTT
// =========================================================================
void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  uint32_t tStart = micros();
  if (strcmp(topic, TOPIC_CMD) != 0) return;

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err) {
    Serial.printf("[MQTT] JSON Error: %s\n", err.c_str());
    return;
  }

  int64_t webTs = doc["ts"] | (int64_t)0;
  const char* cmd = doc["cmd"] | "";

  if (strcmp(cmd, "estop") == 0) {
    isEstop = true;
    for (int i = 0; i < 4; ++i) tgtAngles[i] = curAngles[i];
    publishAck(webTs, micros() - tStart, "ESTOP");
    Serial.println("[SAFETY] E-STOP AKTIF!");
    return;
  }

  if (strcmp(cmd, "resume") == 0) {
    isEstop = false;
    publishAck(webTs, micros() - tStart, "RESUMED");
    Serial.println("[SAFETY] E-STOP DIRILIS.");
    return;
  }

  if (strcmp(cmd, "home") == 0) {
    isEstop = false;
    for (int i = 0; i < 4; ++i) tgtAngles[i] = HOME_ANGLES[i];
    publishAck(webTs, micros() - tStart, "HOME");
    return;
  }

  if (strcmp(cmd, "mode_ai") == 0 || strcmp(cmd, "mode_manual") == 0) {
    isAiMode = (strcmp(cmd, "mode_ai") == 0);
    updateModeLeds();
    publishAck(webTs, micros() - tStart, isAiMode ? "MODE_AI" : "MODE_MANUAL");
    Serial.printf("[MODE] Beralih ke %s\n", isAiMode ? "AI" : "MANUAL");
    return;
  }

  if (doc["mode"].is<const char*>()) {
    const char* m = doc["mode"];
    if (strcmp(m, "ai") == 0 || strcmp(m, "manual") == 0) {
      isAiMode = (strcmp(m, "ai") == 0);
      updateModeLeds();
    }
  }

  if (isEstop) {
    publishAck(webTs, micros() - tStart, "LOCKED_ESTOP");
    return;
  }

  if (doc["spd"].is<float>()) {
    angularSpeed = constrain(doc["spd"].as<float>(), 20.0f, 240.0f);
  }
  if (doc["b"].is<float>()) tgtAngles[0] = constrain(doc["b"].as<float>(), (float)servos[0].getMinAngle(), (float)servos[0].getMaxAngle());
  if (doc["s"].is<float>()) tgtAngles[1] = constrain(doc["s"].as<float>(), (float)servos[1].getMinAngle(), (float)servos[1].getMaxAngle());
  if (doc["e"].is<float>()) tgtAngles[2] = constrain(doc["e"].as<float>(), (float)servos[2].getMinAngle(), (float)servos[2].getMaxAngle());
  if (doc["g"].is<float>()) tgtAngles[3] = constrain(doc["g"].as<float>(), (float)servos[3].getMinAngle(), (float)servos[3].getMaxAngle());

  publishAck(webTs, micros() - tStart, "OK");
}

// =========================================================================
// 5. INTERPOLASI GERAK SERVO HALUS (NON-BLOCKING)
// =========================================================================
void updateServos(float dt) {
  if (isEstop) return;
  float maxStep = angularSpeed * dt;
  for (int i = 0; i < 4; ++i) {
    // Gripper dibuat 1.8x lebih sigap saat buka/tutup
    float step = (i == 3) ? (maxStep * 1.8f) : maxStep;
    float diff = tgtAngles[i] - curAngles[i];
    if (fabsf(diff) <= step) {
      curAngles[i] = tgtAngles[i];
    } else {
      curAngles[i] += (diff > 0.0f ? step : -step);
    }
    curAngles[i] = constrain(curAngles[i], (float)servos[i].getMinAngle(), (float)servos[i].getMaxAngle());
    servos[i].write((int)roundf(curAngles[i]));
  }
}

void ensureWiFiAndMqtt() {
  if (WiFi.status() != WL_CONNECTED) {
    if (millis() - lastReconnectMs > 5000) {
      lastReconnectMs = millis();
      Serial.println("[WiFi] Reconnecting...");
      WiFi.reconnect();
    }
    return;
  }
  if (!mqtt.connected() && (millis() - lastReconnectMs > 3000)) {
    lastReconnectMs = millis();
    String clientId = "ESP32S3-ArmK6-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    Serial.printf("[MQTT] Connecting to %s:%d as %s...\n", MQTT_HOST, MQTT_PORT, clientId.c_str());
    // LWT (Last Will): otomatis kirim "offline" jika ESP32 mati/putus mendadak
    if (mqtt.connect(clientId.c_str(), MQTT_USER, MQTT_PASS, TOPIC_STATUS, 1, true, "offline")) {
      Serial.println("[MQTT] CONNECTED!");
      mqtt.publish(TOPIC_STATUS, "online", true);
      mqtt.subscribe(TOPIC_CMD, 0);
      publishAck(0, 0, "BOOT");
    } else {
      Serial.printf("[MQTT] Failed, rc=%d\n", mqtt.state());
    }
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== ESP32-S3 ROBOT ARM SEVEN + MQTT TLS ===");

  // Inisialisasi 2 LED Indikator Mode
  pinMode(PIN_LED_AI, OUTPUT);
  pinMode(PIN_LED_MANUAL, OUTPUT);
  updateModeLeds();

  // Inisialisasi 4 servo langsung pada posisi aman HOME
  for (int i = 0; i < 4; ++i) {
    servos[i].begin((int)HOME_ANGLES[i]);
  }

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false); // Matikan Wi-Fi sleep agar latensi MQTT minimum (<20ms)!
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("[WiFi] Connecting");
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) {
    delay(250);
    Serial.print(".");
  }
  Serial.printf("\n[WiFi] IP: %s\n", WiFi.localIP().toString().c_str());

  tlsClient.setInsecure(); // TLS terenkripsi tanpa perlu hardcode root CA
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(1024);
  mqtt.setKeepAlive(15);
  mqtt.setCallback(onMqttMessage);

  lastUpdateUs = micros();
}

void loop() {
  ensureWiFiAndMqtt();
  mqtt.loop();

  unsigned long nowUs = micros();
  float dt = (nowUs - lastUpdateUs) * 1e-6f;
  if (dt >= 0.01f) { // Update servo stabil di 100 Hz
    if (dt > 0.1f) dt = 0.02f;
    lastUpdateUs = nowUs;
    updateServos(dt);
  }

  // Heartbeat telemetri berkala ke Web setiap 400 ms agar 3D Twin selalu sinkron
  if (mqtt.connected() && millis() - lastTelemetryMs > 400) {
    lastTelemetryMs = millis();
    publishAck(0, 0, isEstop ? "ESTOP" : "SYNC");
  }
}