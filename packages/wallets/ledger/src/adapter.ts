import type { default as Transport } from '@ledgerhq/hw-transport';
import type { default as TransportWebHID } from '@ledgerhq/hw-transport-webhid';
import type {
    DecryptShieldedInput,
    DecryptShieldedOutput,
    GetShieldedPublicKeysInput,
    GetShieldedPublicKeysOutput,
    GrantShieldedViewInput,
    GrantShieldedViewOutput,
    WalletName,
} from '@solana/wallet-adapter-base';
import {
    BaseSignerWalletAdapter,
    WalletConnectionError,
    WalletDisconnectedError,
    WalletDisconnectionError,
    WalletLoadError,
    WalletNotConnectedError,
    WalletNotReadyError,
    WalletPublicKeyError,
    WalletReadyState,
    WalletSignTransactionError,
} from '@solana/wallet-adapter-base';
import type { PublicKey, Transaction, TransactionVersion, VersionedTransaction } from '@solana/web3.js';
import './polyfills/index.js';
import { type LedgerShieldedConfig, LedgerShieldedSession } from './shielded.js';
import { getDerivationPath, getPublicKey, signTransaction } from './util.js';

export interface LedgerWalletAdapterConfig {
    derivationPath?: Buffer;
    /** Optional HID/BLE transport factory; defaults to `@ledgerhq/hw-transport-webhid` in browsers. */
    createTransport?: () => Promise<Transport>;
    /**
     * Enable wallet-held shielded keys (`tspp-v1`). When configured, the adapter
     * exposes `getShieldedPublicKeys`, `decryptShielded`, and `grantShieldedView`
     * so `useWallet().shielded` becomes available.
     */
    shielded?: LedgerShieldedConfig;
}

export const LedgerWalletName = 'Ledger' as WalletName<'Ledger'>;

export class LedgerWalletAdapter extends BaseSignerWalletAdapter {
    name = LedgerWalletName;
    url = 'https://ledger.com';
    icon =
        'data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMzUgMzUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGcgZmlsbD0iI2ZmZiI+PHBhdGggZD0ibTIzLjU4OCAwaC0xNnYyMS41ODNoMjEuNnYtMTZhNS41ODUgNS41ODUgMCAwIDAgLTUuNi01LjU4M3oiIHRyYW5zZm9ybT0idHJhbnNsYXRlKDUuNzM5KSIvPjxwYXRoIGQ9Im04LjM0MiAwaC0yLjc1N2E1LjU4NSA1LjU4NSAwIDAgMCAtNS41ODUgNS41ODV2Mi43NTdoOC4zNDJ6Ii8+PHBhdGggZD0ibTAgNy41OWg4LjM0MnY4LjM0MmgtOC4zNDJ6IiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgwIDUuNzM5KSIvPjxwYXRoIGQ9Im0xNS4xOCAyMy40NTFoMi43NTdhNS41ODUgNS41ODUgMCAwIDAgNS41ODUtNS42di0yLjY3MWgtOC4zNDJ6IiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxMS40NzggMTEuNDc4KSIvPjxwYXRoIGQ9Im03LjU5IDE1LjE4aDguMzQydjguMzQyaC04LjM0MnoiIHRyYW5zZm9ybT0idHJhbnNsYXRlKDUuNzM5IDExLjQ3OCkiLz48cGF0aCBkPSJtMCAxNS4xOHYyLjc1N2E1LjU4NSA1LjU4NSAwIDAgMCA1LjU4NSA1LjU4NWgyLjc1N3YtOC4zNDJ6IiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgwIDExLjQ3OCkiLz48L2c+PC9zdmc+';
    supportedTransactionVersions: ReadonlySet<TransactionVersion> = new Set(['legacy', 0]);

    private _derivationPath: Buffer;
    private _createTransport?: () => Promise<Transport>;
    private _shieldedSession: LedgerShieldedSession | null;
    private _connecting: boolean;
    private _transport: Transport | null;
    private _publicKey: PublicKey | null;
    private _readyState: WalletReadyState;

    declare getShieldedPublicKeys?: (input?: GetShieldedPublicKeysInput) => Promise<GetShieldedPublicKeysOutput>;
    declare decryptShielded?: (input: DecryptShieldedInput) => Promise<DecryptShieldedOutput>;
    declare grantShieldedView?: (input: GrantShieldedViewInput) => Promise<GrantShieldedViewOutput>;

