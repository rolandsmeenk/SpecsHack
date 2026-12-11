#include <Arduino.h>
#include <BLE2902.h>
#include <BLEDevice.h>
#include <BLESecurity.h>
#include <M5Unified.h>
#include <Preferences.h>
#include <WiFi.h>
#include <atomic>
#include <esp_http_server.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>

namespace {
constexpr char kFirmwareVersion[] = "v1.0.18";
constexpr char kDeviceName[] = "AtomS3R Compass";
constexpr char kServiceUuid[] = "09f23cbd-8ebe-4784-bb6b-ef88bca10341";
constexpr char kTriggerUuid[] = "09f23cbd-8ebe-4784-bb6b-ef88bca10342";
constexpr uint8_t kTriggerCommand = 0x01;

constexpr int kMotorPin = 2;  // Yellow wire (DIN) on the Grove port.
constexpr int kMotorChannel = 0;
constexpr uint32_t kMaxMotorDuty = 1023;
constexpr uint8_t kDefaultIntensity = 50;
constexpr uint32_t kBleBadgeMs = 1000;
constexpr uint32_t kWifiJoinWarningMs = 15000;
constexpr int kAdvertisingPending = -1;

struct WifiCredentials {
  char ssid[33];
  char password[65];
};

enum class SerialInput { Command, WifiSsid, WifiPassword };

struct RumbleStep {
  uint16_t durationMs;
  uint8_t strength;
};

struct RumblePattern {
  const char* name;
  const RumbleStep* steps;
  uint8_t stepCount;
  bool interpolate;
};

// Keep this order in sync with the BLE mode byte in AtomRumbleController.ts.
constexpr RumbleStep kPulseSteps[] = {{200, 100}};
constexpr RumbleStep kDoubleSteps[] = {{100, 100}, {100, 0}, {100, 100}};
constexpr RumbleStep kRampSteps[] = {{80, 25}, {80, 50}, {80, 75}, {140, 100}};
constexpr RumbleStep kHeartbeatSteps[] = {{80, 100}, {70, 0}, {120, 60}};
// Match the rise, opening impact, sustained buzz and fade of portalOpeningSound.wav.
constexpr RumbleStep kPortalSteps[] = {
    {80, 0}, {90, 30}, {90, 78}, {65, 100}, {125, 67}, {700, 58},
    {1400, 54}, {750, 48}, {250, 30}, {250, 18}, {450, 7}, {450, 0}};
constexpr RumblePattern kPatterns[] = {
    {"pulse", kPulseSteps, 1, false}, {"double", kDoubleSteps, 3, false},
    {"ramp", kRampSteps, 4, false}, {"heartbeat", kHeartbeatSteps, 3, false},
    {"portal", kPortalSteps, sizeof(kPortalSteps) / sizeof(kPortalSteps[0]), true}};
constexpr size_t kPatternCount = sizeof(kPatterns) / sizeof(kPatterns[0]);

struct RumbleRequest {
  uint8_t intensity = kDefaultIntensity;
  uint8_t mode = 0;
  const char* source = nullptr;
};

struct HeartbeatCommand {
  uint8_t intensity = 0;
  uint16_t intervalMs = 800;
  uint16_t leaseMs = 0;
  uint32_t receivedAt = 0;
  uint32_t timingRequest = 0;
};

struct HeartbeatTiming {
  uint32_t requestId;
  uint16_t intervalMs;
  uint16_t phaseMs;
};

StaticQueue_t rumbleQueueState;
alignas(RumbleRequest) uint8_t rumbleQueueStorage[sizeof(RumbleRequest)];
QueueHandle_t rumbleQueue = nullptr;
StaticQueue_t heartbeatQueueState;
alignas(HeartbeatCommand) uint8_t heartbeatQueueStorage[sizeof(HeartbeatCommand)];
QueueHandle_t heartbeatQueue = nullptr;
StaticQueue_t heartbeatTimingQueueState;
alignas(HeartbeatTiming) uint8_t heartbeatTimingQueueStorage[sizeof(HeartbeatTiming)];
QueueHandle_t heartbeatTimingQueue = nullptr;
uint32_t nextHeartbeatTimingRequest = 0;
HeartbeatCommand heartbeat;
uint32_t heartbeatCycleStart = 0;
std::atomic<bool> rumbleBusy{false};
std::atomic<bool> rumbleEnabled{true};
const RumblePattern* activePattern = nullptr;
uint32_t rumbleStart = 0;
uint32_t stepEndMs = 0;
uint8_t activeStep = 0;
uint8_t activeIntensity = 0;
std::atomic<bool> bleWriteReceived{false};
std::atomic<bool> centralConnected{false};
std::atomic<bool> pairNextConnection{false};
std::atomic<uint16_t> triggerHandle{0};
std::atomic<int> advertisingStartStatus{kAdvertisingPending};
bool bleBadgeVisible = false;
bool pairingShown = false;
uint32_t lastBleWriteAt = 0;
httpd_handle_t rumbleServer = nullptr;
bool wifiConfigured = false;
bool wifiConnected = false;
bool wifiJoinWarningPrinted = false;
uint32_t wifiJoinStartedAt = 0;
SerialInput serialInput = SerialInput::Command;
WifiCredentials pendingWifi{};
char serialLine[65]{};
size_t serialLineLength = 0;
bool serialLineTooLong = false;
bool skipLineFeed = false;

M5Canvas screen(&M5.Display);

bool queueRumble(const RumbleRequest& request) {
  if (!rumbleEnabled.load() || rumbleBusy.exchange(true)) {
    return false;
  }
  if (xQueueSend(rumbleQueue, &request, 0) == pdTRUE) {
    return true;
  }
  rumbleBusy.store(false);
  return false;
}

class TriggerReceiver : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* characteristic) override {
    bleWriteReceived.store(true);
    const auto value = characteristic->getValue();
    if (value.length() != 1 && value.length() != 3) {
      Serial.printf("[Atom BLE] Ignored write: expected 1 or 3 bytes, got %u.\n",
                    static_cast<unsigned>(value.length()));
      return;
    }
    const auto command = static_cast<uint8_t>(value[0]);
    if (command != kTriggerCommand) {
      Serial.printf("[Atom BLE] Ignored unknown command 0x%02X.\n",
                    static_cast<unsigned>(command));
      return;
    }
    RumbleRequest request;
    request.source = "BLE";
    if (value.length() == 3) {
      request.intensity = static_cast<uint8_t>(value[1]);
      request.mode = static_cast<uint8_t>(value[2]);
      if (request.intensity > 100 || request.mode >= kPatternCount) {
        Serial.println("[Atom BLE] Ignored write: intensity or mode out of range.");
        return;
      }
    }
    Serial.println("[Atom BLE] Received rumble command 0x01.");
    if (!queueRumble(request)) {
      Serial.println(rumbleEnabled.load()
                         ? "[Atom BLE] Ignored rumble command because a pattern is already queued or playing."
                         : "[Atom BLE] Ignored rumble command while rumble is off.");
    }
  }
};

