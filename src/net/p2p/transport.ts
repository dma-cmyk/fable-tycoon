// Serverless peer transport: encrypted MQTT over WSS with a per-peer WebRTC DataChannel upgrade.
//
// MQTT carries everything through public brokers (fallback chain). Every payload is AES-GCM
// encrypted with a key derived from the room id, so a wildcard subscriber cannot read state/chat.
// When two peers can reach each other directly, targeted messages switch to an ordered DataChannel
// and fall back to MQTT if it closes.

import mqtt from 'mqtt';
import type { MqttClient } from 'mqtt';
import type { ClientMsg, LobbyView, ServerMsg } from '../protocol';
import { decryptPayload, deriveRoomKey, encryptPayload, roomHash } from './crypto';
import { publicKeyFingerprint, signData, verifyData } from './identity';
import type { ClientIdentity } from './identity';
import type { SeatRosterCert, TransferProof } from '../authority';

export const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
] as const;

const TOPIC_PREFIX = 'fable-tycoon-v1';
const MAX_PAYLOAD_CHARS = 56_000;
const CHUNK_CHARS = 48_000;
const DEDUP_LIMIT = 256;
const PART_TIMEOUT_MS = 15_000;
const PEER_ACTIVE_TTL_MS = 25_000;

export function isEphemeralProbePeer(peerId: string): boolean {
  return peerId.startsWith('probe_');
}

export interface PeerCountEntry {
  peerId: string;
  lastSeen: number;
  dcOpen: boolean;
  fingerprint: string | null;
}

/**
 * Lobby display only: counts distinct active remote peers, collapsing probe peers, stale entries
 * and reconnects that share a cryptographic fingerprint. Never used for routing or liveness.
 */
