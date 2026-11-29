import { APP_CONFIG } from "./config.js";

const RTC_CFG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

export class MqttCctvBridge {
  constructor(role, handlers = {}) {
    this.role = role; // "operator" atau "cctv"
    this.handlers = handlers;
    this.client = null;
    this.pc = null;
    this.localStream = null;
    this.fallbackTimer = null;
    this.fallbackActive = false;
    this.lastSendMs = 0;
  }

  connect() {
    const m = APP_CONFIG.mqtt;
    const cid = `web-${this.role}-${Math.random().toString(16).slice(2, 8)}`;
    console.log("[MQTT] Connecting:", m.url, "user:", m.username);
    this.client = window.mqtt.connect(m.url, {
      clientId: cid,
      username: m.username,
      password: m.password,
      protocolVersion: 4,
      clean: true,
      connectTimeout: 10000,
      reconnectPeriod: 3000,
    });

    this.client.on("connect", () => {
      console.log("[MQTT] WEB CONNECTED!");
      this.handlers.onMqttState?.(true);
      const t = m.topics;
      if (this.role === "operator") {
        this.client.subscribe([t.ack, t.status, t.cctvSignal, t.cctvFrame]);
        this.requestCctvStream();
      } else {
        this.client.subscribe([t.cctvSignal]);
      }
    });

    this.client.on("close", () => {
      console.warn("[MQTT] Closed");
      this.handlers.onMqttState?.(false);
    });
    this.client.on("error", (err) => {
      console.error("[MQTT] ERROR:", err);
      this.handlers.onMqttState?.(false);
    });

    this.client.on("message", async (topic, buf) => {
      const t = m.topics;
      const text = buf.toString();
      if (topic === t.status) {
        this.handlers.onEspStatus?.(text === "online");
      } else if (topic === t.ack) {
        try {
          const data = JSON.parse(text);
          const rttMs = data.ts ? Math.max(0, Date.now() - data.ts) : null;
          this.handlers.onEspAck?.(data, rttMs);
        } catch (_) {}
      } else if (topic === t.cctvFrame && this.role === "operator") {
        this.handlers.onCctvFallbackFrame?.(text);
      } else if (topic === t.cctvSignal) {
        try {
          await this.handleSignal(JSON.parse(text));
        } catch (e) {
          console.warn("RTC Signal:", e);
        }
      }
    });
  }

  sendArmAngles(angles, force = false) {
    if (!this.client?.connected) return false;
    const now = performance.now();
    if (!force && now - this.lastSendMs < APP_CONFIG.mqtt.sendIntervalMs)
      return false;
    this.lastSendMs = now;

    const payload = JSON.stringify({
      b: +angles.base.toFixed(1),
      s: +angles.shoulder.toFixed(1),
      e: +angles.elbow.toFixed(1),
      g: +angles.grip.toFixed(1),
      ts: Date.now(),
    });
    this.client.publish(APP_CONFIG.mqtt.topics.cmd, payload, { qos: 0 });
    return true;
  }

  sendArmCommand(cmdName) {
    if (!this.client?.connected) return false;
    this.client.publish(
      APP_CONFIG.mqtt.topics.cmd,
      JSON.stringify({ cmd: cmdName, ts: Date.now() }),
      { qos: 0 },
    );
    return true;
  }

  publishSignal(type, payload = {}) {
    if (!this.client?.connected) return;
    this.client.publish(
      APP_CONFIG.mqtt.topics.cctvSignal,
      JSON.stringify({ from: this.role, type, payload }),
      { qos: 0 },
    );
  }

  // --- OPERATOR: Minta stream WebRTC ke HP ---
  requestCctvStream() {
    this.publishSignal("request-offer");
  }

  // --- HP CCTV: Mulai kamera & siap melayani WebRTC / Fallback ---
  async startPhoneCamera(videoEl, facingMode = "environment") {
    if (this.localStream)
      this.localStream.getTracks().forEach((tr) => tr.stop());
    this.localStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24 },
      },
      audio: false,
    });
    videoEl.srcObject = this.localStream;
    if ("wakeLock" in navigator) {
      try {
        await navigator.wakeLock.request("screen");
      } catch (_) {}
    }
    this.publishSignal("cam-ready");
  }

  toggleFallbackStream(videoEl) {
    this.fallbackActive = !this.fallbackActive;
    clearInterval(this.fallbackTimer);
    if (this.fallbackActive) {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 240;
      const ctx = c.getContext("2d");
      this.fallbackTimer = setInterval(() => {
        if (!this.client?.connected || videoEl.readyState < 2) return;
        ctx.drawImage(videoEl, 0, 0, 320, 240);
        this.client.publish(
          APP_CONFIG.mqtt.topics.cctvFrame,
          c.toDataURL("image/jpeg", 0.52),
          { qos: 0 },
        );
      }, 170); // ~6 FPS anti-firewall kampus
    }
    return this.fallbackActive;
  }

  async handleSignal(msg) {
    if (msg.from === this.role) return;

    // HP menerima permintaan -> buat WebRTC Offer
    if (
      this.role === "cctv" &&
      msg.type === "request-offer" &&
      this.localStream
    ) {
      if (this.pc) this.pc.close();
      this.pc = new RTCPeerConnection(RTC_CFG);
      this.localStream
        .getTracks()
        .forEach((tr) => this.pc.addTrack(tr, this.localStream));
      this.pc.onicecandidate = (e) => {
        if (e.candidate) this.publishSignal("ice", e.candidate);
      };
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      this.publishSignal("offer", offer);
    }

    // Operator melihat HP baru online -> minta offer
    if (this.role === "operator" && msg.type === "cam-ready") {
      this.requestCctvStream();
    }

    // Operator menerima Offer -> kirim Answer & tampilkan video
    if (this.role === "operator" && msg.type === "offer") {
      if (this.pc) this.pc.close();
      this.pc = new RTCPeerConnection(RTC_CFG);
      this.pc.ontrack = (e) => this.handlers.onCctvWebRtcStream?.(e.streams[0]);
      this.pc.onicecandidate = (e) => {
        if (e.candidate) this.publishSignal("ice", e.candidate);
      };
      await this.pc.setRemoteDescription(
        new RTCSessionDescription(msg.payload),
      );
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      this.publishSignal("answer", answer);
    }

    // HP menerima Answer
    if (this.role === "cctv" && msg.type === "answer" && this.pc) {
      await this.pc.setRemoteDescription(
        new RTCSessionDescription(msg.payload),
      );
    }

    // Tukar ICE Candidate
    if (msg.type === "ice" && this.pc && msg.payload) {
      await this.pc.addIceCandidate(new RTCIceCandidate(msg.payload));
    }
  }

  disconnect() {
    clearInterval(this.fallbackTimer);
    if (this.pc) this.pc.close();
    if (this.localStream) this.localStream.getTracks().forEach((t) => t.stop());
    if (this.client) this.client.end(true);
  }
}
