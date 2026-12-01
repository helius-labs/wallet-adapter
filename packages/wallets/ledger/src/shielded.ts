import type { default as Transport } from '@ledgerhq/hw-transport';
import type {
    DecryptShieldedInput,
    DecryptShieldedOutput,
    GetShieldedPublicKeysInput,
    GetShieldedPublicKeysOutput,
    GrantShieldedViewInput,
    GrantShieldedViewOutput,
    ShieldedDecryptRequest,
    ShieldedDerivationVersion,
} from '@solana/wallet-adapter-base';
import {
    DEFAULT_SHIELDED_DERIVATION_VERSION,
    SHIELDED_KEYS_PROTOCOL,
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    ShieldedViewGrantStore,
    WalletAccountError,
    WalletConfigError,
    WalletError,
    WalletNotConnectedError,
} from '@solana/wallet-adapter-base';
import type { PublicKey } from '@solana/web3.js';
import {
    buildTsppDerivationMessageFor,
    getAppConfiguration,
    type LedgerAppConfiguration,
    signOffchainMessage,
    supportsOffchainV1,
} from './util.js';

const SHIELDED_ADDRESS_LENGTH = 99;
const VIEWING_PUBLIC_KEY_LENGTH = 33;
const SALT_LENGTH = 16;
const ED25519_SIGNATURE_LENGTH = 64;
const MAX_U32 = 0xffff_ffff;

/**
 * Session key material derived from the Ledger's RFC 8032 signature over the
 * TSPP off-chain derivation message (`'v0'` or `'v1'`, e.g. wrapping
 * `@heliuslabs/spr`'s `LocalShieldedKeys.fromDerivationSeed`).
 */
export interface LedgerShieldedKeySet {
    /** 99-byte shielded address (`signing_pk || nullifier_pk || viewing_pk`). */
    readonly shieldedAddress: Uint8Array;
    /** 33-byte tagged X25519 viewing public keys held by the session, current first. */
    readonly viewingPublicKeys: readonly Uint8Array[];
    /** Decrypt a batch of requests in order. */
    decrypt(requests: readonly ShieldedDecryptRequest[]): Promise<readonly Uint8Array[]>;
    /** Return a fresh 31-byte copy of the account's nullifier secret. */
    nullifierSecret(): Uint8Array;
    /** Wipe held viewing and nullifier secrets from memory. */
    destroy(): void;
}

export interface LedgerShieldedApproveGrantInput {
    readonly origin: string;
    readonly account: string;
    readonly durationSeconds: number;
    readonly expiresAt: number;
}

export interface LedgerShieldedApproveDecryptInput {
    readonly origin: string;
    readonly account: string;
    readonly requestCount: number;
}

export interface LedgerShieldedConfig {
    /** Origin recorded on view grants. Defaults to `window.location.origin` in browsers. */
    readonly origin?: string;
    /** Wallet clock in unix milliseconds. Defaults to `Date.now`. */
    readonly clock?: () => number;
    /**
     * Derive the session key set from the Ledger's 64-byte RFC 8032 signature over
     * `buildTsppDerivationMessageFor(publicKey.toBytes(), derivationVersion)`. The adapter
     * wipes `derivationSeed` immediately after this callback settles.
     */
    readonly deriveKeys: (input: {
        readonly publicKey: PublicKey;
        readonly derivationSeed: Uint8Array;
        readonly derivationVersion: ShieldedDerivationVersion;
    }) => LedgerShieldedKeySet | Promise<LedgerShieldedKeySet>;
    /**
     * Optional approval prompt for `grantShieldedView`. Return `false` or throw
     * to reject. Defaults to approved when omitted.
     */
    readonly approveGrant?: (input: LedgerShieldedApproveGrantInput) => boolean | Promise<boolean>;
    /**
     * Optional approval prompt for ungranted `decryptShielded` batches. Return
     * `false` or throw to reject. Defaults to approved when omitted.
     */
    readonly approveDecrypt?: (input: LedgerShieldedApproveDecryptInput) => boolean | Promise<boolean>;
}

export class WalletShieldedKeysError extends WalletError {
    name = 'WalletShieldedKeysError';
}

interface SessionConnection {
    readonly transport: Transport;
    readonly publicKey: PublicKey;
    readonly derivationPath: Buffer;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
    return new Uint8Array(bytes);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
    }
    return diff === 0;
}