class ConnectionEvents : public BLEServerCallbacks {
  void onConnect(BLEServer*, esp_ble_gatts_cb_param_t* event) override {
    centralConnected.store(true);
    Serial.printf("[Atom BLE] t=%lums Central connected (connection %u).\n",
                  millis(), static_cast<unsigned>(event->connect.conn_id));
    if (pairNextConnection.exchange(false)) {
      Serial.println("[Atom BLE] Requesting pairing and bonding from the central.");
      const esp_err_t result = esp_ble_set_encryption(event->connect.remote_bda, ESP_BLE_SEC_ENCRYPT);
      if (result != ESP_OK) {
        Serial.printf("[Atom BLE] Could not request pairing: %s.\n", esp_err_to_name(result));
      }
    }
  }

  void onMtuChanged(BLEServer*, esp_ble_gatts_cb_param_t* event) override {
    Serial.printf("[Atom BLE] t=%lums MTU changed (connection %u, %u bytes).\n",
                  millis(), static_cast<unsigned>(event->mtu.conn_id),
                  static_cast<unsigned>(event->mtu.mtu));
  }

  void onDisconnect(BLEServer*, esp_ble_gatts_cb_param_t* event) override {
    advertisingStartStatus.store(kAdvertisingPending);
    centralConnected.store(false);
    Serial.printf("[Atom BLE] t=%lums Central disconnected (connection %u, reason 0x%02X). Restarting advertising.\n",
                  millis(), static_cast<unsigned>(event->disconnect.conn_id),
                  static_cast<unsigned>(event->disconnect.reason));
    BLEDevice::startAdvertising();
  }
};

