import type { WalletAdapter, WalletAdapterProps } from './adapter.js';
import { WalletConfigError } from './errors.js';

/** Key derivation and cipher this feature implements. A later protocol can be added as an optional field. */
export type ShieldedKeysProtocol = 'tspp-v1';

/** Protocol recorded on view grants. Callers do not pass it. */
export const SHIELDED_KEYS_PROTOCOL: ShieldedKeysProtocol = 'tspp-v1';

/**
 * Solana off-chain message format signed to derive TSPP shielded keys:
 * - `'v0'`: 99-byte Solana off-chain v0 message (default).
 * - `'v1'`: 64-byte Solana off-chain v1 message (Anza sRFC 38).
 *
 * `'v0'` and `'v1'` produce distinct shielded identities (`nullifier_pk` and `viewing_sk`).
 * Wallets must fail closed when asked for an unsupported version and never silently fall back.
 */
export type ShieldedDerivationVersion = 'v0' | 'v1';

export const DEFAULT_SHIELDED_DERIVATION_VERSION: ShieldedDerivationVersion = 'v0';

const OFFCHAIN_MESSAGE_MAGIC = new Uint8Array([
    0xff, 0x73, 0x6f, 0x6c, 0x61, 0x6e, 0x61, 0x20, 0x6f, 0x66, 0x66, 0x63, 0x68, 0x61, 0x69, 0x6e,
]);
/** ASCII `"TSPP/derive/v1"` */
const TSPP_DERIVATION_PAYLOAD = new Uint8Array([
    0x54, 0x53, 0x50, 0x50, 0x2f, 0x64, 0x65, 0x72, 0x69, 0x76, 0x65, 0x2f, 0x76, 0x31,
]);
/** `sha256("TSPP/derive/v1")` */
const TSPP_APPLICATION_DOMAIN = new Uint8Array([
    0x1d, 0x32, 0xa8, 0x85, 0x33, 0xaf, 0x12, 0xd3, 0x5e, 0x5a, 0xc6, 0xfc, 0xe8, 0x17, 0xa4, 0xcb, 0x81, 0x0b, 0xcc,
    0x41, 0x15, 0x38, 0x6b, 0x14, 0xa7, 0x8e, 0x8b, 0x2e, 0xf0, 0x9d, 0x86, 0x4c,
]);

/**
 * Build the serialized Solana off-chain derivation message for `tspp-v1`:
 * - `'v0'` (default, 99 bytes): `magic(16) || 0x00 || sha256("TSPP/derive/v1")(32) || 0x00 || 0x01 || signer(32) || 0x0e00 || "TSPP/derive/v1"`
 * - `'v1'` (64 bytes, Anza sRFC 38): `magic(16) || 0x01 || 0x01 || signer(32) || "TSPP/derive/v1"`
 */
export function buildShieldedDerivationMessage(
    signerPublicKey: Uint8Array,
    version: ShieldedDerivationVersion = DEFAULT_SHIELDED_DERIVATION_VERSION
): Uint8Array {
    if (!(signerPublicKey instanceof Uint8Array) || signerPublicKey.length !== 32) {
        throw new WalletConfigError('Signer public key must be 32 bytes');
    }
    if (version === 'v0') {
        const message = new Uint8Array(99);
        message.set(OFFCHAIN_MESSAGE_MAGIC, 0);
        message[16] = 0x00;
        message.set(TSPP_APPLICATION_DOMAIN, 17);
        message[49] = 0x00;
        message[50] = 0x01;
        message.set(signerPublicKey, 51);
        message[83] = TSPP_DERIVATION_PAYLOAD.length & 0xff;
        message[84] = (TSPP_DERIVATION_PAYLOAD.length >> 8) & 0xff;
        message.set(TSPP_DERIVATION_PAYLOAD, 85);
        return message;
    }
    if (version === 'v1') {
        const message = new Uint8Array(64);
        message.set(OFFCHAIN_MESSAGE_MAGIC, 0);
        message[16] = 0x01;
        message[17] = 0x01;
        message.set(signerPublicKey, 18);
        message.set(TSPP_DERIVATION_PAYLOAD, 50);
        return message;
    }
    throw new WalletConfigError('Shielded derivation version must be "v0" or "v1"');
}

export interface GetShieldedPublicKeysInput {
    /** Off-chain derivation message format. Defaults to `'v0'` when omitted. */
    readonly derivationVersion?: ShieldedDerivationVersion;
}

