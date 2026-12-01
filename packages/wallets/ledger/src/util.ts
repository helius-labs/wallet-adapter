import type { default as Transport } from '@ledgerhq/hw-transport';
import { StatusCodes, TransportStatusError } from '@ledgerhq/hw-transport';
import { isVersionedTransaction } from '@solana/wallet-adapter-base';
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

export interface LedgerAppConfiguration {
    readonly blindSigningEnabled: boolean;
    readonly pubKeyDisplayMode: number;
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
    readonly version: string;
}

/** Returns `true` when the Ledger Solana app supports final Anza sRFC 38 off-chain v1 messages (`>= 1.16.0`). */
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

/** Sign a serialized Solana off-chain message via the Ledger Solana app (`INS_SIGN_OFFCHAIN = 0x07`). */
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