export function countUniquePeers(
  entries: Iterable<PeerCountEntry>,
  now: number,
  selfPeerId: string,
  ttlMs = PEER_ACTIVE_TTL_MS,
): { p2p: number; relay: number } {
  const buckets = new Map<string, boolean>();
  for (const entry of entries) {
    if (!entry.peerId || entry.peerId === selfPeerId || isEphemeralProbePeer(entry.peerId)) continue;
    if (!entry.dcOpen && now - entry.lastSeen > ttlMs) continue;
    const key = entry.fingerprint ? `fp:${entry.fingerprint}` : `id:${entry.peerId}`;
    buckets.set(key, (buckets.get(key) ?? false) || entry.dcOpen);
  }
  let p2p = 0;
  let relay = 0;
  for (const isP2p of buckets.values()) {
    if (isP2p) p2p += 1;
    else relay += 1;
  }
  return { p2p, relay };
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

export type TransportStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

/** Non-gameplay messages that ride the same encrypted relay as ClientMsg / ServerMsg. */
export type P2PControl =
  | {
      k: 'hb';
      hostPeerId: string;
      seat: number | null;
      hostSeat: number | null;
      seatKeys: Record<string, string>;
      /** Additive: CPU seats that may still be reclaimed by their previous human key. */
      reclaimKeys?: Record<string, string>;
      reportVotes: Record<string, string[]>;
      lobby: LobbyView;
      seq: number;
      gen: number;
      connectedHumans: number;
      stateHash: string;
      broker: string | null;
      /** Signed roster of human seat keys from the initial host (anchors transfer proofs). */
      rosterCert?: SeatRosterCert;
      /** Signed transfer proof so offline guests rejoining from an old invite URL can verify the successor. */
      transferProof?: TransferProof;
      /** Elapsed ms since the current decision started on the host (relative; clock-skew safe). */
      turnElapsedMs?: number;
      at: number;
    }
  | {
      k: 'host';
      hostPeerId: string;
      seat: number | null;
      hostSeat: number | null;
      seatKeys: Record<string, string>;
      /** Additive: CPU seats that may still be reclaimed by their previous human key. */
      reclaimKeys?: Record<string, string>;
      reportVotes: Record<string, string[]>;
      lobby: LobbyView;
      seq: number;
      gen: number;
      connectedHumans: number;
      stateHash: string;
      broker: string | null;
      rosterCert?: SeatRosterCert;
      transferProof?: TransferProof;
      /** Elapsed ms since the current decision started on the host (relative; clock-skew safe). */
      turnElapsedMs?: number;
      at: number;
    }
  | {
      k: 'presence';
      peerId: string;
      seat: number | null;
      /** The single host this client currently follows (fingerprint + generation). */
      following: { hostFp: string; gen: number } | null;
      at: number;
    }
  | { k: 'host_probe'; from: string; at: number }
  | {
      k: 'host_ack';
      hostPeerId: string;
      gen: number;
      seat: number | null;
      hostFp: string;
      /** Optional signed transfer approval (for building a verifiable TransferProof). */
      transferSig?: string;
      pub?: JsonWebKey;
      at: number;
    }
  | {
      k: 'report_vote';
      voteId: string;
      target: number;
      voter: string;
      gen: number;
      /** Fingerprint of the host that accepted the vote (receivers verify before applying). */
      hostFp: string;
      at: number;
    }
  | { k: 'report_vote_ack'; voteId: string; gen: number; voter: string }
  | {
      k: 'gen_bump';
      hostPeerId: string;
      from: string;
      /** Lowest generation the requester has seen; the authority must announce above it. */
      gen: number;
      at: number;
    }
  | { k: 'probe'; at: number }
  | { k: 'probeAck'; at: number }
  | { k: 'resync' }
  /**
   * Host -> guest: "prove your version". A restarted/migrated host has no per-peer version record,
   * so it asks each known peer to send a fresh hello instead of proxying one on the peer's behalf.
   */
  | { k: 'rehello'; hostPeerId: string; hostFp: string; at: number }
  | { k: 'bye' };

export type P2PMessage = ClientMsg | ServerMsg | P2PControl;

export function isP2PControl(message: P2PMessage): message is P2PControl {
  return 'k' in message;
}

interface WireEnvelope {
  f: string;
  id: string;
  body: string;
  z?: boolean;
  p?: number;
  n?: number;
  /** Base64 ECDSA-P256 signature over `${f}\n${id}\n${z?1:0}\n${body}`. */
  sig?: string;
  /** Sender public JWK. The receiver pins fingerprints per seat/host. */
  pk?: JsonWebKey;
}

type RtcSignal =
  | { k: 'rtc'; kind: 'offer' | 'answer'; sdp: { type: 'offer' | 'answer'; sdp: string } }
  | { k: 'rtc'; kind: 'ice'; candidate: RTCIceCandidateInit };

type WirePayload = { k: 'app'; msg: P2PMessage } | RtcSignal;

interface PeerState {
  lastSeen: number;
  /** Last verified sender fingerprint (lobby peer-count dedup only). */
  fingerprint: string | null;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  dcOpen: boolean;
  offerSent: boolean;
  remoteSet: boolean;
  candidates: RTCIceCandidateInit[];
  offerFailures: number;
  nextOfferAt: number;
}

interface InboundParts {
  from: string;
  z: boolean;
  n: number;
  parts: Map<number, string>;
  timer: ReturnType<typeof setTimeout>;
}

export interface MqttTransportOptions {
  /** Required: every relayed payload is signed with this P-256 identity. */
  identity: ClientIdentity;
  brokers?: readonly string[];
  /** Node tests set this: RTCPeerConnection does not exist in Node anyway, but explicit is clearer. */
  disableWebRtc?: boolean;
  /**
   * Extra broker connections kept in parallel (hosts use 2 so a guest on ANY public broker can still
   * hear them). Every publish goes to all connected clients; inbound dedupe by envelope id makes
   * the overlap harmless.
   */
  redundantBrokers?: number;
  connectTimeoutMs?: number;
  log?: (message: string, detail?: unknown) => void;
}

export interface P2PTransport {
  readonly peerId: string;
  connect(roomId: string): Promise<void>;
  send(peerId: string, message: P2PMessage): Promise<void>;
  broadcast(message: P2PMessage): Promise<void>;
  onMessage(listener: (from: string, message: P2PMessage, fingerprint: string) => void): () => void;
  onStatus(listener: (status: TransportStatus) => void): () => void;
  status(): TransportStatus;
  broker(): string | null;
  p2pPeers(): number;
  relayPeers(): number;
  close(): Promise<void>;
}

function randomToken(length: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  for (let i = 0; i < length; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

function isEnvelope(value: unknown): value is WireEnvelope {
  return (
    !!value &&
    typeof value === 'object' &&
    'f' in value &&
    typeof value.f === 'string' &&
    'id' in value &&
    typeof value.id === 'string' &&
    'body' in value &&
    typeof value.body === 'string'
  );
}

function isWirePayload(value: unknown): value is WirePayload {
  if (!value || typeof value !== 'object' || !('k' in value)) return false;
  if (value.k === 'app') {
    return 'msg' in value && !!value.msg && typeof value.msg === 'object';
  }
  return value.k === 'rtc';
}

function isP2PMessage(value: unknown): value is P2PMessage {
  if (!value || typeof value !== 'object') return false;
  if ('t' in value && typeof value.t === 'string') return true;
  return 'k' in value && typeof value.k === 'string';
}

export class MqttTransport implements P2PTransport {
  readonly peerId: string;
  private readonly options: MqttTransportOptions;
  private readonly log: (message: string, detail?: unknown) => void;
  private client: MqttClient | null = null;
  private mirrors = new Map<string, MqttClient>();
  private mirrorTimer: unknown = null;
  private mirrorInFlight = false;
  private mirrorRetryNeeded = false;
  private redundantBrokers = 0;
  private brokerUrl: string | null = null;
  private brokerList: readonly string[] = [];
  private brokerIndex = 0;
  private failoverTimer: unknown = null;
  private failoverInFlight = false;
  private root = '';
  private roomTopic = '';
  private inboxTopic = '';
  private key: CryptoKey | null = null;
  private connectionStatus: TransportStatus = 'connecting';
  private statusListeners = new Set<(status: TransportStatus) => void>();
  private messageListeners = new Set<
    (from: string, message: P2PMessage, fingerprint: string) => void
  >();
  private peers = new Map<string, PeerState>();
  private parts = new Map<string, InboundParts>();
  private seenIds = new Set<string>();
  private seenOrder: string[] = [];
  private counter = 0;
  private outbox: Promise<void> = Promise.resolve();
  private inbound: Promise<void> = Promise.resolve();
  private offlineQueue: { topic: string; chunks: WireEnvelope[] }[] = [];
  private closed = false;
  private blockedPeers = new Set<string>();

  constructor(peerId: string, options: MqttTransportOptions) {
    this.peerId = peerId;
    this.options = options;
    this.redundantBrokers = Math.max(0, options.redundantBrokers ?? 0);
    this.log = options.log ?? (() => {});
  }

  status(): TransportStatus {
    return this.connectionStatus;
  }

  broker(): string | null {
    return this.brokerUrl;
  }

  mirrorBrokers(): string[] {
    return [...this.mirrors.keys()];
  }

  /**
   * Dynamically raise mirror broker count (e.g. when a guest promotes to host and must cover
   * every public broker so guests stranded on a 3rd broker can reach the new authority).
   */
  setRedundantBrokers(wanted: number, brokers?: readonly string[]): void {
    const nextWanted = Math.max(0, wanted);
    this.redundantBrokers = nextWanted;
    if (brokers && brokers.length > 0) {
      const merged = [...this.brokerList];
      for (const broker of brokers) {
        if (!merged.includes(broker)) merged.push(broker);
      }
      this.brokerList = merged;
    }
    if (this.closed || !this.key || this.mirrors.size >= nextWanted) return;
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer as number);
      this.mirrorTimer = null;
    }
    if (this.mirrorInFlight) {
      this.mirrorRetryNeeded = true;
      return;
    }
    this.ensureMirrors();
  }

  p2pPeers(): number {
    return this.peerCounts().p2p;
  }

  relayPeers(): number {
    return this.peerCounts().relay;
  }

  private peerCounts(): { p2p: number; relay: number } {
    const entries: PeerCountEntry[] = [];
    for (const [peerId, peer] of this.peers) {
      entries.push({ peerId, lastSeen: peer.lastSeen, dcOpen: peer.dcOpen, fingerprint: peer.fingerprint });
    }
    return countUniquePeers(entries, Date.now(), this.peerId);
  }

  onStatus(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onMessage(listener: (from: string, message: P2PMessage, fingerprint: string) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  async connect(roomId: string): Promise<void> {
    if (this.closed) throw new Error('transport is closed');
    this.root = `${TOPIC_PREFIX}/${await roomHash(roomId)}`;
    this.roomTopic = `${this.root}/room`;
    this.inboxTopic = `${this.root}/${this.peerId}`;
    this.key = await deriveRoomKey(roomId);

    const brokers = [...new Set(this.options.brokers ?? DEFAULT_BROKERS)];
    this.brokerList = brokers;
    let lastError: unknown = null;
    for (let index = 0; index < brokers.length; index += 1) {
      const broker = brokers[index];
      try {
        const client = await this.openClient(broker);
        if (this.closed) {
          client.end(true);
          throw new Error('transport closed during connect');
        }
        this.client = client;
        this.brokerUrl = broker;
        this.brokerIndex = index;
        this.attachClient(client);
        await this.subscribe(client);
        this.setStatus('open');
        this.flushOfflineQueue();
        this.log(`connected to ${broker} as ${this.peerId}`);
        this.ensureMirrors();
        return;
      } catch (error) {
        lastError = error;
        this.log(`broker failed: ${broker}`, error);
      }
    }
    this.setStatus('closed');
    throw lastError instanceof Error ? lastError : new Error('all MQTT brokers unreachable');
  }

  private openClient(broker: string): Promise<MqttClient> {
    const { promise, resolve: done, reject: fail } = Promise.withResolvers<MqttClient>();
    const timeoutMs = this.options.connectTimeoutMs ?? 5_000;
    let settled = false;
    const client = mqtt.connect(broker, {
      clientId: `fable_${randomToken(12)}`,
      clean: true,
      connectTimeout: timeoutMs,
      keepalive: 25,
      reconnectPeriod: 2_500,
      protocolVersion: 4,
    });
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.off('connect', onConnect);
      client.off('error', onError);
      if (error) {
        try {
          client.end(true);
        } catch {
          // ignore
        }
        fail(error);
      } else {
        done(client);
      }
    };
    const onConnect = (): void => finish(null);
    const onError = (error: Error): void => finish(error);
    const timer = setTimeout(() => finish(new Error('broker connect timeout')), timeoutMs + 500);
    client.once('connect', onConnect);
    client.once('error', onError);
    return promise;
  }

  /** Extra broker connections for hosts: a guest that landed on another public broker still hears us. */
  private ensureMirrors(): void {
    const wanted = this.redundantBrokers;
    if (wanted <= 0 || this.closed) return;
    if (this.mirrorTimer !== null) return;
    void this.connectMirrors();
  }

  private async connectMirrors(): Promise<void> {
    if (this.mirrorInFlight || this.closed) return;
    this.mirrorInFlight = true;
    try {
      const candidates = this.brokerList.filter(
        (broker) => broker !== this.brokerUrl && !this.mirrors.has(broker),
      );
      for (const broker of candidates) {
        if (this.closed) return;
        if (this.mirrors.size >= this.redundantBrokers) return;
        if (broker === this.brokerUrl || this.mirrors.has(broker)) continue;
        try {
          const client = await this.openClient(broker);
          if (this.closed || broker === this.brokerUrl || this.mirrors.has(broker)) {
            client.end(true);
            continue;
          }
          this.mirrors.set(broker, client);
          this.attachMirror(broker, client);
          await this.subscribe(client);
          this.log(`mirror connected to ${broker}`);
        } catch (error) {
          this.log(`mirror failed: ${broker}`, error);
        }
      }
    } finally {
      this.mirrorInFlight = false;
      if (this.closed) return;
      if (this.mirrorRetryNeeded) {
        this.mirrorRetryNeeded = false;
        if (this.mirrors.size < this.redundantBrokers) {
          this.ensureMirrors();
          return;
        }
      }
      if (this.mirrors.size < this.redundantBrokers) {
        // Public brokers are flaky; keep trying the missing mirrors with a bounded backoff.
        if (this.mirrorTimer !== null) clearTimeout(this.mirrorTimer as number);
        this.mirrorTimer = setTimeout(() => {
          this.mirrorTimer = null;
          this.ensureMirrors();
        }, 15_000);
      }
    }
  }

  private attachMirror(broker: string, client: MqttClient): void {
    client.on('message', (_topic: string, payload: Uint8Array) => {
      if (this.closed || this.mirrors.get(broker) !== client) return;
      this.handleWire(payload.toString());
    });
    const drop = (): void => {
      if (this.mirrors.get(broker) !== client) return;
      this.mirrors.delete(broker);
      // Explicitly end the dropped mirror so mqtt.js reconnectPeriod does not keep a zombie
      // duplicate connection alive in the background while ensureMirrors opens a replacement.
      try {
        client.end(true);
      } catch {
        // ignore
      }
      if (this.closed) return;
      this.scheduleMirrorRetry();
      this.recomputeStatus();
    };
    client.on('close', drop);
    client.on('offline', drop);
    client.on('connect', () => {
      if (this.closed || this.mirrors.get(broker) !== client) return;
      void this.subscribe(client)
        .then(() => {
          if (this.closed || this.mirrors.get(broker) !== client) return;
          this.recomputeStatus();
          this.flushOfflineQueue();
        })
        .catch((error) => {
          if (!this.closed && this.mirrors.get(broker) === client) {
            this.log(`mirror subscribe failed: ${broker}`, error);
          }
        });
    });
    client.on('error', (error: Error) => {
      if (this.closed || this.mirrors.get(broker) !== client) return;
      this.log('mirror mqtt error', error);
    });
  }

  private scheduleMirrorRetry(): void {
    if (this.closed || this.mirrorTimer !== null) return;
    this.mirrorTimer = setTimeout(() => {
      this.mirrorTimer = null;
      this.ensureMirrors();
    }, 15_000);
  }

  private connectedClients(): MqttClient[] {
    const clients: MqttClient[] = [];
    if (this.client?.connected) clients.push(this.client);
    for (const client of this.mirrors.values()) if (client.connected) clients.push(client);
    return clients;
  }

  private recomputeStatus(): void {
    if (this.closed) return;
    const connected = this.connectedClients();
    if (connected.length > 0) {
      this.setStatus('open');
      return;
    }
    const hasClient = this.client !== null || this.mirrors.size > 0;
    this.setStatus(hasClient ? 'reconnecting' : 'closed');
  }

  private attachClient(client: MqttClient): void {
    client.on('message', (_topic: string, payload: Uint8Array) => {
      if (this.closed || this.client !== client) return;
      this.handleWire(payload.toString());
    });
    client.on('close', () => {
      if (this.closed || this.client !== client) return;
      // A live mirror still carries traffic for every room member: only report reconnecting when
      // NO broker connection is usable.
      this.recomputeStatus();
      this.scheduleFailover();
    });
    client.on('offline', () => {
      if (this.closed || this.client !== client) return;
      this.recomputeStatus();
      this.scheduleFailover();
    });
    client.on('connect', () => {
      if (this.closed || this.client !== client) return;
      this.clearFailover();
      void this.subscribe(client).then(() => {
        if (this.closed || this.client !== client) return;
        this.recomputeStatus();
        this.flushOfflineQueue();
      });
    });
    client.on('error', (error: Error) => {
      if (this.closed || this.client !== client) return;
      this.log('mqtt error', error);
    });
  }

  private subscribe(client: MqttClient): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.key) {
        reject(new Error('transport not initialised'));
        return;
      }
      client.subscribe([this.roomTopic, this.inboxTopic], { qos: 1 }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  private scheduleFailover(): void {
    if (this.closed || this.failoverTimer !== null) return;
    this.failoverTimer = setTimeout(() => {
      this.failoverTimer = null;
      void this.failoverToNextBroker();
    }, 5_000);
  }

  private clearFailover(): void {
    if (this.failoverTimer === null) return;
    clearTimeout(this.failoverTimer as number);
    this.failoverTimer = null;
  }

  private async failoverToNextBroker(): Promise<void> {
    if (this.closed || this.failoverInFlight) return;
    if (this.client?.connected) return;
    if (this.brokerList.length === 0) return;
    this.failoverInFlight = true;
    try {
      const old = this.client;
      this.client = null;
      try {
        old?.end(true);
      } catch {
        // ignore
      }
      this.brokerIndex = (this.brokerIndex + 1) % this.brokerList.length;
      const broker = this.brokerList[this.brokerIndex];
      this.log(`mqtt failover to ${broker}`);
      const existingMirror = this.mirrors.get(broker);
      if (existingMirror) {
        this.mirrors.delete(broker);
        if (existingMirror.connected) {
          // Promote the already-connected mirror to primary instead of opening a duplicate socket.
          existingMirror.removeAllListeners();
          this.client = existingMirror;
          this.brokerUrl = broker;
          this.attachClient(existingMirror);
          await this.subscribe(existingMirror);
          this.setStatus('open');
          this.flushOfflineQueue();
          this.ensureMirrors();
          return;
        }
        try {
          existingMirror.end(true);
        } catch {
          // ignore
        }
      }
      const client = await this.openClient(broker);
      if (this.closed) {
        client.end(true);
        return;
      }
      // If a mirror connected to `broker` concurrently during openClient, drop the duplicate mirror.
      const dupMirror = this.mirrors.get(broker);
      if (dupMirror) {
        this.mirrors.delete(broker);
        try {
          dupMirror.end(true);
        } catch {
          // ignore
        }
      }
      this.client = client;
      this.brokerUrl = broker;
      this.attachClient(client);
      await this.subscribe(client);
      this.setStatus('open');
      this.flushOfflineQueue();
      this.ensureMirrors();
    } catch (error) {
      this.log('mqtt failover failed', error);
      this.scheduleFailover();
    } finally {
      this.failoverInFlight = false;
    }
  }

  /** Test seam: drop inbound envelopes from selected peers (per-side partition). */
  setBlockedPeersForTests(peerIds: readonly string[]): void {
    this.blockedPeers = new Set(peerIds);
  }

  /** Test seam: tear down the live MQTT client without touching DataChannels. */
  debugKillMqttForTests(): void {
    const client = this.client;
    this.client = null;
    try {
      client?.end(true);
    } catch {
      // ignore
    }
    this.setStatus('reconnecting');
  }

  /** Test seam: run the broker rotation immediately. */
  async debugFailoverForTests(): Promise<void> {
    await this.failoverToNextBroker();
  }

  private setStatus(status: TransportStatus): void {
    if (this.connectionStatus === status) return;
    this.connectionStatus = status;
    for (const listener of this.statusListeners) listener(status);
  }

  send(peerId: string, message: P2PMessage): Promise<void> {
    this.touch(peerId);
    this.maybeOffer(peerId);
    return this.enqueue(async () => {
      const chunks = await this.encode({ k: 'app', msg: message });
      // Always keep one relay copy: a DataChannel can be "open" on the sender while the other side
      // has not flushed its open event yet (observed in WebKit). Envelope-id dedup makes the
      // duplicate harmless, and when MQTT is down the copy is queued for flush.
      this.publishChunks(this.topicFor(peerId), chunks);
      const peer = this.peers.get(peerId);
      if (peer?.dcOpen && peer.dc && peer.dc.readyState === 'open') {
        this.sendChunks(peerId, chunks, peer.dc);
      }
    });
  }

  broadcast(message: P2PMessage): Promise<void> {
    return this.enqueue(async () => {
      const chunks = await this.encode({ k: 'app', msg: message });
      // One relay copy reaches every room member (including peers not yet upgraded/known); the
      // direct copies below cut latency for DataChannel peers. Envelope ids dedup the duplicates.
      this.publishChunks(this.roomTopic, chunks);
      for (const [peerId, peer] of this.peers) {
        if (peer.dcOpen && peer.dc && peer.dc.readyState === 'open') {
          this.sendChunks(peerId, chunks, peer.dc);
        }
      }
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.outbox.then(task).catch((error) => {
      this.log('outbound message failed', error);
    });
    this.outbox = next;
    return next;
  }

  private topicFor(peerId: string): string {
    return `${this.root}/${peerId}`;
  }

  private async encode(payload: WirePayload): Promise<WireEnvelope[]> {
    if (!this.key) throw new Error('transport is not connected');
    const encrypted = await encryptPayload(this.key, payload);
    this.counter += 1;
    const id = `${this.peerId.slice(0, 8)}-${Date.now().toString(36)}-${this.counter}`;
    const signed = `${this.peerId}\n${id}\n${encrypted.z ? '1' : '0'}\n${encrypted.body}`;
    const sig = await signData(this.options.identity, signed);
    const base = {
      f: this.peerId,
      id,
      ...(encrypted.z ? { z: true } : {}),
      sig,
      pk: this.options.identity.publicJwk,
    };
    if (encrypted.body.length <= MAX_PAYLOAD_CHARS) {
      return [{ ...base, body: encrypted.body }];
    }
    const chunks: WireEnvelope[] = [];
    const total = Math.ceil(encrypted.body.length / CHUNK_CHARS);
    for (let i = 0; i < total; i += 1) {
      chunks.push({
        ...base,
        body: encrypted.body.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS),
        p: i,
        n: total,
      });
    }
    return chunks;
  }

  private publishChunks(topic: string, chunks: WireEnvelope[], alreadyEncoded = false): void {
    const clients = this.connectedClients();
    if (clients.length === 0) {
      this.offlineQueue.push({ topic, chunks });
      if (this.offlineQueue.length > 500) this.offlineQueue.shift();
      return;
    }
    // Publish to EVERY broker this peer is attached to. Each envelope id is unique per send, so a
    // receiver on one broker sees it once; a receiver subscribed to two brokers dedupes by id.
    void alreadyEncoded;
    for (const client of clients) {
      for (const chunk of chunks) {
        client.publish(topic, JSON.stringify(chunk), { qos: 1 });
      }
    }
  }

  private flushOfflineQueue(): void {
    const clients = this.connectedClients();
    if (clients.length === 0 || this.offlineQueue.length === 0) return;
    const queued = this.offlineQueue;
    this.offlineQueue = [];
    for (const entry of queued) {
      for (const client of clients) {
        for (const chunk of entry.chunks) {
          client.publish(entry.topic, JSON.stringify(chunk), { qos: 1 });
        }
      }
    }
  }

  private sendChunks(peerId: string, chunks: WireEnvelope[], dc: RTCDataChannel): void {
    if (dc.bufferedAmount > 256 * 1024) {
      this.publishChunks(this.topicFor(peerId), chunks);
      return;
    }
    try {
      for (const chunk of chunks) dc.send(JSON.stringify(chunk));
    } catch (error) {
      this.log('data channel send failed; falling back to relay', error);
      this.publishChunks(this.topicFor(peerId), chunks);
    }
  }

  private handleWire(raw: string): void {
    let envelope: WireEnvelope;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isEnvelope(parsed)) return;
      envelope = parsed;
    } catch {
      return;
    }
    if (envelope.f === this.peerId || this.blockedPeers.has(envelope.f)) return;
    this.touch(envelope.f);

    if (typeof envelope.n === 'number' && envelope.n > 1) {
      const existing = this.parts.get(envelope.id);
      const entry =
        existing ??
        ({
          from: envelope.f,
          z: envelope.z === true,
          n: envelope.n,
          parts: new Map<number, string>(),
          timer: setTimeout(() => this.parts.delete(envelope.id), PART_TIMEOUT_MS),
        } satisfies InboundParts);
      if (!existing) this.parts.set(envelope.id, entry);
      if (typeof envelope.p === 'number') entry.parts.set(envelope.p, envelope.body);
      if (entry.parts.size < entry.n) return;
      clearTimeout(entry.timer);
      this.parts.delete(envelope.id);
      const body: string[] = [];
      for (let i = 0; i < entry.n; i += 1) {
        const part = entry.parts.get(i);
        if (part === undefined) return;
        body.push(part);
      }
      void this.queueDispatch(
        envelope.f,
        envelope.id,
        body.join(''),
        entry.z,
        envelope.sig,
        envelope.pk,
      );
      return;
    }
    void this.queueDispatch(
      envelope.f,
      envelope.id,
      envelope.body,
      envelope.z === true,
      envelope.sig,
      envelope.pk,
    );
  }

  private queueDispatch(
    from: string,
    id: string,
    body: string,
    compressed: boolean,
    signature: string | undefined,
    publicJwk: JsonWebKey | undefined,
  ): Promise<void> {
    const next = this.inbound
      .then(() => this.decodeAndDispatch(from, id, body, compressed, signature, publicJwk))
      .catch((error) => this.log('inbound message failed', error));
    this.inbound = next;
    return next;
  }

  private async decodeAndDispatch(
    from: string,
    id: string,
    body: string,
    compressed: boolean,
    signature: string | undefined,
    publicJwk: JsonWebKey | undefined,
  ): Promise<void> {
    if (!signature || !publicJwk) {
      this.log(`drop ${from}/${id}: unsigned envelope`);
      return;
    }
    const signed = `${from}\n${id}\n${compressed ? '1' : '0'}\n${body}`;
    if (!(await verifyData(publicJwk, signature, signed))) {
      this.log(`drop ${from}/${id}: invalid ECDSA signature`);
      return;
    }
    const fingerprint = await publicKeyFingerprint(publicJwk);
    if (this.seenIds.has(id)) return;
    this.remember(id);
    if (!this.key) return;
    let decoded: unknown;
    try {
      decoded = await decryptPayload(this.key, body, compressed);
    } catch (error) {
      this.log(`drop ${from}/${id}: decrypt/decompress failed`, error);
      return;
    }
    if (!isWirePayload(decoded)) return;
    if (decoded.k === 'rtc') {
      await this.handleSignal(from, decoded);
      return;
    }
    if (!isP2PMessage(decoded.msg)) return;
    this.touch(from).fingerprint = fingerprint;
    this.maybeOffer(from);
    for (const listener of this.messageListeners) listener(from, decoded.msg, fingerprint);
  }

  private remember(id: string): void {
    this.seenIds.add(id);
    this.seenOrder.push(id);
    while (this.seenOrder.length > DEDUP_LIMIT) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenIds.delete(oldest);
    }
  }

  private touch(peerId: string): PeerState {
    let peer = this.peers.get(peerId);
    if (!peer) {
      peer = {
        lastSeen: Date.now(),
        fingerprint: null,
        pc: null,
        dc: null,
        dcOpen: false,
        offerSent: false,
        remoteSet: false,
        candidates: [],
        offerFailures: 0,
        nextOfferAt: 0,
      };
      this.peers.set(peerId, peer);
    }
    peer.lastSeen = Date.now();
    return peer;
  }

  // ---------------------------------------------------------------- WebRTC

  private rtcAvailable(): boolean {
    return this.options.disableWebRtc !== true && typeof RTCPeerConnection === 'function';
  }

  private maybeOffer(peerId: string): void {
    if (!this.rtcAvailable() || this.peerId >= peerId) return;
    const peer = this.touch(peerId);
    if (peer.pc || peer.offerSent || Date.now() < peer.nextOfferAt) return;
    peer.offerSent = true;
    void this.createOffer(peerId);
  }

  private createPeer(peerId: string): RTCPeerConnection {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const peer = this.touch(peerId);
    peer.pc = pc;
    pc.onicecandidate = (event) => {
      if (event.candidate) void this.sendSignal(peerId, { k: 'rtc', kind: 'ice', candidate: event.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.teardownPc(peerId, pc.connectionState === 'failed');
      }
    };
    return pc;
  }

  private async createOffer(peerId: string): Promise<void> {
    try {
      const pc = this.createPeer(peerId);
      const dc = pc.createDataChannel('fable-tycoon', { ordered: true });
      this.attachDataChannel(peerId, dc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.sendSignal(peerId, {
        k: 'rtc',
        kind: 'offer',
        sdp: { type: 'offer', sdp: pc.localDescription?.sdp ?? '' },
      });
    } catch (error) {
      this.log('webrtc offer failed', error);
      this.teardownPc(peerId, true);
    }
  }

  private async sendSignal(peerId: string, signal: RtcSignal): Promise<void> {
    // Signaling always rides MQTT; the DataChannel does not exist yet (or is falling back).
    await this.enqueue(async () => {
      const chunks = await this.encode(signal);
      this.publishChunks(this.topicFor(peerId), chunks);
    });
  }

  private async handleSignal(from: string, signal: RtcSignal): Promise<void> {
    if (!this.rtcAvailable()) return;
    const peer = this.touch(from);
    try {
      if (signal.kind === 'offer') {
        this.teardownPc(from, false);
        const fresh = this.touch(from);
        const pc = this.createPeer(from);
        pc.ondatachannel = (event) => {
          if (event.channel) this.attachDataChannel(from, event.channel);
        };
        await pc.setRemoteDescription(signal.sdp);
        fresh.remoteSet = true;
        for (const candidate of fresh.candidates.splice(0)) {
          await pc.addIceCandidate(candidate).catch(() => {});
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.sendSignal(from, {
          k: 'rtc',
          kind: 'answer',
          sdp: { type: 'answer', sdp: pc.localDescription?.sdp ?? '' },
        });
        return;
      }
      if (signal.kind === 'answer') {
        // Ignore stale/duplicate answers when no local offer is pending (prevents InvalidStateError storms).
        if (!peer.pc || peer.pc.signalingState !== 'have-local-offer') return;
        await peer.pc.setRemoteDescription(signal.sdp);
        peer.remoteSet = true;
        for (const candidate of peer.candidates.splice(0)) {
          await peer.pc.addIceCandidate(candidate).catch(() => {});
        }
        return;
      }
      if (signal.kind === 'ice') {
        if (!peer.pc || !peer.remoteSet) {
          peer.candidates.push(signal.candidate);
          return;
        }
        await peer.pc.addIceCandidate(signal.candidate).catch(() => {});
      }
    } catch (error) {
      this.log('webrtc signaling failed', error);
      this.teardownPc(from, true);
    }
  }

  private attachDataChannel(peerId: string, dc: RTCDataChannel): void {
    const peer = this.touch(peerId);
    peer.dc = dc;
    dc.onopen = () => {
      peer.dcOpen = true;
      peer.offerFailures = 0;
      peer.nextOfferAt = 0;
      this.log(`p2p channel open: ${peerId}`);
    };
    dc.onclose = () => {
      if (peer.dc === dc) {
        peer.dcOpen = false;
        peer.dc = null;
      }
    };
    dc.onerror = () => {
      if (peer.dc === dc) {
        peer.dcOpen = false;
      }
    };
    dc.onmessage = (event: MessageEvent) => {
      if (typeof event.data === 'string') this.handleWire(event.data);
    };
  }

  private teardownPc(peerId: string, failed = false): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    try {
      peer.dc?.close();
    } catch {
      // ignore
    }
    try {
      peer.pc?.close();
    } catch {
      // ignore
    }
    peer.dc = null;
    peer.pc = null;
    peer.dcOpen = false;
    peer.offerSent = false;
    peer.remoteSet = false;
    peer.candidates = [];
    if (failed) {
      peer.offerFailures += 1;
      const backoffMs = Math.min(60_000, 5_000 * 3 ** Math.min(3, peer.offerFailures - 1));
      peer.nextOfferAt = Date.now() + backoffMs;
    }
  }

  // ---------------------------------------------------------------- teardown

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearFailover();
    for (const entry of this.parts.values()) clearTimeout(entry.timer);
    this.parts.clear();
    for (const peerId of [...this.peers.keys()]) this.teardownPc(peerId);
    this.peers.clear();
    this.messageListeners.clear();
    this.statusListeners.clear();
    const client = this.client;
    this.client = null;
    this.setStatus('closed');
    if (this.mirrorTimer !== null) clearTimeout(this.mirrorTimer as number);
    this.mirrorTimer = null;
    const clients = [...this.mirrors.values()];
    this.mirrors.clear();
    if (client) clients.push(client);
    await Promise.all(
      clients.map(
        (entry) =>
          new Promise<void>((resolve) => {
            try {
              entry.end(false, {}, () => resolve());
            } catch {
              resolve();
            }
            setTimeout(resolve, 500);
          }),
      ),
    );
  }
}