function validateDecryptInput(input: DecryptShieldedInput): void {
    if (!input || !Array.isArray(input.requests)) {
        throw new WalletConfigError('Shielded decrypt requires a requests array');
    }
    for (const req of input.requests) {
        if (!req || !(req.ciphertext instanceof Uint8Array)) {
            throw new WalletConfigError('Shielded decrypt ciphertext must be a Uint8Array');
        }
        if (
            !(req.viewingPublicKey instanceof Uint8Array) ||
            req.viewingPublicKey.length !== VIEWING_PUBLIC_KEY_LENGTH
        ) {
            throw new WalletConfigError('Shielded decrypt viewingPublicKey must be 33 bytes');
        }
        if (
            !(req.txViewingPublicKey instanceof Uint8Array) ||
            req.txViewingPublicKey.length !== VIEWING_PUBLIC_KEY_LENGTH
        ) {
            throw new WalletConfigError('Shielded decrypt txViewingPublicKey must be 33 bytes');
        }
        if (!(req.salt instanceof Uint8Array) || req.salt.length !== SALT_LENGTH) {
            throw new WalletConfigError('Shielded decrypt salt must be 16 bytes');
        }
        if (req.label !== 'transfer' && req.label !== 'ringDeposit') {
            throw new WalletConfigError('Shielded decrypt label must be "transfer" or "ringDeposit"');
        }
        const maxSlot = req.label === 'ringDeposit' ? 0 : MAX_U32;
        if (!Number.isInteger(req.slotIndex) || req.slotIndex < 0 || req.slotIndex > maxSlot) {
            throw new WalletConfigError('Shielded decrypt slotIndex is out of range');
        }
    }
}

function validateGrantDuration(input: GrantShieldedViewInput): number {
    if (!input || !Number.isFinite(input.durationSeconds) || input.durationSeconds < 1) {
        throw new WalletConfigError('Shielded view grant duration must be at least 1 second');
    }
    return Math.min(Math.floor(input.durationSeconds), SHIELDED_VIEW_GRANT_MAX_SECONDS);
}

function validateKeySet(keys: LedgerShieldedKeySet): void {
    if (!(keys.shieldedAddress instanceof Uint8Array) || keys.shieldedAddress.length !== SHIELDED_ADDRESS_LENGTH) {
        throw new WalletShieldedKeysError();
    }
    if (!Array.isArray(keys.viewingPublicKeys) || keys.viewingPublicKeys.length === 0) {
        throw new WalletShieldedKeysError();
    }
    for (const vk of keys.viewingPublicKeys) {
        if (!(vk instanceof Uint8Array) || vk.length !== VIEWING_PUBLIC_KEY_LENGTH) {
            throw new WalletShieldedKeysError();
        }
    }
    const currentViewing = keys.viewingPublicKeys[0];
    if (!currentViewing || !equalBytes(currentViewing, keys.shieldedAddress.subarray(66))) {
        throw new WalletShieldedKeysError();
    }
}

function resolveDerivationVersion(version?: ShieldedDerivationVersion): ShieldedDerivationVersion {
    const resolved = version ?? DEFAULT_SHIELDED_DERIVATION_VERSION;
    if (resolved !== 'v0' && resolved !== 'v1') {
        throw new WalletConfigError('Shielded derivation version must be "v0" or "v1"');
    }
    return resolved;
}

function sessionKey(account: string, version: ShieldedDerivationVersion): string {
    return `${account}:${version}`;
}

/** @internal */
export class LedgerShieldedSession {
    private readonly _config: LedgerShieldedConfig;
    private readonly _grants = new ShieldedViewGrantStore();
    private readonly _keys = new Map<string, LedgerShieldedKeySet>();
    private readonly _deriving = new Map<string, Promise<LedgerShieldedKeySet>>();
    private _appConfig: LedgerAppConfiguration | null = null;
    private _epoch = 0;

    constructor(config: LedgerShieldedConfig) {
        this._config = config;
    }

    private _origin(): string {
        if (this._config.origin !== undefined) {
            if (this._config.origin === '') {
                throw new WalletConfigError('Shielded view grant requires a non-empty origin');
            }
            return this._config.origin;
        }
        if (typeof window !== 'undefined' && window.location?.origin) {
            return window.location.origin;
        }
        throw new WalletConfigError('Shielded view grant requires an origin');
    }

    private _now(): number {
        const now = (this._config.clock ?? Date.now)();
        if (!Number.isFinite(now)) {
            throw new WalletConfigError('Shielded view grant requires a finite wallet clock');
        }
        return now;
    }

