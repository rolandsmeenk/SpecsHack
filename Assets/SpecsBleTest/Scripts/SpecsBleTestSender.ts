require("LensStudio:RawLocationModule");

const deviceName = "AtomS3R Compass";
const serviceUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10341";
const characteristicUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10342";
const enterNorthDegrees = 8;
const leaveNorthDegrees = 15;
const pulseCooldownSeconds = 0.55; // The firmware needs 500 ms to pulse and settle.
const reconnectDelaySeconds = 3;
const scanTimeoutSeconds = 12;
const headingLogIntervalSeconds = 2;
const headingStartupTimeoutSeconds = 10;

type PulseLink = {
    gatt: Bluetooth.BluetoothGatt;
    trigger: Bluetooth.BluetoothGattCharacteristic;
    disconnectRegistration: EventRegistration;
};

@component
export class SpecsBleTestSender extends BaseScriptComponent {
    @input
    bluetoothModule!: Bluetooth.BluetoothCentralModule;

    private locationService?: LocationService;
    private headingRegistration?: EventRegistration;
    private reconnectEvent!: DelayedCallbackEvent;
    private headingStartupTimeout!: DelayedCallbackEvent;
    private link?: PulseLink;
    private running = false;
    private connecting = false;
    private scanning = false;
    private writing = false;
    private nextPulseAt = 0;
    private hasUsableHeading = false;
    private nextHeadingLogAt = 0;
    private northVisit: "outside" | "pending" | "sent" = "outside";

    onAwake(): void {
        this.reconnectEvent = this.createEvent("DelayedCallbackEvent");
        this.reconnectEvent.bind(() => void this.connect());
        this.headingStartupTimeout = this.createEvent("DelayedCallbackEvent");
        this.headingStartupTimeout.bind(() => {
            print("[North Haptics] No usable heading after 10 s. Check Location and Extended Permissions on Specs.");
        });
        this.createEvent("OnStartEvent").bind(() => this.start());
        this.createEvent("OnEnableEvent").bind(() => this.resume());
        this.createEvent("OnDisableEvent").bind(() => this.pause());
        this.createEvent("OnDestroyEvent").bind(() => {
            this.pause();
            if (this.headingRegistration) {
                this.locationService?.onNorthAlignedOrientationUpdate.remove(this.headingRegistration);
            }
        });
    }

    private start(): void {
        if (!this.bluetoothModule) {
            print("[North Haptics] BluetoothCentralModule input is missing.");
            return;
        }
        if (global.deviceInfoSystem.isEditor()) {
            print("[North Haptics] Ready. Heading and BLE require Specs hardware.");
            return;
        }

        this.locationService = GeoLocation.createLocationService();
        this.locationService.accuracy = GeoLocationAccuracy.Navigation;
        this.headingRegistration = this.locationService.onNorthAlignedOrientationUpdate.add(
            (orientation, accuracy) => this.onHeading(orientation, accuracy),
        );
        print("[North Haptics] Waiting for a reliable Specs heading.");
        this.resume();
    }

    private resume(): void {
        if (this.locationService && !this.running) {
            this.running = true;
            this.hasUsableHeading = false;
            this.nextHeadingLogAt = 0;
            this.headingStartupTimeout.reset(headingStartupTimeoutSeconds);
            void this.connect();
        }
    }

    private pause(): void {
        if (!this.running) {
            return;
        }
        this.running = false;
        this.northVisit = "outside";
        this.reconnectEvent.cancel();
        this.headingStartupTimeout.cancel();
        if (this.scanning) {
            void this.bluetoothModule.stopScan().catch(() => {
                // The scan may have already finished by the time stopScan runs.
            });
        }
        if (this.link) {
            print("[North Haptics] Closing the AtomS3R connection.");
        }
        this.closeLink();
    }