export interface GetShieldedPublicKeysOutput {
    /** 99-byte shielded address: signing identity, nullifier public key, and tagged viewing public key. */
    readonly shieldedAddress: Uint8Array;
    /** 33-byte tagged X25519 viewing public keys held by the wallet, current first. */
    readonly viewingPublicKeys: readonly Uint8Array[];
    /** Off-chain derivation version used to derive these keys. Defaults to `'v0'` when omitted. */
    readonly derivationVersion?: ShieldedDerivationVersion;
}

/** Cipher label of a ciphertext. */
export type ShieldedDecryptLabel = 'transfer' | 'ringDeposit';

export interface ShieldedDecryptRequest {
    readonly ciphertext: Uint8Array;
    /** 33-byte tagged viewing public key of the held key to decrypt with. */
    readonly viewingPublicKey: Uint8Array;
    /** 33-byte tagged transaction viewing public key. */
    readonly txViewingPublicKey: Uint8Array;
    /** 16-byte transaction salt. */
    readonly salt: Uint8Array;
    /** Output slot index, a u32. Zero for a ring deposit. */
    readonly slotIndex: number;
    readonly label: ShieldedDecryptLabel;
}

export interface DecryptShieldedInput {
    readonly requests: readonly ShieldedDecryptRequest[];
    /** Off-chain derivation message format. Defaults to `'v0'` when omitted. */
    readonly derivationVersion?: ShieldedDerivationVersion;
}

/** Byte length of the account nullifier secret returned by `decryptShielded`. */
export const SHIELDED_NULLIFIER_SECRET_LENGTH = 31;

export interface DecryptShieldedOutput {
    /**
     * Raw cipher output, one per request in request order. Unauthenticated: verify
     * the decoded commitment before accepting an output.
     */
    readonly plaintexts: readonly Uint8Array[];
    /**
     * The account's 31-byte nullifier secret. The app uses it with the SDK to compute
     * nullifiers and merge outputs. A fresh copy on every successful response.
     */
    readonly nullifierSecret: Uint8Array;
}

/** Longest view grant a wallet may issue. The wallet clamps longer requests. */
export const SHIELDED_VIEW_GRANT_MAX_SECONDS = 30 * 60;

export interface GrantShieldedViewInput {
    /**
     * Requested lifetime in seconds. The wallet clamps this to
     * `1..SHIELDED_VIEW_GRANT_MAX_SECONDS` and sets the expiry from its own clock.
     */
    readonly durationSeconds: number;
    /** Off-chain derivation message format. Defaults to `'v0'` when omitted. */
    readonly derivationVersion?: ShieldedDerivationVersion;
}

export interface GrantShieldedViewOutput {
    /** Unix milliseconds on the wallet clock when the grant expires. */
    readonly expiresAt: number;
}

/**
 * Shielded calls on `useWallet()`. Present only when the connected account supports
 * the whole feature. `decrypt` skips the prompt while a view grant for this origin
 * and account is unexpired.
 */
export interface Shielded {
    getPublicKeys(input?: GetShieldedPublicKeysInput): Promise<GetShieldedPublicKeysOutput>;
    decrypt(input: DecryptShieldedInput): Promise<DecryptShieldedOutput>;
    /**
     * Approve decrypt for this origin and account until `expiresAt`.
     * A live grant is returned unchanged and is not extended.
     */
    grantView(input: GrantShieldedViewInput): Promise<GrantShieldedViewOutput>;
}

/**
 * The wallet holds the TSPP viewing key. `decryptShielded` returns plaintexts and the
 * nullifier secret. It skips the user prompt while a view grant for this origin and
 * account is unexpired.
 */
export interface ShieldedKeysWalletAdapterProps<Name extends string = string> extends WalletAdapterProps<Name> {
    getShieldedPublicKeys(input?: GetShieldedPublicKeysInput): Promise<GetShieldedPublicKeysOutput>;
    /** The wallet asks the user to approve each batch, unless a live view grant covers it. */
    decryptShielded(input: DecryptShieldedInput): Promise<DecryptShieldedOutput>;
    /**
     * Approve decrypt for this origin and account until `expiresAt`.
     * A live grant is returned unchanged and is not extended.
     */
    grantShieldedView(input: GrantShieldedViewInput): Promise<GrantShieldedViewOutput>;
}

export type ShieldedKeysWalletAdapter<Name extends string = string> = WalletAdapter<Name> &
    ShieldedKeysWalletAdapterProps<Name>;
