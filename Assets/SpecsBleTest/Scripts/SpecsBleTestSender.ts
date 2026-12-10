require("LensStudio:RawLocationModule");

const deviceName = "AtomS3R Compass";
const serviceUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10341";
const characteristicUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10342";
const enterNorthDegrees = 8;
const leaveNorthDegrees = 15;
const pulseCooldownSeconds = 0.55; // The firmware needs 500 ms to pulse and settle.
const reconnectDelaySeconds = 3;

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
    private link?: PulseLink;
    private running = false;
    private connecting = false;
    private scanning = false;
    private writing = false;
    private nextPulseAt = 0;
    private northVisit: "outside" | "pending" | "sent" = "outside";

    onAwake(): void {
        this.reconnectEvent = this.createEvent("DelayedCallbackEvent");
        this.reconnectEvent.bind(() => void this.connect());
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
        if (this.scanning) {
            void this.bluetoothModule.stopScan().catch(() => {
                // The scan may have already finished by the time stopScan runs.
            });
        }
        this.closeLink();
    }

    private async connect(): Promise<void> {
        if (!this.running || this.connecting || this.link) {
            return;
        }
        this.connecting = true;
        let gatt: Bluetooth.BluetoothGatt | undefined;
        try {
            const filter = new Bluetooth.ScanFilter();
            filter.serviceUUID = serviceUuid;
            const settings = new Bluetooth.ScanSettings();
            settings.timeoutSeconds = 12;
            this.scanning = true;
            const peer = await this.bluetoothModule.startScan(
                [filter], settings, (result) => result.deviceName === deviceName,
            );
            this.scanning = false;
            if (!this.running) {
                return;
            }

            gatt = await this.bluetoothModule.connectGatt(peer.deviceAddress);
            if (!this.running) {
                return;
            }
            const trigger = gatt.getService(serviceUuid)?.getCharacteristic(characteristicUuid);
            if (!trigger) {
                throw new Error("AtomS3R trigger characteristic is missing.");
            }
            const disconnectRegistration = gatt.onDisconnectedEvent.add(() => {
                if (this.link?.gatt === gatt) {
                    this.reconnect();
                }
            });
            this.link = { gatt, trigger, disconnectRegistration };
            print("[North Haptics] AtomS3R connected.");
        } catch (error) {
            if (this.running) {
                print(`[North Haptics] AtomS3R connection failed: ${String(error)}. Retrying.`);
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
        if (!this.running || accuracy < CompassTrackingData.Accuracy.Low) {
            return;
        }
        const heading = GeoLocation.getNorthAlignedHeading(orientation);
        if (!Number.isFinite(heading)) {
            return;
        }
        const normalized = ((heading % 360) + 360) % 360;
        const error = Math.min(normalized, 360 - normalized);
        if (error >= leaveNorthDegrees) {
            this.northVisit = "outside";
        }
        if (error > enterNorthDegrees) {
            return;
        }
        if (this.northVisit === "outside") {
            this.northVisit = "pending";
        }
        if (this.northVisit === "pending" && this.link && !this.writing && getTime() >= this.nextPulseAt) {
            this.northVisit = "sent";
            void this.sendPulse(this.link);
        }
    }

    private async sendPulse(link: PulseLink): Promise<void> {
        this.writing = true;
        try {
            await link.trigger.writeValue(new Uint8Array([0x01]));
            print("[North Haptics] AtomS3R acknowledged the north pulse.");
        } catch (error) {
            if (this.link === link) {
                print(`[North Haptics] BLE write failed: ${String(error)}`);
                this.reconnect();
            }
        } finally {
            this.nextPulseAt = getTime() + pulseCooldownSeconds;
            this.writing = false;
        }
    }
}
