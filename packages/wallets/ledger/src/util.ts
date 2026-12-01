import type { default as Transport } from '@ledgerhq/hw-transport';
import { StatusCodes, TransportStatusError } from '@ledgerhq/hw-transport';
import {
    DEFAULT_SHIELDED_DERIVATION_VERSION,
    isVersionedTransaction,
    type ShieldedDerivationVersion,
    WalletConfigError,
} from '@solana/wallet-adapter-base';
import type { Transaction, VersionedTransaction } from '@solana/web3.js';
import { PublicKey } from '@solana/web3.js';
import './polyfills/index.js';

export function getDerivationPath(account?: number, change?: number): Buffer {
    const length = account !== undefined ? (change === undefined ? 3 : 4) : 2;
    const derivationPath = Buffer.alloc(1 + length * 4);

    let offset = derivationPath.writeUInt8(length, 0);
    offset = derivationPath.writeUInt32BE(harden(44), offset); // Using BIP44
    offset = derivationPath.writeUInt32BE(harden(501), offset); // Solana's BIP44 path

    if (account !== undefined) {
        offset = derivationPath.writeUInt32BE(harden(account), offset);
        if (change !== undefined) {
            derivationPath.writeUInt32BE(harden(change), offset);
        }
    }

    return derivationPath;
}

const BIP32_HARDENED_BIT = (1 << 31) >>> 0;

function harden(n: number): number {
    return (n | BIP32_HARDENED_BIT) >>> 0;
}

const INS_GET_APP_CONFIGURATION = 0x04;
const INS_GET_PUBKEY = 0x05;
const INS_SIGN_MESSAGE = 0x06;
const INS_SIGN_OFFCHAIN = 0x07;

const P1_NON_CONFIRM = 0x00;
const P1_CONFIRM = 0x01;

const P2_EXTEND = 0x01;
const P2_MORE = 0x02;

const MAX_PAYLOAD = 255;

const LEDGER_CLA = 0xe0;

const OFFCHAIN_MESSAGE_MAGIC = Buffer.from([
    0xff, 0x73, 0x6f, 0x6c, 0x61, 0x6e, 0x61, 0x20, 0x6f, 0x66, 0x66, 0x63, 0x68, 0x61, 0x69, 0x6e,
]);
const TSPP_DERIVATION_PAYLOAD = Buffer.from('TSPP/derive/v1', 'ascii');
/** `sha256("TSPP/derive/v1")` */
const TSPP_APPLICATION_DOMAIN = Buffer.from([
    0x1d, 0x32, 0xa8, 0x85, 0x33, 0xaf, 0x12, 0xd3, 0x5e, 0x5a, 0xc6, 0xfc, 0xe8, 0x17, 0xa4, 0xcb, 0x81, 0x0b, 0xcc,
    0x41, 0x15, 0x38, 0x6b, 0x14, 0xa7, 0x8e, 0x8b, 0x2e, 0xf0, 0x9d, 0x86, 0x4c,
]);

/**
 * Build the 99-byte Solana off-chain v0 derivation message for `tspp-v1`:
 * `magic(16) || version=0(1) || sha256("TSPP/derive/v1")(32) || format=0(1) ||
 * signer_count=1(1) || signer(32) || len_u16_le(2) || "TSPP/derive/v1"(14)`.
 */
export function buildTsppDerivationMessage(signerPublicKey: Uint8Array): Buffer {
    if (!(signerPublicKey instanceof Uint8Array) || signerPublicKey.length !== 32) {
        throw new WalletConfigError('Signer public key must be 32 bytes');
    }
    const len = Buffer.alloc(2);
    len.writeUInt16LE(TSPP_DERIVATION_PAYLOAD.length, 0);
    return Buffer.concat([
        OFFCHAIN_MESSAGE_MAGIC,
        Buffer.from([0x00]),
        TSPP_APPLICATION_DOMAIN,
        Buffer.from([0x00]),
        Buffer.from([0x01]),
        Buffer.from(signerPublicKey),
        len,
        TSPP_DERIVATION_PAYLOAD,
    ]);
}

export interface LedgerAppConfiguration {
    readonly blindSigningEnabled: boolean;
    readonly pubKeyDisplayMode: number;
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
    readonly version: string;
}

/**
 * Returns `true` when the Ledger Solana app supports final Anza sRFC 38
 * off-chain v1 messages (Solana app `>= 1.16.0`; `1.13.1`–`1.15.x` implemented
 * an earlier draft with a 2-byte length prefix and reject 64-byte v1 messages).
 */
export function supportsOffchainV1(config: Pick<LedgerAppConfiguration, 'major' | 'minor'>): boolean {
    return config.major > 1 || (config.major === 1 && config.minor >= 16);
}

