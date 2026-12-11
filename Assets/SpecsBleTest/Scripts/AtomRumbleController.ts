import Event from "InteractionKit.lspkg/Utils/Event";
import { DirectionCueFinder, PreviewTargetFound } from "../../BendReality/Scripts/Haptics/DirectionCueFinder";
import { WifiHeartbeat } from "./WifiHeartbeat";

const phoneTestName = "SpecsBLE";
const serviceUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10341";
const characteristicUuid = "09f23cbd-8ebe-4784-bb6b-ef88bca10342";
const defaultRumbleIntensity = 50;
const defaultHeartbeatAudioDelayMs = 140;
const defaultPreviewGazeHold = 2;
// Match the Atom's pattern order when putting a mode into the BLE payload.
const rumbleModes = ["pulse", "double", "ramp", "heartbeat", "portal"];
const enterNorthDegrees = 8;
const leaveNorthDegrees = 15;
const pulseCooldownSeconds = 0.55;
const portalRumbleSeconds = 4.7;
const defaultEventWaitSeconds = 0.85;
const reconnectDelaySeconds = 3;
const scanTimeoutSeconds = 12;
const connectWarningSeconds = 12;
const headingLogIntervalSeconds = 2;
const headingStartupTimeoutSeconds = 10;

type PulseLink = {
    attempt: number;
    gatt: Bluetooth.BluetoothGatt;
    trigger: Bluetooth.BluetoothGattCharacteristic;
    writeWithResponse: boolean;
    disconnectRegistration: EventRegistration;
};

type EventRumbleOptions = { waitSeconds?: number; owner?: object };
type PendingEventRumble = {
    source: string;
    intensity: number;
    mode: number;
    expiresAt: number;
    owner?: object;
};

@component
export class AtomRumbleController extends BaseScriptComponent {
    @input
    bluetoothModule!: Bluetooth.BluetoothCentralModule;

    @input
    @label("Atom Wi-Fi IP")
    @hint("Enter the Atom's IPv4 address from the serial monitor.")
    atomWifiIp: string = "";

    @input
    @label("Use BLE Test")
    @hint("Enable only for direct Bluetooth testing.")
    useBleTest: boolean = false;

    @input
    @label("Enable North Heading Test")
    @hint("Enable the standalone north-heading rumble on Specs. Keep off during the game hunt.")
    enableNorthHeadingTest: boolean = false;

    @input
    @label("Prefer BLE Write Without Response")
    @hint("Enable for the second BLE test when the Atom advertises both write modes.")
    preferBleWriteWithoutResponse: boolean = false;

    @input
    @label("Rumble Intensity (%)")
    @hint("Enter a percentage from 0 to 100. Use 70 for a motor test. At 0, the motor stays quiet.")
    @widget(new SliderWidget(0, 100))
    rumbleIntensity: number = 50;

    @input
    @label("Master Rumble Scale (%)")
    @hint("Multiply every Atom rumble by this percentage. 0 mutes the motor. 100 uses each effect's authored intensity.")
    @widget(new SliderWidget(0, 100))
    masterRumbleScale: number = 100;

    @input
    @label("Rumble Mode")
    @hint("Pattern for the north trigger: pulse, double, ramp, heartbeat, or portal.")
    rumbleMode: string = "pulse";

    @input
    @label("Heartbeat Audio Delay (ms)")
    @hint("Delay the discovery heartbeat audio after the tactile beat starts, giving the motor time to ramp up.")
    @widget(new SliderWidget(0, 400))
    heartbeatAudioDelayMs: number = 140;

    @input
    @label("Preview Direction Cues")
    @hint("Show the draggable heartbeat target sphere in Interactive Preview.")
    previewDirectionCues: boolean = true;

    @input
    @label("Preview Gaze Hold (s)")
    @hint("How long to look at the placeholder sphere before revealing the portal in Preview.")
    @widget(new SliderWidget(0.25, 3))
    previewGazeHold: number = 2;

    @input
    @label("Preview Atom Rumble")
    @hint("Send Preview direction cues to the Atom over Wi-Fi. Set Atom Wi-Fi IP and turn off Use BLE Test.")
    previewAtomRumble: boolean = false;

    @input
    @allowUndefined
    previewTargetMesh?: RenderMesh;

    @input
    @allowUndefined
    previewTargetMaterial?: Material;

