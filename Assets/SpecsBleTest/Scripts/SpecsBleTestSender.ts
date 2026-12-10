const serviceUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10341";
const characteristicUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10342";
const testByte = 0x01;

@component
export class SpecsBleTestSender extends BaseScriptComponent {
    @input
    bluetoothModule!: Bluetooth.BluetoothCentralModule;

    onAwake(): void {
        this.createEvent("OnStartEvent").bind(() => {
            void this.sendTestByte();
        });
    }

    private async sendTestByte(): Promise<void> {
        if (!this.bluetoothModule) {
            print("[Specs BLE Test] BluetoothCentralModule input is missing.");
            return;
        }

        if (global.deviceInfoSystem.isEditor()) {
            print("[Specs BLE Test] Ready. Run on Specs to send 0x01.");
            return;
        }

        let connection: Bluetooth.BluetoothGatt | undefined;
        let step = "scan";
        try {
            const filter = new Bluetooth.ScanFilter();
            filter.serviceUUID = serviceUuid;
            const settings = new Bluetooth.ScanSettings();
            settings.timeoutSeconds = 12;
            print("[Specs BLE Test] Looking for the ESP32 receiver.");
            const peer = await this.bluetoothModule.startScan([filter], settings, () => true);

            step = "connect";
            connection = await this.bluetoothModule.connectGatt(peer.deviceAddress);
            step = "find writable characteristic";
            const service = connection.getService(serviceUuid);
            const characteristic = service?.getCharacteristic(characteristicUuid);
            if (!characteristic) {
                throw new Error("ESP32 test characteristic is missing.");
            }

            step = "write";
            await characteristic.writeValue(new Uint8Array([testByte]));
            print("[Specs BLE Test] ESP32 acknowledged 0x01.");
        } catch (error) {
            print(`[Specs BLE Test] Failed to ${step}: ${String(error)}`);
        } finally {
            connection?.close();
        }
    }
}