    private _assertStillConnected(
        getConnection: () => SessionConnection | null,
        expectedAccount: string,
        epoch: number
    ): void {
        if (this._epoch !== epoch) {
            throw new WalletNotConnectedError();
        }
        const current = getConnection();
        if (!current) {
            throw new WalletNotConnectedError();
        }
        if (current.publicKey.toBase58() !== expectedAccount) {
            throw new WalletAccountError();
        }
    }

    private async _ensureAppSupportsV1(conn: SessionConnection, epoch: number): Promise<void> {
        let appConfig = this._appConfig;
        if (!appConfig) {
            try {
                appConfig = await getAppConfiguration(conn.transport);
            } catch {
                throw new WalletShieldedKeysError();
            }
            if (this._epoch === epoch) {
                this._appConfig = appConfig;
            }
        }
        if (!supportsOffchainV1(appConfig)) {
            throw new WalletShieldedKeysError('Ledger Solana app >= 1.16.0 is required for v1 shielded derivation');
        }
    }

    private async _ensureKeys(
        getConnection: () => SessionConnection | null,
        version: ShieldedDerivationVersion
    ): Promise<LedgerShieldedKeySet> {
        const conn = getConnection();
        if (!conn) throw new WalletNotConnectedError();
        const account = conn.publicKey.toBase58();
        const epoch = this._epoch;
        const cacheKey = sessionKey(account, version);

        const cached = this._keys.get(cacheKey);
        if (cached) {
            return cached;
        }
        const inflight = this._deriving.get(cacheKey);
        if (inflight) {
            const keys = await inflight;
            this._assertStillConnected(getConnection, account, epoch);
            return keys;
        }

        const derivePromise = (async () => {
            if (version === 'v1') {
                await this._ensureAppSupportsV1(conn, epoch);
                this._assertStillConnected(getConnection, account, epoch);
            }

            const message = buildTsppDerivationMessageFor(conn.publicKey.toBytes(), version);
            let signature: Buffer;
            try {
                signature = await signOffchainMessage(conn.transport, message, conn.derivationPath);
            } catch {
                throw new WalletShieldedKeysError();
            }
            if (signature.length !== ED25519_SIGNATURE_LENGTH) {
                signature.fill(0);
                throw new WalletShieldedKeysError();
            }

            const derivationSeed = new Uint8Array(signature);
            signature.fill(0);
            let derived: LedgerShieldedKeySet;
            try {
                derived = await this._config.deriveKeys({
                    publicKey: conn.publicKey,
                    derivationSeed,
                    derivationVersion: version,
                });
            } catch {
                throw new WalletShieldedKeysError();
            } finally {
                derivationSeed.fill(0);
            }

            try {
                validateKeySet(derived);
            } catch (error) {
                derived.destroy();
                throw error;
            }

            // Discard derived keys if the wallet disconnected or switched accounts during approval.
            if (this._epoch !== epoch || getConnection()?.publicKey.toBase58() !== account) {
                derived.destroy();
                throw this._epoch !== epoch ? new WalletNotConnectedError() : new WalletAccountError();
            }

            this._keys.set(cacheKey, derived);
            return derived;
        })();

        this._deriving.set(cacheKey, derivePromise);
        try {
            return await derivePromise;
        } finally {
            if (this._deriving.get(cacheKey) === derivePromise) {
                this._deriving.delete(cacheKey);
            }
        }
    }

    async getPublicKeys(
        getConnection: () => SessionConnection | null,
        input?: GetShieldedPublicKeysInput
    ): Promise<GetShieldedPublicKeysOutput> {
        const conn = getConnection();
        if (!conn) throw new WalletNotConnectedError();
        const version = resolveDerivationVersion(input?.derivationVersion);
        const account = conn.publicKey.toBase58();
        const epoch = this._epoch;

        const keys = await this._ensureKeys(getConnection, version);
        this._assertStillConnected(getConnection, account, epoch);

        return {
            shieldedAddress: copyBytes(keys.shieldedAddress),
            viewingPublicKeys: keys.viewingPublicKeys.map(copyBytes),
            derivationVersion: version,
        };
    }