    private locationService?: LocationService;
    private headingRegistration?: EventRegistration;
    private reconnectEvent!: DelayedCallbackEvent;
    private connectWarning!: DelayedCallbackEvent;
    private headingStartupTimeout!: DelayedCallbackEvent;
    private link?: PulseLink;
    private internetModule?: InternetModule;
    private wifiRumbleUrl?: string;
    private wifiHeartbeat?: WifiHeartbeat;
    private readyForRumble = false;
    private running = false;
    private connecting = false;
    private bleAttempt = 0;
    private scanning = false;
    private writing = false;
    private oneShotRumbleFailed = false;
    private eventWriting = false;
    private eventPriorityUntil = 0;
    private pendingEventRumble?: PendingEventRumble;
    private nextPulseAt = 0;
    private hasUsableHeading = false;
    private nextHeadingLogAt = 0;
    private northVisit: "outside" | "pending" | "sent" = "outside";
    private directionCueFinder!: DirectionCueFinder;
    private directionCuesOwnRumble = false;
    private readonly previewTargetFound = new Event<PreviewTargetFound>();
    readonly onPreviewTargetFound = this.previewTargetFound.publicApi();

    onAwake(): void {
        const isPreview = global.deviceInfoSystem.isEditor();
        this.directionCueFinder = new DirectionCueFinder(
            this.sceneObject,
            (intensity, intervalMs, beatDue) => {
                if (isPreview && this.previewAtomRumble !== true) {
                    return false;
                }
                if (intensity === 0) {
                    this.wifiHeartbeat?.update(0, 0);
                    return false;
                }
                const now = getTime();
                if (!this.running || this.eventOwnsMotor(now)) {
                    return false;
                }
                const wifiHeartbeat = this.wifiHeartbeat;
                if (wifiHeartbeat?.update(intensity, intervalMs)) {
                    return wifiHeartbeat.getAudioClock(now) !== undefined;
                }
                if (!beatDue || !this.hasRumbleLink() || !this.canPulse(now)) {
                    return false;
                }
                void this.sendPulse("direction heartbeat", intensity, rumbleModes.indexOf("heartbeat"), true);
                return !this.oneShotRumbleFailed;
            },
            (this.heartbeatAudioDelayMs ?? defaultHeartbeatAudioDelayMs) / 1000,
            (intensity) => this.getScaledRumbleIntensity(intensity),
            (now) => this.wifiHeartbeat?.getAudioClock(now),
            (now) => now < this.eventPriorityUntil,
        );
        this.reconnectEvent = this.createEvent("DelayedCallbackEvent");
        this.reconnectEvent.bind(() => void this.connect());
        this.connectWarning = this.createEvent("DelayedCallbackEvent");
        this.connectWarning.bind(() => {
            this.logBle(this.bleAttempt, `connectGatt still pending after ${connectWarningSeconds} s. Waiting for the native request to finish.`);
        });
        this.headingStartupTimeout = this.createEvent("DelayedCallbackEvent");
        this.headingStartupTimeout.bind(() => {
            print("[North Haptics] No usable heading after 10 s. Check Location and Extended Permissions on Specs.");
        });
        this.createEvent("OnStartEvent").bind(() => this.start());
        this.createEvent("LateUpdateEvent").bind(() => {
            const now = getTime();
            this.flushEventRumble(now);
            this.directionCueFinder.update(now);
        });
        this.createEvent("OnEnableEvent").bind(() => this.resume());
        this.createEvent("OnDisableEvent").bind(() => this.pause());
        this.createEvent("OnDestroyEvent").bind(() => {
            this.pause();
            this.directionCueFinder.clearTarget();
            if (this.headingRegistration) {
                this.locationService?.onNorthAlignedOrientationUpdate.remove(this.headingRegistration);
            }
        });
    }

