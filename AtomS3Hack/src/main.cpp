#include <Arduino.h>
#include <BLEDevice.h>
#include <M5Unified.h>
#include <Preferences.h>
#include <atomic>
#include <cmath>
#include <limits>

namespace {
constexpr char kFirmwareVersion[] = "v1.0.2";
constexpr char kDeviceName[] = "AtomS3R Compass";
constexpr char kServiceUuid[] = "09f23cbd-8ebe-4784-bb6b-ef88bca10341";
constexpr char kTriggerUuid[] = "09f23cbd-8ebe-4784-bb6b-ef88bca10342";
constexpr uint8_t kTriggerCommand = 0x01;

constexpr int kMotorPin = 2;  // Yellow wire (DIN) on the Grove port.
constexpr int kMotorChannel = 0;
constexpr uint32_t kPulseMs = 200;
constexpr uint32_t kSettleMs = 300;
constexpr uint32_t kBleBadgeMs = 1000;
constexpr uint32_t kHeartbeatIntervalMs = 1000;
constexpr uint32_t kSampleIntervalMs = 40;
constexpr uint32_t kSensorTimeoutMs = 1000;
constexpr float kEnterNorth = 8.0f;
constexpr float kLeaveNorth = 15.0f;
constexpr float kMinCalibrationRadius = 5.0f;
constexpr size_t kMagOffsetStart = 3 * m5::IMU_Class::sensor_index_mag;

enum class MotorState { Idle, Vibrating, Settling };
MotorState motorState = MotorState::Idle;
uint32_t pulseStart = 0;
std::atomic<bool> blePulseRequested{false};
std::atomic<bool> bleWriteReceived{false};
bool bleBadgeVisible = false;
uint32_t lastBleWriteAt = 0;

M5Canvas dial(&M5.Display);

struct Calibration {
  float centerX;
  float centerY;
  float radiusX;
  float radiusY;

  bool valid() const {
    return std::isfinite(centerX) && std::isfinite(centerY) &&
           std::isfinite(radiusX) && std::isfinite(radiusY) &&
           radiusX >= kMinCalibrationRadius && radiusY >= kMinCalibrationRadius;
  }
};

struct CalibrationSweep {
  float minX = std::numeric_limits<float>::infinity();
  float maxX = -std::numeric_limits<float>::infinity();
  float minY = std::numeric_limits<float>::infinity();
  float maxY = -std::numeric_limits<float>::infinity();

  void add(float x, float y) {
    minX = fminf(minX, x);
    maxX = fmaxf(maxX, x);
    minY = fminf(minY, y);
    maxY = fmaxf(maxY, y);
  }

  Calibration getCalibration() const {
    return {(maxX + minX) * 0.5f, (maxY + minY) * 0.5f,
            (maxX - minX) * 0.5f, (maxY - minY) * 0.5f};
  }
};

Calibration calibration{};
CalibrationSweep sweep;
bool calibrating = true;
bool northLatched = false;
bool hasFilteredField = false;
float filteredX = 0.0f;
float filteredY = 0.0f;
uint32_t lastSampleAt = 0;
uint32_t lastMagnetometerAt = 0;
uint32_t lastHeartbeatAt = 0;

class TriggerReceiver : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* characteristic) override {
    bleWriteReceived.store(true);
    const auto value = characteristic->getValue();
    if (value.length() != 1) {
      Serial.printf("[Atom BLE] Ignored write: expected 1 byte, got %u.\n",
                    static_cast<unsigned>(value.length()));
      return;
    }
    const auto command = static_cast<uint8_t>(value[0]);
    if (command != kTriggerCommand) {
      Serial.printf("[Atom BLE] Ignored unknown command 0x%02X.\n",
                    static_cast<unsigned>(command));
      return;
    }
    Serial.println("[Atom BLE] Received rumble command 0x01.");
    if (blePulseRequested.exchange(true)) {
      Serial.println("[Atom BLE] Coalesced with a pending rumble command.");
    }
  }
};

class ConnectionEvents : public BLEServerCallbacks {
  void onConnect(BLEServer*) override {
    Serial.println("[Atom BLE] Central connected.");
  }

  void onDisconnect(BLEServer*, esp_ble_gatts_cb_param_t* event) override {
    Serial.printf("[Atom BLE] Central disconnected (reason 0x%02X). Restarting advertising.\n",
                  static_cast<unsigned>(event->disconnect.reason));
    BLEDevice::startAdvertising();
  }
};