class PairingEvents : public BLESecurityCallbacks {
  uint32_t onPassKeyRequest() override { return 0; }
  void onPassKeyNotify(uint32_t) override {}
  bool onConfirmPIN(uint32_t) override { return false; }
  bool onSecurityRequest() override { return true; }

  void onAuthenticationComplete(esp_ble_auth_cmpl_t result) override {
    if (!result.success) {
      Serial.printf("[Atom BLE] Pairing failed (reason 0x%02X).\n", static_cast<unsigned>(result.fail_reason));
      return;
    }
    Serial.printf("[Atom BLE] Link secured. Bonding negotiated: %s.\n",
                  (result.auth_mode & ESP_LE_AUTH_BOND) ? "yes" : "no");
  }
};

TriggerReceiver triggerReceiver;
ConnectionEvents connectionEvents;
BLESecurity pairingSecurity;
PairingEvents pairingEvents;

void logAdvertisingStatus(const char* operation, esp_bt_status_t status) {
  Serial.printf("[Atom BLE] t=%lums %s status=0x%02X.\n",
                millis(), operation, static_cast<unsigned>(status));
}

void onGapEvent(esp_gap_ble_cb_event_t event, esp_ble_gap_cb_param_t* param) {
  switch (event) {
    case ESP_GAP_BLE_ADV_DATA_RAW_SET_COMPLETE_EVT:
      logAdvertisingStatus("Advertisement data configured", param->adv_data_raw_cmpl.status);
      break;
    case ESP_GAP_BLE_SCAN_RSP_DATA_RAW_SET_COMPLETE_EVT:
      logAdvertisingStatus("Scan response configured", param->scan_rsp_data_raw_cmpl.status);
      break;
    case ESP_GAP_BLE_ADV_START_COMPLETE_EVT:
      advertisingStartStatus.store(param->adv_start_cmpl.status);
      logAdvertisingStatus("Advertising start", param->adv_start_cmpl.status);
      break;
    default:
      break;
  }
}

void onGattServerEvent(esp_gatts_cb_event_t event, esp_gatt_if_t, esp_ble_gatts_cb_param_t* param) {
  const uint16_t handle = triggerHandle.load();
  if (event == ESP_GATTS_READ_EVT && param->read.handle == handle) {
    Serial.printf("[Atom BLE] t=%lums GATT read at rumble characteristic (connection %u).\n",
                  millis(), static_cast<unsigned>(param->read.conn_id));
  } else if (event == ESP_GATTS_WRITE_EVT && param->write.handle == handle) {
    Serial.printf("[Atom BLE] t=%lums GATT write at rumble characteristic (%u bytes, %s response).\n",
                  millis(), static_cast<unsigned>(param->write.len),
                  param->write.need_rsp ? "with" : "without");
  }
}

void printBleStatus() {
  Serial.printf("[Atom] Firmware %s, uptime %lu ms.\n", kFirmwareVersion, millis());
  Serial.printf("[Atom BLE] %s (%s), central %s.\n", kDeviceName,
                BLEDevice::getAddress().toString().c_str(), centralConnected.load() ? "connected" : "disconnected");
  const int status = advertisingStartStatus.load();
  if (status == kAdvertisingPending) {
    Serial.println("[Atom BLE] Waiting for the advertising start result.");
  } else {
    logAdvertisingStatus("Last advertising start", static_cast<esp_bt_status_t>(status));
  }
  Serial.printf("[Atom BLE] Bonded peers: %d. Pair request on next connection: %s.\n",
                esp_ble_get_bond_device_num(), pairNextConnection.load() ? "armed" : "off");
}