    private start(): void {
        const isPreview = global.deviceInfoSystem.isEditor();
        if (isPreview && this.previewDirectionCues !== false) {
            const hold = Number.isFinite(this.previewGazeHold) ? Math.max(0.25, this.previewGazeHold) : defaultPreviewGazeHold;
            this.directionCueFinder.startPreviewDemo(this.previewTargetMesh, this.previewTargetMaterial, {
                holdSeconds: hold,
                onFound: (target) => this.previewTargetFound.invoke(target),
            });
        }
        if (this.useBleTest === true) {
            if (isPreview) {
                print("[North Haptics] Turn off Use BLE Test to test rumble over Wi-Fi in Preview. Test Bluetooth on Specs.");
                return;
            }
            if (!this.bluetoothModule) {
                print("[North Haptics] BLE test selected. Assign the BluetoothCentralModule input.");
                return;
            }
            print("[North Haptics] BLE test mode selected.");
        } else {
            const wifiIp = (this.atomWifiIp ?? "").trim();
            if (!wifiIp) {
                print("[North Haptics] Wi-Fi rumble needs the Atom IP. Enter it in Atom Wi-Fi IP in the Inspector.");
                return;
            }
            const octets = wifiIp.split(".");
            if (octets.length !== 4 || octets.some((octet) => !/^(0|[1-9]\d{0,2})$/.test(octet) || Number(octet) > 255)) {
                print("[North Haptics] Enter the Atom's IPv4 address in Atom Wi-Fi IP, for example 192.168.1.50.");
                return;
            }
            try {
                const atomUrl = `http://${wifiIp}`;
                this.internetModule = require("LensStudio:InternetModule");
                this.wifiRumbleUrl = `${atomUrl}/specs-rumble?pulse=1`;
                this.wifiHeartbeat = new WifiHeartbeat(this.internetModule!, `${atomUrl}/specs-heartbeat`);
                void this.checkWifiHealth(this.internetModule, `${atomUrl}/health`);
            } catch (error) {
                print(`[North Haptics] Could not start Wi-Fi rumble: ${String(error)}.`);
                return;
            }
            print(`[North Haptics] Wi-Fi rumble configured for ${this.wifiRumbleUrl}.`);
        }

        if (!isPreview && this.enableNorthHeadingTest && !this.directionCuesOwnRumble) {
            this.startHeadingUpdates();
        }
        this.readyForRumble = true;
        this.resume();
    }

    private startHeadingUpdates(): void {
        try {
            require("LensStudio:RawLocationModule");
            this.locationService = GeoLocation.createLocationService();
            this.locationService.accuracy = GeoLocationAccuracy.Navigation;
            this.headingRegistration = this.locationService.onNorthAlignedOrientationUpdate.add(
                (orientation, accuracy) => this.onHeading(orientation, accuracy),
            );
            print("[North Haptics] Waiting for a reliable Specs heading.");
        } catch (error) {
            print(`[North Haptics] Could not start heading updates: ${String(error)}`);
        }
    }

    private resume(): void {
        if (this.readyForRumble && !this.running) {
            this.running = true;
            this.hasUsableHeading = false;
            this.nextHeadingLogAt = 0;
            if (this.headingRegistration && !this.directionCuesOwnRumble) {
                this.headingStartupTimeout.reset(headingStartupTimeoutSeconds);
            }
            if (!this.wifiRumbleUrl) {
                void this.connect();
            }
        }
    }