TriggerReceiver triggerReceiver;
ConnectionEvents connectionEvents;

void startBluetooth() {
  BLEDevice::init(kDeviceName);
  auto* server = BLEDevice::createServer();
  server->setCallbacks(&connectionEvents);
  auto* service = server->createService(kServiceUuid);
  auto* trigger = service->createCharacteristic(
      kTriggerUuid, BLECharacteristic::PROPERTY_WRITE);
  trigger->setCallbacks(&triggerReceiver);
  service->start();

  auto* advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(kServiceUuid);
  advertising->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.printf("[Atom BLE] Advertising %s (service %s).\n", kDeviceName, kServiceUuid);
}

void startPulse(uint32_t now) {
  pulseStart = now;
  motorState = MotorState::Vibrating;
  ledcWrite(kMotorChannel, 512);  // 50% duty with 10-bit PWM.
  Serial.printf("[Atom Motor] Rumble started via BLE (GPIO %d, %lu ms).\n",
                kMotorPin, static_cast<unsigned long>(kPulseMs));
}

void updateMotor(uint32_t now) {
  const uint32_t elapsed = now - pulseStart;
  if (motorState == MotorState::Vibrating && elapsed >= kPulseMs) {
    ledcWrite(kMotorChannel, 0);
    motorState = MotorState::Settling;
    Serial.printf("[Atom Motor] Rumble stopped after %lu ms.\n",
                  static_cast<unsigned long>(elapsed));
  }
  if (motorState == MotorState::Settling && elapsed >= kPulseMs + kSettleMs) {
    motorState = MotorState::Idle;
  }
}

void presentDial() {
  dial.fillRect(87, 3, 39, 13, bleBadgeVisible ? TFT_CYAN : TFT_BLACK);
  if (bleBadgeVisible) {
    dial.setTextColor(TFT_BLACK);
    dial.drawString("BLE RX", 106, 9);
  }
  dial.setTextColor(TFT_WHITE);
  dial.drawString(kFirmwareVersion, 64, 119);
  dial.pushSprite(0, 0);
}

void updateBleBadge(uint32_t now) {
  const bool received = bleWriteReceived.exchange(false);
  if (received) {
    lastBleWriteAt = now;
  }
  const bool visible = (received || bleBadgeVisible) && now - lastBleWriteAt < kBleBadgeMs;
  if (visible != bleBadgeVisible) {
    bleBadgeVisible = visible;
    presentDial();
  }
}

void showMessage(const char* line1, const char* line2 = "",
                 const char* line3 = "") {
  dial.fillScreen(TFT_BLACK);
  dial.setTextColor(TFT_WHITE);
  dial.drawString(line1, 64, 46);
  dial.drawString(line2, 64, 64);
  dial.drawString(line3, 64, 82);
  presentDial();
}

void drawNeedle(float northAngle) {
  const float right = sinf(northAngle);
  const float up = cosf(northAngle);
  const int tipX = 64 + lroundf(right * 37);
  const int tipY = 64 - lroundf(up * 37);
  const int tailX = 64 - lroundf(right * 30);
  const int tailY = 64 + lroundf(up * 30);
  const int sideX = lroundf(up * 7);
  const int sideY = lroundf(right * 7);
  const uint16_t northColor = northLatched ? TFT_GREEN : TFT_RED;

  dial.fillScreen(TFT_BLACK);
  dial.drawCircle(64, 64, 46, TFT_DARKGREY);
  dial.drawString("N", 64, 9);
  dial.fillTriangle(tailX, tailY, 64 + sideX, 64 + sideY,
                    64 - sideX, 64 - sideY, TFT_LIGHTGREY);
  dial.fillTriangle(tipX, tipY, 64 + sideX, 64 + sideY,
                    64 - sideX, 64 - sideY, northColor);
  dial.fillCircle(64, 64, 3, TFT_WHITE);
  presentDial();
}

void handleCalibrationButton() {
  if (!calibrating) {
    calibrating = true;
    northLatched = false;
    hasFilteredField = false;
    sweep = {};
    showMessage("Keep flat", "Turn 360 degrees", "Press to save");
    return;
  }

  const Calibration measured = sweep.getCalibration();
  if (!measured.valid()) {
    showMessage("Keep flat", "Keep turning", "Press to save");
    return;
  }

  calibration = measured;
  calibrating = false;
  Preferences settings;
  if (!settings.begin("compass", false) ||
      settings.putBytes("calibration", &calibration, sizeof(calibration)) !=
          sizeof(calibration)) {
    Serial.println("Could not save compass calibration. It will last until reset.");
  }
}