void startBluetooth() {
  BLEDevice::init(kDeviceName);
  BLEDevice::setCustomGapHandler(onGapEvent);
  BLEDevice::setSecurityCallbacks(&pairingEvents);
  pairingSecurity.setAuthenticationMode(ESP_LE_AUTH_REQ_SC_BOND);
  pairingSecurity.setCapability(ESP_IO_CAP_NONE);
  pairingSecurity.setInitEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
  pairingSecurity.setRespEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
  auto* server = BLEDevice::createServer();
  server->setCallbacks(&connectionEvents);
  auto* service = server->createService(kServiceUuid);
  auto* trigger = service->createCharacteristic(
      kTriggerUuid, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_WRITE |
                        BLECharacteristic::PROPERTY_WRITE_NR | BLECharacteristic::PROPERTY_NOTIFY);
  uint8_t initialValue = 0;
  trigger->setValue(&initialValue, sizeof(initialValue));
  trigger->addDescriptor(new BLE2902());
  trigger->setCallbacks(&triggerReceiver);
  service->start();
  triggerHandle.store(trigger->getHandle());
  BLEDevice::setCustomGattsHandler(onGattServerEvent);
  Serial.printf("[Atom BLE] t=%lums GATT service %s, write characteristic %s.\n",
                millis(), kServiceUuid, kTriggerUuid);

  auto* advertising = BLEDevice::getAdvertising();
  // Keep the 128-bit service in the main packet and the name in the scan response.
  BLEAdvertisementData advertisement;
  advertisement.setFlags(ESP_BLE_ADV_FLAG_GEN_DISC | ESP_BLE_ADV_FLAG_BREDR_NOT_SPT);
  advertisement.setCompleteServices(BLEUUID(kServiceUuid));
  BLEAdvertisementData scanResponse;
  scanResponse.setName(kDeviceName);
  advertising->setAdvertisementData(advertisement);
  advertising->setScanResponseData(scanResponse);
  advertising->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.printf("[Atom BLE] t=%lums Requested advertising as %s.\n", millis(), kDeviceName);
}

esp_err_t handleHealth(httpd_req_t* request) {
  return httpd_resp_sendstr(request, "AtomS3R rumble server ready\n");
}

esp_err_t sendRumbleDisabled(httpd_req_t* request) {
  httpd_resp_set_hdr(request, "Cache-Control", "no-store");
  httpd_resp_set_status(request, "423 Locked");
  return httpd_resp_sendstr(request, "Rumble is off\n");
}

esp_err_t queueWifiPulse(httpd_req_t* request, bool requirePulseCommand) {
  char query[80]{};
  if (httpd_req_get_url_query_len(request) > 0 &&
      httpd_req_get_url_query_str(request, query, sizeof(query)) != ESP_OK) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Rumble query is too long");
  }
  char pulse[sizeof("1")];
  if (requirePulseCommand &&
      (httpd_query_key_value(query, "pulse", pulse, sizeof(pulse)) != ESP_OK || strcmp(pulse, "1") != 0)) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Expected the pulse=1 query");
  }

  RumbleRequest rumble;
  rumble.source = "Wi-Fi";
  char intensity[sizeof("100")];
  const esp_err_t intensityResult = httpd_query_key_value(query, "intensity", intensity, sizeof(intensity));
  if (intensityResult != ESP_ERR_NOT_FOUND) {
    if (intensityResult != ESP_OK || !intensity[0] || intensity[strspn(intensity, "0123456789")] != '\0' ||
        atoi(intensity) > 100) {
      return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Intensity must be an integer from 0 to 100");
    }
    rumble.intensity = static_cast<uint8_t>(atoi(intensity));
  }

  char mode[sizeof("heartbeat")];
  const esp_err_t modeResult = httpd_query_key_value(query, "mode", mode, sizeof(mode));
  if (modeResult != ESP_ERR_NOT_FOUND) {
    if (modeResult == ESP_OK) {
      while (rumble.mode < kPatternCount && strcmp(mode, kPatterns[rumble.mode].name) != 0) {
        ++rumble.mode;
      }
    }
    if (modeResult != ESP_OK || rumble.mode == kPatternCount) {
      return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Mode must be pulse, double, ramp, heartbeat, or portal");
    }
  }

  httpd_resp_set_hdr(request, "Cache-Control", "no-store");
  if (!queueRumble(rumble)) {
    if (!rumbleEnabled.load()) {
      return sendRumbleDisabled(request);
    }
    httpd_resp_set_status(request, "409 Conflict");
    return httpd_resp_sendstr(request, "Rumble already queued or playing\n");
  }
  httpd_resp_set_status(request, "202 Accepted");
  return httpd_resp_sendstr(request, "Rumble queued\n");
}

esp_err_t handleWifiPulse(httpd_req_t* request) {
  if (request->content_len != 0) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Send an empty POST");
  }
  return queueWifiPulse(request, false);
}

esp_err_t handleSpecsWifiPulse(httpd_req_t* request) {
  // Specs can reach the server with GET, but POST was rejected during testing.
  return queueWifiPulse(request, true);
}

bool unsignedQuery(const char* query, const char* key, int& value, bool optional = false) {
  char text[6]{};
  const esp_err_t result = httpd_query_key_value(query, key, text, sizeof(text));
  if (result == ESP_ERR_NOT_FOUND) {
    return optional;
  }
  if (result != ESP_OK || !text[0] || text[strspn(text, "0123456789")] != '\0') {
    return false;
  }
  value = atoi(text);
  return true;
}

