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
// 2. KONFIGURASI PIN BUZZER & LED INDIKATOR MODE (PIN TERSEDIA: 3, 8..18)
// =========================================================================
constexpr int BUZZER_PIN     = 16; // Passive Buzzer (LEDC PWM)
constexpr int LED_AI_PIN     = 17; // LED Hijau -> Mode AI
constexpr int LED_MANUAL_PIN = 18; // LED Putih -> Mode Manual
constexpr int BUZZER_LEDC_CH = 4;  // Channel 0..3 dipakai 4 servo di servoConfig.cpp

enum ControlMode {
  MODE_MANUAL = 0,
  MODE_AI     = 1
};
ControlMode currentMode = MODE_MANUAL;

// =========================================================================
// 3. KONFIGURASI 4 SERVO SESUAI KALIBRASI FISIK ROBOT ARM SEVEN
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

WiFiClientSecure tlsClient;
PubSubClient mqtt(tlsClient);

unsigned long lastUpdateUs     = 0;
unsigned long lastReconnectMs  = 0;
unsigned long lastTelemetryMs  = 0;

// =========================================================================
// 4. SISTEM BUZZER NON-BLOCKING & INDIKATOR LED MODE
// =========================================================================
constexpr float GRIP_CLOSED_THRESHOLD = 15.0f; // <= 15 derajat dianggap grip tertutup

struct NoteStep {
  uint16_t freq;
  uint16_t durationMs;
};

// Nada Mario Bros singkat saat pindah ke mode HOME (oktaf tinggi agar resonansi buzzer maksimal)
const NoteStep HOME_MELODY[] = {
  { 2637, 130 }, {    0,  30 }, // E7
  { 2637, 130 }, {    0, 140 }, // E7
  { 2637, 130 }, {    0, 140 }, // E7
  { 2093, 130 }, {    0,  30 }, // C7
  { 2637, 130 }, {    0, 140 }, // E7
  { 3136, 200 }, {    0, 280 }, // G7
  { 1568, 200 }, {    0,  80 }  // G6
};

// Bunyi singkat saat grip mulai membuka (nada naik, frekuensi resonansi keras)
const NoteStep GRIP_OPEN_SFX[] = {
  { 1760, 60 }, { 2960, 85 }
};

// Bunyi singkat saat grip hendak menutup (nada turun, frekuensi resonansi keras)
const NoteStep GRIP_CLOSE_SFX[] = {
  { 2637, 60 }, { 1480, 85 }
};

const NoteStep* activeMelody    = nullptr;
size_t          activeMelodyLen = 0;
size_t          activeNoteIdx   = 0;
unsigned long   noteStartMs     = 0;
bool            isHomeMelody    = false;

enum GripMoveState {
  GRIP_IDLE = 0,
  GRIP_OPENING = 1,
  GRIP_CLOSING = 2
};
GripMoveState prevGripMoveState = GRIP_IDLE;
unsigned long lastGripSfxMs     = 0;

// State untuk bunyi "tit tit tit tit..." saat grip tertutup
bool          closedBeepOn      = false;
unsigned long lastClosedBeepMs  = 0;

void buzzerWriteTone(uint16_t freq) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0))
  ledcWriteTone(BUZZER_PIN, freq);
#else
  ledcWriteTone(BUZZER_LEDC_CH, freq);
#endif
}

void startMelody(const NoteStep* melody, size_t len, bool highPriority) {
  if (isHomeMelody && !highPriority) return; // Jangan timpa nada HOME yang sedang berjalan
  activeMelody    = melody;
  activeMelodyLen = len;
  activeNoteIdx   = 0;
  noteStartMs     = millis();
  isHomeMelody    = highPriority;
  closedBeepOn    = false;
  buzzerWriteTone(activeMelody[0].freq);
}

void updateBuzzer() {
  unsigned long now = millis();

  // Prioritas 1: Jalankan melodi / efek suara singkat yang sedang aktif
  if (activeMelody != nullptr) {
    if (now - noteStartMs >= activeMelody[activeNoteIdx].durationMs) {
      activeNoteIdx++;
      if (activeNoteIdx >= activeMelodyLen) {
        activeMelody = nullptr;
        isHomeMelody = false;
        buzzerWriteTone(0);
      } else {
        noteStartMs = now;
        buzzerWriteTone(activeMelody[activeNoteIdx].freq);
      }
    }
    return;
  }

  // Prioritas 2: Bunyi "tit tit tit tit..." berulang saat grip tertutup penuh
  bool gripClosed = (curAngles[3] <= GRIP_CLOSED_THRESHOLD) && (tgtAngles[3] <= GRIP_CLOSED_THRESHOLD);
  if (gripClosed && !isEstop) {
    unsigned long interval = closedBeepOn ? 110UL : 200UL; // 110ms bunyi, 200ms jeda
    if (now - lastClosedBeepMs >= interval) {
      lastClosedBeepMs = now;
      closedBeepOn = !closedBeepOn;
      buzzerWriteTone(closedBeepOn ? 2700 : 0);
    }
  } else if (closedBeepOn) {
    closedBeepOn = false;
    buzzerWriteTone(0);
  }
}