void sampleCompass(uint32_t now) {
  if (!(M5.Imu.update() & m5::IMU_Class::sensor_mask_mag)) {
    if (now - lastMagnetometerAt >= kSensorTimeoutMs) {
      hasFilteredField = false;
      showMessage("No compass data");
    }
    return;
  }

  const auto& data = M5.Imu.getImuData();
  if (!std::isfinite(data.mag.x) || !std::isfinite(data.mag.y)) {
    return;
  }

  lastMagnetometerAt = now;
  const bool flat = hypotf(data.accel.x, data.accel.y) < 0.20f &&
                    fabsf(data.accel.z) > 0.8f;
  if (calibrating) {
    if (flat) {
      sweep.add(data.mag.x, data.mag.y);
    }
    return;
  }
  if (!flat) {
    hasFilteredField = false;
    showMessage("Hold face up", "and flat");
    return;
  }

  const float x = (data.mag.x - calibration.centerX) / calibration.radiusX;
  const float y = (data.mag.y - calibration.centerY) / calibration.radiusY;
  if (hypotf(x, y) < 0.3f) {
    hasFilteredField = false;
    showMessage("Weak compass signal");
    return;
  }
  if (!hasFilteredField) {
    filteredX = x;
    filteredY = y;
    hasFilteredField = true;
  } else {
    filteredX += 0.35f * (x - filteredX);
    filteredY += 0.35f * (y - filteredY);
  }

  const float northAngle = atan2f(filteredX, filteredY);
  const float error = fabsf(northAngle) * RAD_TO_DEG;
  if (error >= kLeaveNorth) {
    northLatched = false;
  }
  if (!northLatched && error <= kEnterNorth) {
    northLatched = true;
  }
  drawNeedle(northAngle);
}
}  // namespace

void setup() {
  pinMode(kMotorPin, OUTPUT);
  digitalWrite(kMotorPin, LOW);
  Serial.begin(115200);

  auto config = M5.config();
  config.fallback_board = m5::board_t::board_M5AtomS3R;
  M5.begin(config);

  // Keep the readings in the same frame as the calibration stored across boots.
  for (size_t axis = 0; axis < 3; ++axis) {
    M5.Imu.setOffsetData(kMagOffsetStart + axis, 0);
  }

  ledcSetup(kMotorChannel, 10000, 10);
  ledcWrite(kMotorChannel, 0);
  ledcAttachPin(kMotorPin, kMotorChannel);

  dial.setColorDepth(16);
  dial.createSprite(128, 128);
  dial.setTextDatum(m5gfx::middle_center);
  dial.fillScreen(TFT_BLACK);

  Preferences settings;
  if (settings.begin("compass", true) &&
      settings.getBytesLength("calibration") == sizeof(calibration)) {
    settings.getBytes("calibration", &calibration, sizeof(calibration));
    calibrating = !calibration.valid();
  }
  if (calibrating) {
    showMessage("Keep flat", "Turn 360 degrees", "Press to save");
  }

  startBluetooth();
  Serial.printf("[Atom BLE] Ready for 0x01 on %s.\n", kTriggerUuid);
  lastMagnetometerAt = millis();
  lastHeartbeatAt = lastMagnetometerAt;
}

void loop() {
  delay(5);
  M5.update();
  const uint32_t now = millis();
  updateMotor(now);

  if (blePulseRequested.exchange(false)) {
    if (motorState == MotorState::Idle) {
      startPulse(now);
    } else {
      const char* state = motorState == MotorState::Vibrating ? "vibrating" : "settling";
      Serial.printf("[Atom Motor] Dropped rumble command while %s.\n", state);
    }
  }
  updateBleBadge(now);
  if (M5.BtnA.wasPressed()) {
    handleCalibrationButton();
  }
  if (now - lastHeartbeatAt >= kHeartbeatIntervalMs) {
    lastHeartbeatAt = now;
    Serial.println('.');
  }
  // The motor can distort the magnetometer readings during and after a pulse.
  if (motorState != MotorState::Idle || now - lastSampleAt < kSampleIntervalMs) {
    return;
  }
  lastSampleAt = now;
  sampleCompass(now);
}
