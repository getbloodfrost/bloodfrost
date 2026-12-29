import { ApiError, api, errorMessage, sessionGeneration, sessionSignal } from "./api";
import type { LoginResponse } from "@/types";

interface Descriptor {
  type: "public-key";
  id: string;
  transports: AuthenticatorTransport[];
}

interface Ceremony {
  challenge_id: string;
  challenge: string;
  timeout: number;
}

interface Creation extends Ceremony {
  rp: PublicKeyCredentialRpEntity;
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: PublicKeyCredentialParameters[];
  authenticatorSelection: AuthenticatorSelectionCriteria;
  attestation: AttestationConveyancePreference;
  excludeCredentials: Descriptor[];
}

interface Assertion extends Ceremony {
  rpId: string;
  userVerification: UserVerificationRequirement;
  allowCredentials?: Descriptor[];
}

function decode(value: string) {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function encode(buffer: ArrayBuffer) {
  const binary = Array.from(new Uint8Array(buffer), (b) => String.fromCharCode(b)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function descriptor(value: Descriptor): PublicKeyCredentialDescriptor {
  return { ...value, id: decode(value.id) };
}

function checkSupport() {
  if (!window.isSecureContext) throw new Error("Open Bloodfrost over HTTPS or on localhost to use passkeys.");
  if (!window.PublicKeyCredential || !navigator.credentials) throw new Error("This browser does not support passkeys.");
}

function passkeyError(error: unknown): Error {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") {
      return new Error("The request was cancelled or no matching passkey was found.");
    }
    if (error.name === "InvalidStateError") return new Error("This passkey is already registered.");
    if (error.name === "SecurityError") return new Error("Passkeys are unavailable on this domain.");
  }
  return new Error(errorMessage(error));
}

export async function registerPasskey(name: string) {
  checkSupport();
  const gen = sessionGeneration();
  const signal = sessionSignal();
  const { challenge_id, challenge, user, excludeCredentials, ...options } = await api<Creation>(
    "/api/auth/passkey/register/options", { method: "POST", signal },
  );
  if (sessionGeneration() !== gen) throw new ApiError("Request cancelled", 0, "aborted");
  try {
    const credential = await navigator.credentials.create({
      signal,
      publicKey: {
        ...options,
        challenge: decode(challenge),
        user: { ...user, id: decode(user.id) },
        excludeCredentials: excludeCredentials.map(descriptor),
      },
    }) as PublicKeyCredential | null;
    if (sessionGeneration() !== gen) throw new ApiError("Request cancelled", 0, "aborted");
    if (!credential) throw new Error("No passkey was created.");
    const response = credential.response as AuthenticatorAttestationResponse;
    await api("/api/auth/passkey/register/verify", {
      method: "POST",
      signal,
      body: {
        challenge_id, name,
        response: {
          clientDataJSON: encode(response.clientDataJSON),
          attestationObject: encode(response.attestationObject),
          transports: response.getTransports?.() ?? [],
        },
      },
    });
  } catch (err) {
    throw passkeyError(err);
  }
}

export async function signInWithPasskey(email: string): Promise<LoginResponse> {
  checkSupport();
  const gen = sessionGeneration();
  const signal = sessionSignal();
  const { challenge_id, challenge, allowCredentials, ...options } = await api<Assertion>(
    "/api/auth/passkey/login/options", { method: "POST", auth: false, body: { email }, signal },
  );
  if (sessionGeneration() !== gen) throw new ApiError("Request cancelled", 0, "aborted");
  try {
    const credential = await navigator.credentials.get({
      signal,
      publicKey: { ...options, challenge: decode(challenge), allowCredentials: allowCredentials?.map(descriptor) },
    }) as PublicKeyCredential | null;
    if (sessionGeneration() !== gen) throw new ApiError("Request cancelled", 0, "aborted");
    if (!credential) throw new Error("No matching passkey was found.");
    const response = credential.response as AuthenticatorAssertionResponse;
    return await api<LoginResponse>("/api/auth/passkey/login/verify", {
      method: "POST", auth: false, signal,
      body: {
        challenge_id, credential_id: encode(credential.rawId),
        response: {
          clientDataJSON: encode(response.clientDataJSON),
          authenticatorData: encode(response.authenticatorData),
          signature: encode(response.signature),
          userHandle: response.userHandle ? encode(response.userHandle) : null,
        },
      },
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      throw new Error("This passkey was not accepted. Try another one or use your password.");
    }
    throw passkeyError(err);
  }
}