    constructor(config: LedgerWalletAdapterConfig = {}) {
        super();
        this._derivationPath = config.derivationPath || getDerivationPath(0, 0);
        this._createTransport = config.createTransport;
        this._connecting = false;
        this._transport = null;
        this._publicKey = null;
        this._readyState =
            config.createTransport ||
            (typeof window !== 'undefined' &&
                typeof document !== 'undefined' &&
                typeof navigator !== 'undefined' &&
                Boolean(navigator.hid))
                ? WalletReadyState.Loadable
                : WalletReadyState.Unsupported;

        if (config.shielded) {
            const session = new LedgerShieldedSession(config.shielded);
            this._shieldedSession = session;
            const getConnection = () =>
                this._transport && this._publicKey
                    ? {
                          transport: this._transport,
                          publicKey: this._publicKey,
                          derivationPath: this._derivationPath,
                      }
                    : null;

            this.getShieldedPublicKeys = async (input) => {
                try {
                    return await session.getPublicKeys(getConnection, input);
                } catch (error: any) {
                    this.emit('error', error);
                    throw error;
                }
            };
            this.decryptShielded = async (input) => {
                try {
                    return await session.decrypt(getConnection, input);
                } catch (error: any) {
                    this.emit('error', error);
                    throw error;
                }
            };
            this.grantShieldedView = async (input) => {
                try {
                    return await session.grantView(getConnection, input);
                } catch (error: any) {
                    this.emit('error', error);
                    throw error;
                }
            };
        } else {
            this._shieldedSession = null;
        }
    }

    get publicKey() {
        return this._publicKey;
    }

    get connecting() {
        return this._connecting;
    }

    get readyState() {
        return this._readyState;
    }

    async connect(): Promise<void> {
        try {
            if (this.connected || this.connecting) return;
            if (this._readyState !== WalletReadyState.Loadable) throw new WalletNotReadyError();

            this._connecting = true;

            let transport: Transport;
            if (this._createTransport) {
                try {
                    transport = await this._createTransport();
                } catch (error: any) {
                    throw new WalletConnectionError(error?.message, error);
                }
            } else {
                let TransportWebHIDClass: typeof TransportWebHID;
                try {
                    TransportWebHIDClass = (await import('@ledgerhq/hw-transport-webhid')).default;
                } catch (error: any) {
                    throw new WalletLoadError(error?.message, error);
                }

                try {
                    transport = await TransportWebHIDClass.create();
                } catch (error: any) {
                    throw new WalletConnectionError(error?.message, error);
                }
            }

            let publicKey: PublicKey;
            try {
                publicKey = await getPublicKey(transport, this._derivationPath);
            } catch (error: any) {
                throw new WalletPublicKeyError(error?.message, error);
            }

            transport.on('disconnect', this._disconnected);

            this._transport = transport;
            this._publicKey = publicKey;

            this.emit('connect', publicKey);
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        } finally {
            this._connecting = false;
        }
    }

    async disconnect(): Promise<void> {
        const transport = this._transport;
        const account = this._publicKey?.toBase58();
        this._shieldedSession?.clear(account);

        if (transport) {
            transport.off('disconnect', this._disconnected);

            this._transport = null;
            this._publicKey = null;

            try {
                await transport.close();
            } catch (error: any) {
                this.emit('error', new WalletDisconnectionError(error?.message, error));
            }
        }

        this.emit('disconnect');
    }

    async signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T> {
        try {
            const transport = this._transport;
            const publicKey = this._publicKey;
            if (!transport || !publicKey) throw new WalletNotConnectedError();

            try {
                const signature = await signTransaction(transport, transaction, this._derivationPath);
                transaction.addSignature(publicKey, signature);
            } catch (error: any) {
                throw new WalletSignTransactionError(error?.message, error);
            }

            return transaction;
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        }
    }

    private _disconnected = () => {
        const transport = this._transport;
        const account = this._publicKey?.toBase58();
        this._shieldedSession?.clear(account);

        if (transport) {
            transport.off('disconnect', this._disconnected);

            this._transport = null;
            this._publicKey = null;

            this.emit('error', new WalletDisconnectedError());
            this.emit('disconnect');
        }
    };
}