esp_err_t handleHeartbeat(httpd_req_t* request) {
  char query[96]{};
  if (httpd_req_get_url_query_str(request, query, sizeof(query)) != ESP_OK) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Expected a heartbeat query");
  }
  HeartbeatCommand command;
  int intensity = 0;
  int intervalMs = command.intervalMs;
  int leaseMs = 0;
  if (!unsignedQuery(query, "intensity", intensity) || intensity > 100) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Intensity must be an integer from 0 to 100");
  }
  if (!unsignedQuery(query, "intervalMs", intervalMs, intensity == 0) || intervalMs < 300 || intervalMs > 4000) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "intervalMs must be an integer from 300 to 4000");
  }
  if (!unsignedQuery(query, "leaseMs", leaseMs, true) || leaseMs > 10000) {
    return httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "leaseMs must be an integer from 0 to 10000");
  }
  if (intensity > 0 && !rumbleEnabled.load()) {
    return sendRumbleDisabled(request);
  }
  command.intensity = static_cast<uint8_t>(intensity);
  command.intervalMs = static_cast<uint16_t>(intervalMs);
  command.leaseMs = static_cast<uint16_t>(leaseMs);
  char sync[2]{};
  if (intensity > 0 && httpd_query_key_value(query, "sync", sync, sizeof(sync)) == ESP_OK && sync[0] == '1') {
    if (++nextHeartbeatTimingRequest == 0) {
      ++nextHeartbeatTimingRequest;
    }
    command.timingRequest = nextHeartbeatTimingRequest;
    xQueueReset(heartbeatTimingQueue);
  }
  command.receivedAt = millis();
  xQueueOverwrite(heartbeatQueue, &command);
  httpd_resp_set_hdr(request, "Cache-Control", "no-store");
  char intervalHeader[8];
  char phaseHeader[8];
  HeartbeatTiming timing{};
  if (command.timingRequest && xQueueReceive(heartbeatTimingQueue, &timing, pdMS_TO_TICKS(45)) == pdTRUE &&
      timing.requestId == command.timingRequest && timing.intervalMs > 0) {
    snprintf(intervalHeader, sizeof(intervalHeader), "%u", static_cast<unsigned>(timing.intervalMs));
    snprintf(phaseHeader, sizeof(phaseHeader), "%u", static_cast<unsigned>(timing.phaseMs));
    httpd_resp_set_hdr(request, "X-Atom-Beat-Interval-Ms", intervalHeader);
    httpd_resp_set_hdr(request, "X-Atom-Beat-Phase-Ms", phaseHeader);
  }
  return httpd_resp_sendstr(request, "Heartbeat updated\n");
}

void startRumbleServer() {
  httpd_config_t config = HTTPD_DEFAULT_CONFIG();
  config.lru_purge_enable = true;
  const httpd_uri_t health = {"/health", HTTP_GET, handleHealth, nullptr};
  const httpd_uri_t rumble = {"/rumble", HTTP_POST, handleWifiPulse, nullptr};
  const httpd_uri_t specsRumble = {"/specs-rumble", HTTP_GET, handleSpecsWifiPulse, nullptr};
  const httpd_uri_t specsHeartbeat = {"/specs-heartbeat", HTTP_GET, handleHeartbeat, nullptr};
  esp_err_t result = httpd_start(&rumbleServer, &config);
  if (result == ESP_OK) {
    result = httpd_register_uri_handler(rumbleServer, &health);
  }
  if (result == ESP_OK) {
    result = httpd_register_uri_handler(rumbleServer, &rumble);
  }
  if (result == ESP_OK) {
    result = httpd_register_uri_handler(rumbleServer, &specsRumble);
  }
  if (result == ESP_OK) {
    result = httpd_register_uri_handler(rumbleServer, &specsHeartbeat);
  }
  if (result != ESP_OK) {
    if (rumbleServer) {
      httpd_stop(rumbleServer);
      rumbleServer = nullptr;
    }
    Serial.printf("[Atom Wi-Fi] HTTP server failed: %s.\n", esp_err_to_name(result));
  }
}