void updateModeLeds() {
  digitalWrite(LED_AI_PIN,     (currentMode == MODE_AI)     ? HIGH : LOW);
  digitalWrite(LED_MANUAL_PIN, (currentMode == MODE_MANUAL) ? HIGH : LOW);
}

void setControlMode(ControlMode mode) {
  if (currentMode != mode) {
    currentMode = mode;
    updateModeLeds();
    Serial.printf("[MODE] Berubah ke %s\n", (currentMode == MODE_AI) ? "AI (LED Hijau)" : "MANUAL (LED Putih)");
  }
}

// =========================================================================
// 5. PUBLISH ACK / TELEMETRI KE WEB (UNTUK PENGUKURAN LATENSI UAS)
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
  doc["mode"]    = (currentMode == MODE_AI) ? "ai" : "manual";
  doc["state"]   = stateMsg;

  char out[256];
  serializeJson(doc, out, sizeof(out));
  mqtt.publish(TOPIC_ACK, out);
}

// =========================================================================
// 6. CALLBACK SAAT PERINTAH DARI WEB MASUK VIA MQTT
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

  // Update indikator LED mode jika payload menyertakan field "mode" ("ai" / "manual")
  if (doc["mode"].is<const char*>()) {
    const char* modeStr = doc["mode"];
    if (strcasecmp(modeStr, "ai") == 0) {
      setControlMode(MODE_AI);
    } else if (strcasecmp(modeStr, "manual") == 0) {
      setControlMode(MODE_MANUAL);
    }
  }

  if (strcasecmp(cmd, "ai") == 0) {
    setControlMode(MODE_AI);
    publishAck(webTs, micros() - tStart, "MODE_AI");
    return;
  }

  if (strcasecmp(cmd, "manual") == 0) {
    setControlMode(MODE_MANUAL);
    publishAck(webTs, micros() - tStart, "MODE_MANUAL");
    return;
  }

  if (strcasecmp(cmd, "mode") == 0) {
    publishAck(webTs, micros() - tStart, (currentMode == MODE_AI) ? "MODE_AI" : "MODE_MANUAL");
    return;
  }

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
    startMelody(HOME_MELODY, sizeof(HOME_MELODY) / sizeof(HOME_MELODY[0]), true);
    publishAck(webTs, micros() - tStart, "HOME");
    return;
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
// 7. INTERPOLASI GERAK SERVO HALUS (NON-BLOCKING)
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

  // Deteksi arah gerak gripper untuk bunyi singkat saat membuka / hendak menutup
  float gripDiff = tgtAngles[3] - curAngles[3];
  GripMoveState gripState = GRIP_IDLE;
  if (gripDiff > 2.0f) {
    gripState = GRIP_OPENING;
  } else if (gripDiff < -2.0f) {
    gripState = GRIP_CLOSING;
  }

  if (gripState != prevGripMoveState) {
    unsigned long now = millis();
    if (gripState == GRIP_OPENING && (now - lastGripSfxMs > 250)) {
      lastGripSfxMs = now;
      startMelody(GRIP_OPEN_SFX, sizeof(GRIP_OPEN_SFX) / sizeof(GRIP_OPEN_SFX[0]), false);
    } else if (gripState == GRIP_CLOSING && (now - lastGripSfxMs > 250)) {
      lastGripSfxMs = now;
      startMelody(GRIP_CLOSE_SFX, sizeof(GRIP_CLOSE_SFX) / sizeof(GRIP_CLOSE_SFX[0]), false);
    }
    prevGripMoveState = gripState;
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

  // Inisialisasi LED indikator mode (default: Manual -> LED Putih menyala)
  pinMode(LED_AI_PIN, OUTPUT);
  pinMode(LED_MANUAL_PIN, OUTPUT);
  updateModeLeds();

  // Inisialisasi Buzzer pada channel LEDC terpisah dari 4 servo
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0))
  ledcAttach(BUZZER_PIN, 2000, 8);
#else
  ledcSetup(BUZZER_LEDC_CH, 2000, 8);
  ledcAttachPin(BUZZER_PIN, BUZZER_LEDC_CH);
#endif
  buzzerWriteTone(0);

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
  updateBuzzer();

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