    private pause(): void {
        this.pendingEventRumble = undefined;
        this.directionCueFinder.pause();
        if (!this.running) {
            return;
        }
        this.running = false;
        this.northVisit = "outside";
        this.reconnectEvent.cancel();
        this.connectWarning.cancel();
        this.headingStartupTimeout.cancel();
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
        const attempt = ++this.bleAttempt;
        const scanStartedAt = getTime();
        let gatt: Bluetooth.BluetoothGatt | undefined;
        let stage = "scan";
        try {
            const serviceFilter = new Bluetooth.ScanFilter();
            serviceFilter.serviceUUID = serviceUuid;
            const phoneTestFilter = new Bluetooth.ScanFilter();
            phoneTestFilter.deviceName = phoneTestName;
            const settings = new Bluetooth.ScanSettings();
            settings.timeoutSeconds = scanTimeoutSeconds;
            this.scanning = true;
            this.logBle(attempt, `Scan started for service ${serviceUuid} or test device ${phoneTestName}, timeout ${scanTimeoutSeconds} s.`);
            const peer = await this.bluetoothModule.startScan(
                [serviceFilter, phoneTestFilter], settings, () => true,
            );
            this.scanning = false;
            if (!this.running) {
                return;
            }

            stage = "connectGatt";
            const peerName = peer.deviceName || "unnamed peripheral";
            const signal = peer.rssi == null ? "RSSI unavailable" : `RSSI ${peer.rssi} dBm`;
            const connectStartedAt = getTime();
            const scanElapsedMs = Math.round((connectStartedAt - scanStartedAt) * 1000);
            this.logBle(attempt, `Scan found ${peerName} after ${scanElapsedMs} ms (${signal}, connectable=${peer.isConnectable}).`);
            this.logBle(attempt, "Calling connectGatt.");
            this.connectWarning.reset(connectWarningSeconds);
            gatt = await this.bluetoothModule.connectGatt(peer.deviceAddress);
            this.connectWarning.cancel();
            if (!this.running) {
                return;
            }
            stage = "service lookup";
            const connectElapsedMs = Math.round((getTime() - connectStartedAt) * 1000);
            this.logBle(attempt, `connectGatt resolved after ${connectElapsedMs} ms. Looking up service ${serviceUuid}.`);
            const service = gatt.getService(serviceUuid);
            if (!service) {
                const available = gatt.getServices().map((entry) => entry.uuid).join(", ");
                throw new Error(`Rumble service missing. Discovered services: ${available || "none"}.`);
            }
            stage = "characteristic lookup";
            this.logBle(attempt, `Rumble service found. Looking up characteristic ${characteristicUuid}.`);
            const trigger = service.getCharacteristic(characteristicUuid);
            if (!trigger) {
                const available = service.getCharacteristics().map((entry) => entry.uuid).join(", ");
                throw new Error(`Rumble characteristic missing. Discovered characteristics: ${available || "none"}.`);
            }
            stage = "characteristic write properties";
            const properties = trigger.properties;
            const supportsRead = properties.includes(Bluetooth.CharacteristicProperty.Read);
            const supportsWrite = properties.includes(Bluetooth.CharacteristicProperty.Write);
            const supportsWriteWithoutResponse = properties.includes(Bluetooth.CharacteristicProperty.WriteWithoutResponse);
            const supportsNotify = properties.includes(Bluetooth.CharacteristicProperty.Notify);
            this.logBle(attempt, `${peerName} rumble characteristic properties: Read=${supportsRead}, Write=${supportsWrite}, WriteWithoutResponse=${supportsWriteWithoutResponse}, Notify=${supportsNotify}.`);
            if (!supportsWrite && !supportsWriteWithoutResponse) {
                throw new Error("Rumble characteristic advertises neither write mode");
            }
            const preferUnacknowledgedWrite = this.preferBleWriteWithoutResponse || peerName === phoneTestName;
            const useWriteWithoutResponse = supportsWriteWithoutResponse && (preferUnacknowledgedWrite || !supportsWrite);
            stage = "disconnect registration";
            const disconnectRegistration = gatt.onDisconnectedEvent.add(() => {
                if (this.link?.gatt === gatt) {
                    this.logBle(attempt, `${peerName} disconnected. Retrying in ${reconnectDelaySeconds} s.`);
                    this.reconnect();
                }
            });
            this.link = { attempt, gatt, trigger, writeWithResponse: !useWriteWithoutResponse, disconnectRegistration };
            const mode = useWriteWithoutResponse ? "without response" : "with response";
            this.logBle(attempt, `Connected to ${peerName}. Rumble characteristic ready for writes ${mode}.`);
        } catch (error) {
            if (this.running) {
                this.logBle(attempt, `${stage} failed: ${String(error)}. Retrying in ${reconnectDelaySeconds} s.`);
            }
        } finally {
            this.connectWarning.cancel();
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
            this.logBle(link.attempt, "Closing the GATT handle.");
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
        if (!this.running || this.directionCuesOwnRumble) {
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
            const status = this.wifiRumbleUrl ? "Wi-Fi configured" : this.link ? "BLE connected" : "waiting for BLE connection";
            print(`[North Haptics] Entered north window at ${error.toFixed(1)}° (${status}).`);
        }
        if (this.northVisit === "pending" && !this.pendingEventRumble && this.hasRumbleLink() && this.canPulse(now)) {
            this.northVisit = "sent";
            this.enqueueEventRumble("north heading", undefined, undefined, { waitSeconds: 0 });
        }
    }

    /** Start or retarget the search for an instantiated model. The model may stay hidden. */
    beginObjectSearch(model: SceneObject | null | undefined, worldDirection: vec3): boolean {
        if (!this.directionCueFinder.beginObjectSearch(model, worldDirection)) {
            return false;
        }
        this.directionCuesOwnRumble = true;
        this.headingStartupTimeout.cancel();
        return true;
    }

    /** Update the bearing after the experience controller has supplied a ready model. */
    setDirectionCue(worldDirection: vec3): boolean {
        return this.directionCueFinder.setTargetDirection(worldDirection);
    }

    /** Commit a wall arrival for the active model once, and stop discovery. */
    confirmObjectFound(model: SceneObject | null | undefined): boolean {
        return this.directionCueFinder.confirmObjectFound(model);
    }

    /** Stop discovery after the wall reveal or when the search is cancelled. */
    clearDirectionCue(): void {
        this.directionCueFinder.clearTarget();
    }

    /** Convert an authored intensity to the integer percentage the Atom will receive. */
    getScaledRumbleIntensity(intensity: number): number {
        const scale = Number.isFinite(this.masterRumbleScale) ? this.masterRumbleScale : 100;
        return Math.round(intensity * Math.max(0, Math.min(100, scale)) / 100);
    }

    /** Accept an event for the next available motor slot, ahead of discovery. */
    requestRumble(intensity: number, mode: string, options?: EventRumbleOptions): boolean {
        return this.enqueueEventRumble("external command", intensity, mode, options);
    }

    /** Withdraw an owner's pending event while it is still waiting for the Atom. */
    cancelPendingRumble(owner: object): void {
        if (this.pendingEventRumble?.owner === owner) {
            this.pendingEventRumble = undefined;
        }
    }

    private hasRumbleLink(): boolean {
        return this.running && !!(this.wifiRumbleUrl || this.link);
    }

    private eventOwnsMotor(now: number): boolean {
        return !!this.pendingEventRumble || this.eventWriting || now < this.eventPriorityUntil;
    }

    private enqueueEventRumble(
        source: string,
        intensity: number = this.rumbleIntensity ?? defaultRumbleIntensity,
        pattern: string = this.rumbleMode ?? "pulse",
        options?: EventRumbleOptions,
    ): boolean {
        if (!this.hasRumbleLink()) {
            return false;
        }
        if (!Number.isFinite(intensity) || intensity < 0 || intensity > 100) {
            print("[North Haptics] Rumble intensity must be between 0 and 100.");
            return false;
        }
        const mode = rumbleModes.indexOf(typeof pattern === "string" ? pattern.trim().toLowerCase() : "");
        if (mode < 0) {
            print("[North Haptics] Rumble mode must be pulse, double, ramp, heartbeat, or portal.");
            return false;
        }
        if (this.getScaledRumbleIntensity(intensity) === 0) {
            return true;
        }
        const now = getTime();
        this.flushEventRumble(now);
        if (this.pendingEventRumble) {
            return false;
        }
        const wait = options?.waitSeconds ?? defaultEventWaitSeconds;
        this.pendingEventRumble = {
            source, mode, intensity, owner: options?.owner,
            expiresAt: now + (Number.isFinite(wait) ? Math.max(0, wait) : defaultEventWaitSeconds),
        };
        this.wifiHeartbeat?.update(0, 0);
        this.flushEventRumble(now);
        return true;
    }

    private flushEventRumble(now: number): void {
        const event = this.pendingEventRumble;
        if (!event) {
            return;
        }
        const intensity = this.getScaledRumbleIntensity(event.intensity);
        if (intensity === 0) {
            this.pendingEventRumble = undefined;
        } else if (now > event.expiresAt) {
            this.pendingEventRumble = undefined;
            print(`[North Haptics] ${rumbleModes[event.mode]} event expired while waiting for the Atom (${event.source}).`);
        } else if (this.hasRumbleLink() && this.canPulse(now)) {
            this.pendingEventRumble = undefined;
            void this.sendPulse(event.source, intensity, event.mode, false);
        }
    }

    private canPulse(now: number): boolean {
        return !this.writing && now >= this.nextPulseAt;
    }

    private async checkWifiHealth(internet: InternetModule, url: string): Promise<void> {
        try {
            const response = await internet.fetch(new Request(url, { method: "GET" }));
            const body = await response.text();
            if (response.status === 200 && body.trim() === "AtomS3R rumble server ready") {
                print(`[North Haptics] Atom Wi-Fi health check passed at ${url}.`);
            } else {
                print(`[North Haptics] Unexpected response from ${url}, HTTP ${response.status}. ${body.trim().slice(0, 160)}`);
            }
        } catch (error) {
            print(`[North Haptics] Atom Wi-Fi health check failed at ${url}: ${String(error)}.`);
        }
    }

    private async sendPulse(source: string, intensity: number, mode: number, isDirectionHeartbeat: boolean): Promise<void> {
        this.writing = true;
        this.eventWriting = !isDirectionHeartbeat;
        const commandStartedAt = getTime();
        const useLegacyCommand = intensity === defaultRumbleIntensity && mode === 0;
        let sentPattern = rumbleModes[mode];
        let accepted = false;
        try {
            if (this.wifiRumbleUrl && this.internetModule) {
                const url = useLegacyCommand ? this.wifiRumbleUrl
                    : `${this.wifiRumbleUrl}&intensity=${intensity}&mode=${sentPattern}`;
                const startedAt = getTime();
                print(`[North Haptics] GET ${url} (${source}).`);
                try {
                    const request = new Request(url, { method: "GET" });
                    let response = await this.internetModule.fetch(request);
                    if (sentPattern === "portal" && response.status === 400 && (await response.text()).includes("Mode must be")) {
                        print("[North Haptics] Atom needs firmware v1.0.18 for portal rumble. Using a short ramp.");
                        sentPattern = "ramp";
                        const fallbackUrl = `${this.wifiRumbleUrl}&intensity=${intensity}&mode=${sentPattern}`;
                        response = await this.internetModule.fetch(new Request(fallbackUrl, { method: "GET" }));
                    }
                    const elapsedMs = Math.round((getTime() - startedAt) * 1000);
                    if (response.status === 202) {
                        accepted = true;
                        print(`[North Haptics] Atom queued the Wi-Fi rumble command (${sentPattern} at ${intensity}%) in ${elapsedMs} ms.`);
                    } else {
                        const body = await response.text().catch(() => "");
                        print(`[North Haptics] Rumble request returned HTTP ${response.status} after ${elapsedMs} ms. ${body.trim().slice(0, 160)}`);
                    }
                } catch (error) {
                    print(`[North Haptics] Wi-Fi rumble request failed: ${String(error)}. Check the Atom IP and local network.`);
                }
            } else if (this.link) {
                const payload = new Uint8Array(useLegacyCommand ? [0x01] : [0x01, intensity, mode]);
                accepted = await this.sendBlePulse(this.link, source, payload);
            }
        } finally {
            // Direction cues have their own beat schedule. Network latency should not add to it.
            this.oneShotRumbleFailed = !accepted;
            const cooldown = accepted && sentPattern === "portal" ? portalRumbleSeconds : pulseCooldownSeconds;
            this.nextPulseAt = (isDirectionHeartbeat ? commandStartedAt : getTime()) + cooldown;
            if (!isDirectionHeartbeat && accepted) {
                this.eventPriorityUntil = this.nextPulseAt;
            }
            this.writing = false;
            this.eventWriting = false;
        }
    }

    private async sendBlePulse(link: PulseLink, source: string, payload: Uint8Array): Promise<boolean> {
        const startedAt = getTime();
        const mode = link.writeWithResponse ? "with response" : "without response";
        const bytes = Array.from(payload, (byte) => `0x${byte.toString(16).padStart(2, "0")}`).join(" ");
        this.logBle(link.attempt, `Writing ${bytes} ${mode} (${source}).`);
        try {
            if (link.writeWithResponse) {
                await link.trigger.writeValue(payload);
            } else {
                await link.trigger.writeValueWithoutResponse(payload);
            }
            const elapsedMs = Math.round((getTime() - startedAt) * 1000);
            this.logBle(link.attempt, link.writeWithResponse
                ? `Peer acknowledged the BLE write in ${elapsedMs} ms.`
                : `BLE write without response submitted in ${elapsedMs} ms. Check the peripheral to confirm receipt.`);
            return true;
        } catch (error) {
            const elapsedMs = Math.round((getTime() - startedAt) * 1000);
            this.logBle(link.attempt, `BLE write ${mode} failed after ${elapsedMs} ms: ${String(error)}.`);
            if (this.link === link) {
                this.reconnect();
            }
            return false;
        }
    }

    private logBle(attempt: number, message: string): void {
        print(`[North Haptics] [BLE attempt ${attempt}] t=${Math.round(getTime() * 1000)} ms ${message}`);
    }
}