void printWifiStatus() {
  if (!wifiConfigured) {
    Serial.println("[Atom Wi-Fi] No network saved. Enter wifi to set one up.");
  } else if (WiFi.status() != WL_CONNECTED) {
    Serial.printf("[Atom Wi-Fi] Waiting for a connection (Wi-Fi status %d).\n", WiFi.status());
  } else if (rumbleServer) {
    Serial.printf("[Atom Wi-Fi] Rumble server ready at http://%s (GET /health, GET /specs-heartbeat, POST /rumble).\n",
                  WiFi.localIP().toString().c_str());
  } else {
    Serial.println("[Atom Wi-Fi] Connected, but the HTTP server is unavailable.");
  }
}

void beginWifi(const WifiCredentials& credentials) {
  wifiConfigured = true;
  wifiConnected = false;
  wifiJoinWarningPrinted = false;
  wifiJoinStartedAt = millis();
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  Serial.println("[Atom Wi-Fi] Joining the saved 2.4 GHz network.");
  WiFi.begin(credentials.ssid, credentials.password[0] ? credentials.password : nullptr);
}

void startSavedWifi() {
  Preferences settings;
  WifiCredentials credentials{};
  if (settings.begin("rumble-wifi", true) &&
      settings.getBytesLength("network") == sizeof(credentials) &&
      settings.getBytes("network", &credentials, sizeof(credentials)) == sizeof(credentials)) {
    beginWifi(credentials);
  } else {
    printWifiStatus();
  }
}

void updateWifi() {
  if (!wifiConfigured) {
    return;
  }
  const bool connected = WiFi.status() == WL_CONNECTED;
  if (connected != wifiConnected) {
    wifiConnected = connected;
    if (connected && !rumbleServer) {
      startRumbleServer();
    }
    if (!connected) {
      wifiJoinStartedAt = millis();
      wifiJoinWarningPrinted = false;
    }
    printWifiStatus();
  }
  if (!connected && !wifiJoinWarningPrinted && millis() - wifiJoinStartedAt >= kWifiJoinWarningMs) {
    wifiJoinWarningPrinted = true;
    printWifiStatus();
    Serial.println("[Atom Wi-Fi] Check the 2.4 GHz network and password, or enter wifi to try again.");
  }
}

void armPairRequest() {
  pairNextConnection.store(true);
  Serial.println("[Atom BLE] Pair request armed. Connect or reconnect to AtomS3R Compass.");
}

void handleSerialLine() {
  if (serialLineTooLong) {
    Serial.println("[Atom] Input too long. Enter the line again.");
    return;
  }
  switch (serialInput) {
    case SerialInput::Command:
      if (strcmp(serialLine, "wifi") == 0) {
        serialInput = SerialInput::WifiSsid;
        Serial.println("[Atom Wi-Fi] Enter the network name (SSID), then press Enter.");
      } else if (strcmp(serialLine, "pair") == 0) {
        armPairRequest();
      } else if (strcmp(serialLine, "pair cancel") == 0) {
        pairNextConnection.store(false);
        Serial.println("[Atom BLE] Next-connection pair request canceled.");
      } else if (serialLineLength != 0) {
        Serial.println("[Atom] Enter wifi for Wi-Fi setup, pair for BLE pairing, or ? for status.");
      }
      break;
    case SerialInput::WifiSsid:
      if (serialLineLength == 0 || serialLineLength >= sizeof(pendingWifi.ssid)) {
        Serial.println("[Atom Wi-Fi] Enter an SSID of 1 to 32 bytes.");
        break;
      }
      strcpy(pendingWifi.ssid, serialLine);
      serialInput = SerialInput::WifiPassword;
      Serial.println("[Atom Wi-Fi] Enter the password, then press Enter. Leave it empty for an open network.");
      break;
    case SerialInput::WifiPassword: {
      if (serialLineLength != 0 && serialLineLength < 8) {
        Serial.println("[Atom Wi-Fi] Enter at least 8 characters, or leave it empty for an open network.");
        break;
      }
      strcpy(pendingWifi.password, serialLine);
      Preferences settings;
      if (settings.begin("rumble-wifi", false) &&
          settings.putBytes("network", &pendingWifi, sizeof(pendingWifi)) == sizeof(pendingWifi)) {
        beginWifi(pendingWifi);
      } else {
        Serial.println("[Atom Wi-Fi] Could not save the network. Enter wifi to retry.");
      }
      pendingWifi = {};
      serialInput = SerialInput::Command;
      break;
    }
  }
}