/** Query the Ledger Solana app configuration and version (`INS_GET_APP_CONFIGURATION = 0x04`). */
export async function getAppConfiguration(transport: Transport): Promise<LedgerAppConfiguration> {
    const bytes = await send(transport, INS_GET_APP_CONFIGURATION, P1_NON_CONFIRM, Buffer.alloc(0));
    if (bytes.length < 5) {
        // @ts-ignore -- TransportStatusError is a constructor Function, not a Class
        throw new TransportStatusError(StatusCodes.INCORRECT_DATA);
    }
    const blindSigningEnabled = Boolean(bytes[0]);
    const pubKeyDisplayMode = bytes[1]!;
    const major = bytes[2]!;
    const minor = bytes[3]!;
    const patch = bytes[4]!;
    return {
        blindSigningEnabled,
        pubKeyDisplayMode,
        major,
        minor,
        patch,
        version: `${major}.${minor}.${patch}`,
    };
}

/**
 * Build the 64-byte Solana off-chain v1 (Anza sRFC 38) derivation message for `tspp-v1`:
 * `magic(16) || version=1(1) || signer_count=1(1) || signer(32) || "TSPP/derive/v1"(14)`.
 * Requires Ledger Solana app `>= 1.16.0`.
 */
export function buildTsppDerivationMessageV1(signerPublicKey: Uint8Array): Buffer {
    if (!(signerPublicKey instanceof Uint8Array) || signerPublicKey.length !== 32) {
        throw new WalletConfigError('Signer public key must be 32 bytes');
    }
    return Buffer.concat([
        OFFCHAIN_MESSAGE_MAGIC,
        Buffer.from([0x01]),
        Buffer.from([0x01]),
        Buffer.from(signerPublicKey),
        TSPP_DERIVATION_PAYLOAD,
    ]);
}

/** Build the TSPP derivation message for the requested off-chain version (`'v0'` or `'v1'`). */
export function buildTsppDerivationMessageFor(
    signerPublicKey: Uint8Array,
    version: ShieldedDerivationVersion = DEFAULT_SHIELDED_DERIVATION_VERSION
): Buffer {
    if (version === 'v0') return buildTsppDerivationMessage(signerPublicKey);
    if (version === 'v1') return buildTsppDerivationMessageV1(signerPublicKey);
    throw new WalletConfigError('Shielded derivation version must be "v0" or "v1"');
}

/** @internal */
export async function getPublicKey(transport: Transport, derivationPath: Buffer): Promise<PublicKey> {
    const bytes = await send(transport, INS_GET_PUBKEY, P1_NON_CONFIRM, derivationPath);
    return new PublicKey(bytes);
}

/** @internal */
export async function signTransaction(
    transport: Transport,
    transaction: Transaction | VersionedTransaction,
    derivationPath: Buffer
): Promise<Buffer> {
    const paths = Buffer.alloc(1);
    paths.writeUInt8(1, 0);

    const message = isVersionedTransaction(transaction)
        ? transaction.message.serialize()
        : transaction.serializeMessage();
    const data = Buffer.concat([paths, derivationPath, message]);

    return await send(transport, INS_SIGN_MESSAGE, P1_CONFIRM, data);
}

/**
 * Sign a serialized Solana off-chain message via the Ledger Solana app
 * (`INS_SIGN_OFFCHAIN = 0x07`). Restricted ASCII v0 messages clear-sign on all
 * Solana app versions and 64-byte v1 messages clear-sign on `>= 1.16.0`,
 * without enabling blind signing on the device.
 */
export async function signOffchainMessage(
    transport: Transport,
    message: Uint8Array,
    derivationPath: Buffer
): Promise<Buffer> {
    const paths = Buffer.alloc(1);
    paths.writeUInt8(1, 0);
    const data = Buffer.concat([paths, derivationPath, Buffer.from(message)]);

    return await send(transport, INS_SIGN_OFFCHAIN, P1_CONFIRM, data);
}

async function send(transport: Transport, instruction: number, p1: number, data: Buffer): Promise<Buffer> {
    let p2 = 0;
    let offset = 0;

    if (data.length > MAX_PAYLOAD) {
        while (data.length - offset > MAX_PAYLOAD) {
            const buffer = data.slice(offset, offset + MAX_PAYLOAD);
            const response = await transport.send(LEDGER_CLA, instruction, p1, p2 | P2_MORE, buffer);
            // @ts-ignore -- TransportStatusError is a constructor Function, not a Class
            if (response.length !== 2) throw new TransportStatusError(StatusCodes.INCORRECT_DATA);

            p2 |= P2_EXTEND;
            offset += MAX_PAYLOAD;
        }
    }

    const buffer = data.slice(offset);
    const response = await transport.send(LEDGER_CLA, instruction, p1, p2, buffer);

    return response.slice(0, response.length - 2);
}