    async grantView(
        getConnection: () => SessionConnection | null,
        input: GrantShieldedViewInput
    ): Promise<GrantShieldedViewOutput> {
        const conn = getConnection();
        if (!conn) throw new WalletNotConnectedError();
        const version = resolveDerivationVersion(input?.derivationVersion);
        const account = conn.publicKey.toBase58();
        const epoch = this._epoch;
        const origin = this._origin();
        const clampedSeconds = validateGrantDuration(input);

        const now = this._now();
        const existing = this._grants.get(origin, account, SHIELDED_KEYS_PROTOCOL, now, version);
        if (existing) {
            return { expiresAt: existing.expiresAt };
        }

        await this._ensureKeys(getConnection, version);
        this._assertStillConnected(getConnection, account, epoch);

        const approvalNow = this._now();
        const existingAfterDerive = this._grants.get(origin, account, SHIELDED_KEYS_PROTOCOL, approvalNow, version);
        if (existingAfterDerive) {
            return { expiresAt: existingAfterDerive.expiresAt };
        }

        const proposedExpiry = approvalNow + clampedSeconds * 1000;
        if (this._config.approveGrant) {
            let approved: boolean;
            try {
                approved = await this._config.approveGrant({
                    origin,
                    account,
                    durationSeconds: clampedSeconds,
                    expiresAt: proposedExpiry,
                });
            } catch {
                throw new WalletShieldedKeysError();
            }
            if (!approved) {
                throw new WalletShieldedKeysError();
            }
        }
        this._assertStillConnected(getConnection, account, epoch);

        const grant = this._grants.grant({
            origin,
            account,
            protocol: SHIELDED_KEYS_PROTOCOL,
            derivationVersion: version,
            durationSeconds: clampedSeconds,
            now: this._now(),
        });
        return { expiresAt: grant.expiresAt };
    }

    async decrypt(
        getConnection: () => SessionConnection | null,
        input: DecryptShieldedInput
    ): Promise<DecryptShieldedOutput> {
        const conn = getConnection();
        if (!conn) throw new WalletNotConnectedError();
        const version = resolveDerivationVersion(input?.derivationVersion);
        validateDecryptInput(input);

        const account = conn.publicKey.toBase58();
        const epoch = this._epoch;
        const origin = this._origin();

        const keys = await this._ensureKeys(getConnection, version);
        this._assertStillConnected(getConnection, account, epoch);

        const liveGrant = this._grants.get(origin, account, SHIELDED_KEYS_PROTOCOL, this._now(), version);
        if (!liveGrant && this._config.approveDecrypt) {
            let approved: boolean;
            try {
                approved = await this._config.approveDecrypt({
                    origin,
                    account,
                    requestCount: input.requests.length,
                });
            } catch {
                throw new WalletShieldedKeysError();
            }
            if (!approved) {
                throw new WalletShieldedKeysError();
            }
        }
        this._assertStillConnected(getConnection, account, epoch);

        const requestsCopy: ShieldedDecryptRequest[] = input.requests.map((req) => ({
            ciphertext: copyBytes(req.ciphertext),
            viewingPublicKey: copyBytes(req.viewingPublicKey),
            txViewingPublicKey: copyBytes(req.txViewingPublicKey),
            salt: copyBytes(req.salt),
            slotIndex: req.slotIndex,
            label: req.label,
        }));

        let rawPlaintexts: readonly Uint8Array[];
        let rawNullifierSecret: Uint8Array | undefined;
        try {
            try {
                rawPlaintexts = await keys.decrypt(requestsCopy);
                rawNullifierSecret = keys.nullifierSecret();
            } catch {
                throw new WalletShieldedKeysError();
            }
            this._assertStillConnected(getConnection, account, epoch);

            if (!Array.isArray(rawPlaintexts) || rawPlaintexts.length !== input.requests.length) {
                throw new WalletShieldedKeysError();
            }
            const plaintexts = rawPlaintexts.map((plain, index) => {
                const expectedLen = input.requests[index]?.ciphertext.length;
                if (!(plain instanceof Uint8Array) || plain.length !== expectedLen) {
                    throw new WalletShieldedKeysError();
                }
                return copyBytes(plain);
            });
            if (
                !(rawNullifierSecret instanceof Uint8Array) ||
                rawNullifierSecret.length !== SHIELDED_NULLIFIER_SECRET_LENGTH
            ) {
                throw new WalletShieldedKeysError();
            }

            return { plaintexts, nullifierSecret: copyBytes(rawNullifierSecret) };
        } finally {
            if (rawNullifierSecret instanceof Uint8Array) {
                rawNullifierSecret.fill(0);
            }
        }
    }

    clear(account?: string): void {
        this._epoch += 1;
        this._appConfig = null;
        if (account) {
            this._grants.revokeAccount(account);
        } else {
            this._grants.clear();
        }
        for (const keys of this._keys.values()) {
            keys.destroy();
        }
        this._keys.clear();
        this._deriving.clear();
    }
}