    private async connect(): Promise<void> {
        if (!this.running || this.connecting || this.link) {
            return;
        }
        this.connecting = true;
        let gatt: Bluetooth.BluetoothGatt | undefined;
        let stage = "scan";
        try {
            const filter = new Bluetooth.ScanFilter();
            filter.serviceUUID = serviceUuid;
            const settings = new Bluetooth.ScanSettings();
            settings.timeoutSeconds = scanTimeoutSeconds;
            this.scanning = true;
            print(`[North Haptics] Scanning for ${deviceName} (${scanTimeoutSeconds} s timeout).`);
            const peer = await this.bluetoothModule.startScan(
                [filter], settings, (result) => result.deviceName === deviceName,
            );
            this.scanning = false;
            if (!this.running) {
                return;
            }

            stage = "connect";
            const signal = peer.rssi == null ? "RSSI unavailable" : `RSSI ${peer.rssi} dBm`;
            print(`[North Haptics] Found ${deviceName} (${signal}). Connecting.`);
            gatt = await this.bluetoothModule.connectGatt(peer.deviceAddress);
            if (!this.running) {
                return;
            }
            stage = "GATT discovery";
            const trigger = gatt.getService(serviceUuid)?.getCharacteristic(characteristicUuid);
            if (!trigger) {
                throw new Error("AtomS3R trigger characteristic is missing.");
            }
            const disconnectRegistration = gatt.onDisconnectedEvent.add(() => {
                if (this.link?.gatt === gatt) {
                    print(`[North Haptics] AtomS3R disconnected. Retrying in ${reconnectDelaySeconds} s.`);
                    this.reconnect();
                }
            });
            this.link = { gatt, trigger, disconnectRegistration };
            print("[North Haptics] AtomS3R connected.");
        } catch (error) {
            if (this.running) {
                print(`[North Haptics] AtomS3R ${stage} failed: ${String(error)}. Retrying in ${reconnectDelaySeconds} s.`);
            }
        } finally {
            this.scanning = false;
            this.connecting = false;
            if (gatt && this.link?.gatt !== gatt) {
                gatt.close();
            }
            if (this.running && !this.link) {
                this.reconnectEvent.reset(reconnectDelaySeconds);
            }
        }
    }

    private closeLink(): void {
        const link = this.link;
        this.link = undefined;
        if (link) {
            link.gatt.onDisconnectedEvent.remove(link.disconnectRegistration);
            link.gatt.close();
        }
    }

    private reconnect(): void {
        this.closeLink();
        if (this.running) {
            this.reconnectEvent.reset(reconnectDelaySeconds);
        }
    }

    private onHeading(orientation: quat, accuracy: CompassTrackingData.Accuracy): void {
        if (!this.running) {
            return;
        }
        const now = getTime();
        if (accuracy < CompassTrackingData.Accuracy.Low) {
            if (now >= this.nextHeadingLogAt) {
                print(`[North Haptics] Ignoring heading with accuracy ${accuracy}. Need Low (${CompassTrackingData.Accuracy.Low}) or better.`);
                this.nextHeadingLogAt = now + headingLogIntervalSeconds;
            }
            return;
        }
        const heading = GeoLocation.getNorthAlignedHeading(orientation);
        if (!Number.isFinite(heading)) {
            if (now >= this.nextHeadingLogAt) {
                print("[North Haptics] Ignoring invalid heading.");
                this.nextHeadingLogAt = now + headingLogIntervalSeconds;
            }
            return;
        }
        const normalized = ((heading % 360) + 360) % 360;
        const error = Math.min(normalized, 360 - normalized);
        if (!this.hasUsableHeading || now >= this.nextHeadingLogAt) {
            print(`[North Haptics] Heading ${normalized.toFixed(1)}°, ${error.toFixed(1)}° from north, accuracy ${accuracy}.`);
            this.nextHeadingLogAt = now + headingLogIntervalSeconds;
        }
        if (!this.hasUsableHeading) {
            this.hasUsableHeading = true;
            this.headingStartupTimeout.cancel();
        }
        if (error >= leaveNorthDegrees && this.northVisit !== "outside") {
            this.northVisit = "outside";
            print(`[North Haptics] Re-armed at ${error.toFixed(1)}° from north.`);
        }
        if (error > enterNorthDegrees) {
            return;
        }
        if (this.northVisit === "outside") {
            this.northVisit = "pending";
            const status = this.link ? "BLE connected" : "waiting for BLE connection";
            print(`[North Haptics] Entered north window at ${error.toFixed(1)}° (${status}).`);
        }
        if (this.northVisit === "pending" && this.link && !this.writing && now >= this.nextPulseAt) {
            this.northVisit = "sent";
            void this.sendPulse(this.link);
        }
    }

    private async sendPulse(link: PulseLink): Promise<void> {
        this.writing = true;
        const startedAt = getTime();
        print("[North Haptics] Sending rumble command 0x01.");
        try {
            await link.trigger.writeValue(new Uint8Array([0x01]));
            const elapsedMs = Math.round((getTime() - startedAt) * 1000);
            print(`[North Haptics] AtomS3R acknowledged the BLE write in ${elapsedMs} ms.`);
        } catch (error) {
            print(`[North Haptics] BLE write failed: ${String(error)}`);
            if (this.link === link) {
                this.reconnect();
            }
        } finally {
            this.nextPulseAt = getTime() + pulseCooldownSeconds;
            this.writing = false;
        }
    }
}