void readSerialCommands() {
  for (int i = 0; i < 128 && Serial.available(); ++i) {
    const int key = Serial.read();
    if (key == '\n' && skipLineFeed) {
      skipLineFeed = false;
      continue;
    }
    skipLineFeed = key == '\r';
    if (key == '\r' || key == '\n') {
      serialLine[serialLineLength] = '\0';
      handleSerialLine();
      memset(serialLine, 0, sizeof(serialLine));
      serialLineLength = 0;
      serialLineTooLong = false;
    } else if (key == '?' && serialInput == SerialInput::Command && serialLineLength == 0) {
      printBleStatus();
      printWifiStatus();
    } else if (key == '\b' || key == 127) {
      if (serialLineLength > 0) {
        --serialLineLength;
      }
    } else if (key >= 32) {
      if (serialLineLength < sizeof(serialLine) - 1) {
        serialLine[serialLineLength++] = static_cast<char>(key);
      } else {
        serialLineTooLong = true;
      }
    }
  }
}

void writeMotor(uint8_t intensity, uint8_t strength) {
  ledcWrite(kMotorChannel, (kMaxMotorDuty * intensity * strength + 5000) / 10000);
}

void toggleRumble() {
  const bool enabled = !rumbleEnabled.load();
  rumbleEnabled.store(enabled);
  if (!enabled) {
    activePattern = nullptr;
    heartbeat.intensity = 0;
    writeMotor(0, 0);
    xQueueReset(rumbleQueue);
    xQueueReset(heartbeatQueue);
    rumbleBusy.store(false);
  }
  Serial.printf("[Atom Motor] Rumble %s.\n", enabled ? "ON" : "OFF");
}

void applyRumbleStep(uint32_t elapsed) {
  const RumbleStep& step = activePattern->steps[activeStep];
  int strength = step.strength;
  if (activePattern->interpolate) {
    const int previous = activeStep == 0 ? 0 : activePattern->steps[activeStep - 1].strength;
    const int timeInStep = elapsed - (stepEndMs - step.durationMs);
    strength = previous + (strength - previous) * timeInStep / step.durationMs;
  }
  writeMotor(activeIntensity, strength);
}

void updateHeartbeat() {
  const bool wasActive = heartbeat.intensity > 0;
  HeartbeatCommand command;
  const bool received = xQueueReceive(heartbeatQueue, &command, 0) == pdTRUE;
  const uint32_t now = millis();
  if (!rumbleEnabled.load()) {
    return;
  }
  if (received) {
    heartbeat = command;
    if (!wasActive) {
      heartbeatCycleStart = now;
    }
  }
  if (heartbeat.leaseMs > 0 && now - heartbeat.receivedAt >= heartbeat.leaseMs) {
    heartbeat.intensity = 0;
  }
  if (activePattern) {
    return;
  }
  if (!heartbeat.intensity) {
    if (wasActive) {
      writeMotor(0, 0);
    }
    return;
  }
  const uint32_t elapsed = now - heartbeatCycleStart;
  const uint32_t phase = elapsed % heartbeat.intervalMs;
  heartbeatCycleStart += elapsed - phase;
  if (received && command.timingRequest) {
    const HeartbeatTiming timing{command.timingRequest, heartbeat.intervalMs, static_cast<uint16_t>(phase)};
    xQueueOverwrite(heartbeatTimingQueue, &timing);
  }
  uint32_t endOfStep = 0;
  for (const auto& step : kHeartbeatSteps) {
    endOfStep += step.durationMs;
    if (phase < endOfStep) {
      writeMotor(heartbeat.intensity, step.strength);
      return;
    }
  }
  writeMotor(0, 0);
}

void startRumble(const RumbleRequest& request, uint32_t now) {
  if (!rumbleEnabled.load()) {
    rumbleBusy.store(false);
    return;
  }
  if (request.intensity == 0) {
    Serial.printf("[Atom Motor] Rumble from %s skipped at 0%% intensity.\n", request.source);
    rumbleBusy.store(false);
    return;
  }
  activePattern = &kPatterns[request.mode];
  activeIntensity = request.intensity;
  activeStep = 0;
  rumbleStart = now;
  stepEndMs = activePattern->steps[0].durationMs;
  applyRumbleStep(0);
  Serial.printf("[Atom Motor] t=%lums Rumble started via %s (%s at %u%% intensity).\n",
                millis(), request.source, activePattern->name, static_cast<unsigned>(activeIntensity));
}

