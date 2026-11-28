import { newId, newSecret, sha256, type RemoteMcpStore } from "./store.js";
import { isDevAuthAllowed } from "./durable-store.js";
import type { RemoteMcpDevice } from "./types.js";

export interface EnrollmentSession {
  enrollmentId: string;
  userCode: string;
  deviceCode: string;
  label: string;
  subject?: string;
  status: "pending" | "approved" | "denied" | "expired";
  createdAt: string;
  expiresAt: string;
  /** Populated once when approved; returned once to the polling CLI. */
  deviceId?: string;
  deviceToken?: string;
  consumedAt?: string;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;

export class DeviceEnrollmentService {
  private readonly sessions = new Map<string, EnrollmentSession>();
  private readonly byUserCode = new Map<string, string>();

  constructor(private readonly store: RemoteMcpStore) {}

  begin(options?: { label?: string }): {
    enrollmentId: string;
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    expiresIn: number;
    interval: number;
  } {
    this.purgeExpired();
    const enrollmentId = newId("enroll");
    const deviceCode = newSecret(24);
    const userCode = formatUserCode(newSecret(5));
    const now = Date.now();
    const session: EnrollmentSession = {
      enrollmentId,
      userCode,
      deviceCode,
      label: options?.label?.trim() || "local-device",
      status: "pending",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + DEFAULT_TTL_MS).toISOString()
    };
    this.sessions.set(enrollmentId, session);
    this.byUserCode.set(normalizeUserCode(userCode), enrollmentId);
    this.store.record({ type: "device.enrollment_begun", detail: enrollmentId });
    return {
      enrollmentId,
      deviceCode,
      userCode,
      verificationUri: `/device/enroll/verify?user_code=${encodeURIComponent(userCode)}`,
      expiresIn: Math.floor(DEFAULT_TTL_MS / 1000),
      interval: 2
    };
  }

  getByUserCode(userCode: string): EnrollmentSession | undefined {
    this.purgeExpired();
    const id = this.byUserCode.get(normalizeUserCode(userCode));
    return id ? this.sessions.get(id) : undefined;
  }

  getByDeviceCode(deviceCode: string): EnrollmentSession | undefined {
    this.purgeExpired();
    for (const session of this.sessions.values()) {
      if (session.deviceCode === deviceCode) return session;
    }
    return undefined;
  }

  approve(input: { userCode: string; subject: string }): EnrollmentSession {
    const session = this.getByUserCode(input.userCode);
    if (!session) throw new Error("invalid_user_code");
    if (session.status !== "pending") throw new Error(`enrollment_${session.status}`);
    if (Date.parse(session.expiresAt) <= Date.now()) {
      session.status = "expired";
      throw new Error("enrollment_expired");
    }
    if (!input.subject.trim()) throw new Error("subject_required");

    const enrolled = enrollDeviceRecord(this.store, {
      subject: input.subject.trim(),
      label: session.label
    });
    session.status = "approved";
    session.subject = enrolled.subject;
    session.deviceId = enrolled.deviceId;
    session.deviceToken = enrolled.deviceToken;
    this.store.record({
      type: "device.enrollment_approved",
      subject: enrolled.subject,
      deviceId: enrolled.deviceId
    });
    return session;
  }

  deny(userCode: string): void {
    const session = this.getByUserCode(userCode);
    if (!session) throw new Error("invalid_user_code");
    session.status = "denied";
    this.store.record({ type: "device.enrollment_denied", detail: session.enrollmentId });
  }

  /**
   * Poll for completion. Returns credentials exactly once after approval.
   */
  poll(deviceCode: string): {
    status: EnrollmentSession["status"] | "authorization_pending";
    deviceId?: string;
    deviceToken?: string;
    subject?: string;
    label?: string;
  } {
    const session = this.getByDeviceCode(deviceCode);
    if (!session) return { status: "expired" };
    if (session.status === "pending") return { status: "authorization_pending" };
    if (session.status === "denied") return { status: "denied" };
    if (session.status === "expired" || Date.parse(session.expiresAt) <= Date.now()) {
      session.status = "expired";
      return { status: "expired" };
    }
    if (session.status === "approved") {
      if (session.consumedAt || !session.deviceToken || !session.deviceId) {
        return { status: "expired" };
      }
      session.consumedAt = new Date().toISOString();
      const token = session.deviceToken;
      session.deviceToken = undefined;
      return {
        status: "approved",
        deviceId: session.deviceId,
        deviceToken: token,
        subject: session.subject,
        label: session.label
      };
    }
    return { status: session.status };
  }

  /** Direct enrollment for automated tests / authenticated portal (subject already known). */
  enrollDirect(input: {
    subject: string;
    label?: string;
    /** Portal/session-authenticated callers set trusted=true. */
    trusted?: boolean;
  }): {
    deviceId: string;
    deviceToken: string;
    subject: string;
    label: string;
  } {
    if (!input.trusted && !isDevAuthAllowed()) {
      throw new Error("dev_enroll_disabled");
    }
    return enrollDeviceRecord(this.store, input);
  }

  private purgeExpired(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (Date.parse(session.expiresAt) <= now && session.status === "pending") {
        session.status = "expired";
        this.byUserCode.delete(normalizeUserCode(session.userCode));
        this.sessions.delete(id);
      }
    }
  }
}

export function enrollDeviceRecord(
  store: RemoteMcpStore,
  input: { subject: string; label?: string }
): { deviceId: string; deviceToken: string; subject: string; label: string } {
  const subject = input.subject.trim();
  if (!subject) throw new Error("subject_required");
  const deviceToken = newSecret();
  const deviceId = newId("dev");
  const label = input.label?.trim() || "local-device";
  const device: RemoteMcpDevice = {
    deviceId,
    subject,
    label,
    deviceSecretHash: sha256(deviceToken),
    createdAt: new Date().toISOString()
  };
  store.devices.set(deviceId, device);
  store.record({ type: "device.enrolled", subject, deviceId });
  return { deviceId, deviceToken, subject, label };
}

function formatUserCode(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 8);
  const padded = (cleaned + "XXXXXXXX").slice(0, 8);
  return `${padded.slice(0, 4)}-${padded.slice(4)}`;
}

function normalizeUserCode(code: string): string {
  const cleaned = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (cleaned.length < 8) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
}
