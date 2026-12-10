type HeartbeatSettings = { intensity: number; intervalMs: number };

const updateInterval = 0.25;
const keepaliveInterval = 0.7;
const leaseMs = 2500;

export class WifiHeartbeat {
    private desired?: HeartbeatSettings;
    private sent?: HeartbeatSettings;
    private inFlight = false;
    private armed = false;
    private legacyFirmware = false;
    private hadError = false;
    private nextChangeAt = 0;
    private nextKeepaliveAt = 0;
    private retryAt = 0;

    constructor(private readonly internet: InternetModule, private readonly endpoint: string) {}

    /** False means the Atom has only the legacy one-shot endpoint. */
    update(intensity: number, intervalMs: number): boolean {
        if (this.legacyFirmware) {
            return false;
        }
        this.desired = { intensity, intervalMs };
        this.sendIfDue(getTime());
        return true;
    }

    private sendIfDue(now: number): void {
        const settings = this.desired;
        if (!settings || this.inFlight || this.legacyFirmware || now < this.retryAt) {
            return;
        }
        if (settings.intensity === 0) {
            if (!this.armed) {
                return;
            }
        } else {
            const changed = !this.sent || Math.abs(settings.intensity - this.sent.intensity) >= 3 ||
                Math.abs(settings.intervalMs - this.sent.intervalMs) >= 50;
            if (now < this.nextChangeAt || (!changed && now < this.nextKeepaliveAt)) {
                return;
            }
            this.armed = true;
            this.nextChangeAt = now + updateInterval;
            this.nextKeepaliveAt = now + keepaliveInterval;
        }
        this.inFlight = true;
        void this.send(settings);
    }

    private async send(settings: HeartbeatSettings): Promise<void> {
        const { intensity, intervalMs } = settings;
        const query = intensity === 0 ? "intensity=0" : `intensity=${intensity}&intervalMs=${intervalMs}&leaseMs=${leaseMs}`;
        try {
            const response = await this.internet.fetch(new Request(`${this.endpoint}?${query}`, { method: "GET" }));
            if (response.status === 404 || response.status === 405) {
                this.legacyFirmware = true;
                this.armed = false;
                print("[Atom Heartbeat] Continuous Wi-Fi mode unavailable. Using one-shot heartbeats while searching.");
                return;
            }
            if (response.status !== 200 || (await response.text()).trim() !== "Heartbeat updated") {
                throw new Error(`Unexpected Atom response (HTTP ${response.status}).`);
            }
            if (intensity === 0) {
                this.armed = false;
                print("[Atom Heartbeat] Atom acknowledged stop.");
            } else if (!this.sent?.intensity || this.hadError) {
                print("[Atom Heartbeat] Atom acknowledged the continuous heartbeat.");
            }
            this.sent = settings;
            this.hadError = false;
        } catch (error) {
            if (!this.hadError) {
                print(`[Atom Heartbeat] Could not reach the continuous heartbeat endpoint: ${String(error)}`);
            }
            this.hadError = true;
            this.retryAt = getTime() + 1;
        } finally {
            this.inFlight = false;
            if (this.desired?.intensity === 0) {
                this.sendIfDue(getTime());
            }
        }
    }
}