void updateMotor(uint32_t now) {
  if (!activePattern) {
    return;
  }
  const uint32_t elapsed = now - rumbleStart;
  const bool stepChanged = elapsed >= stepEndMs;
  while (elapsed >= stepEndMs) {
    ++activeStep;
    if (activeStep == activePattern->stepCount) {
      ledcWrite(kMotorChannel, 0);
      activePattern = nullptr;
      rumbleBusy.store(false);
      Serial.printf("[Atom Motor] t=%lums Rumble stopped after %lu ms.\n",
                    millis(), static_cast<unsigned long>(elapsed));
      return;
    }
    stepEndMs += activePattern->steps[activeStep].durationMs;
  }
  if (stepChanged || activePattern->interpolate) {
    applyRumbleStep(elapsed);
  }
}

void drawScreen() {
  pairingShown = pairNextConnection.load();
  screen.fillScreen(TFT_BLACK);
  const bool enabled = rumbleEnabled.load();
  screen.setTextSize(2);
  screen.setTextColor(enabled ? TFT_GREEN : TFT_RED);
  screen.drawString(enabled ? "RUMBLE ON" : "RUMBLE OFF", 64, 44);
  screen.setTextSize(1);
  screen.setTextColor(TFT_WHITE);
  const char* status = enabled ? "Tap to turn off" : "Tap to turn on";
  if (activePattern) {
    status = "Rumbling";
  } else if (heartbeat.intensity) {
    status = "Heartbeat";
  }
  screen.drawString(status, 64, 71);
  if (pairingShown) {
    screen.drawString("BLE pairing ready", 64, 93);
  }
  screen.drawString(kFirmwareVersion, 64, 119);
  if (bleBadgeVisible) {
    screen.fillRect(87, 3, 39, 13, TFT_CYAN);
    screen.setTextColor(TFT_BLACK);
    screen.drawString("BLE RX", 106, 9);
  }
  screen.pushSprite(0, 0);
}

void updateBleBadge(uint32_t now) {
  const bool received = bleWriteReceived.exchange(false);
  if (received) {
    lastBleWriteAt = now;
  }
  bleBadgeVisible = (received || bleBadgeVisible) && now - lastBleWriteAt < kBleBadgeMs;
}
}  // namespace

void setup() {
  pinMode(kMotorPin, OUTPUT);
  digitalWrite(kMotorPin, LOW);
  Serial.begin(115200);

  auto config = M5.config();
  config.fallback_board = m5::board_t::board_M5AtomS3R;
  config.internal_imu = false;
  M5.begin(config);
  Serial.printf("[Atom] Firmware %s.\n", kFirmwareVersion);

  ledcSetup(kMotorChannel, 10000, 10);
  ledcWrite(kMotorChannel, 0);
  ledcAttachPin(kMotorPin, kMotorChannel);
  rumbleQueue = xQueueCreateStatic(1, sizeof(RumbleRequest), rumbleQueueStorage, &rumbleQueueState);
  heartbeatQueue = xQueueCreateStatic(1, sizeof(HeartbeatCommand), heartbeatQueueStorage, &heartbeatQueueState);
  heartbeatTimingQueue = xQueueCreateStatic(1, sizeof(HeartbeatTiming), heartbeatTimingQueueStorage, &heartbeatTimingQueueState);

  screen.setColorDepth(16);
  screen.createSprite(128, 128);
  screen.setTextDatum(m5gfx::middle_center);
  drawScreen();

  startBluetooth();
  startSavedWifi();
}

void loop() {
  delay(5);
  M5.update();
  const bool wasRumbling = activePattern != nullptr;
  const bool hadHeartbeat = heartbeat.intensity > 0;
  const bool wasEnabled = rumbleEnabled.load();
  const bool hadBleBadge = bleBadgeVisible;
  if (M5.BtnA.wasPressed()) {
    toggleRumble();
  }
  updateMotor(millis());
  if (!activePattern) {
    readSerialCommands();
    updateWifi();
  }

  const uint32_t now = millis();
  RumbleRequest request;
  if (xQueueReceive(rumbleQueue, &request, 0) == pdTRUE) {
    startRumble(request, now);
  }
  updateHeartbeat();
  updateBleBadge(now);
  if ((activePattern != nullptr) != wasRumbling || (heartbeat.intensity > 0) != hadHeartbeat ||
      rumbleEnabled.load() != wasEnabled || bleBadgeVisible != hadBleBadge ||
      pairNextConnection.load() != pairingShown) {
    drawScreen();
  }
}
