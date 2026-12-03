import type {
    TSPPDecryptUtxosInput,
    TSPPDecryptUtxosOutput,
    TSPPGetPublicKeysInput,
    TSPPGetPublicKeysOutput,
    TSPPGrantViewInput,
    TSPPGrantViewOutput,
} from '@solana/wallet-standard-features';
import type { WalletAdapter, WalletAdapterProps } from './adapter.js';

export type GetShieldedPublicKeysInput = Omit<TSPPGetPublicKeysInput, 'account'>;
export type DecryptShieldedUtxosInput = Omit<TSPPDecryptUtxosInput, 'account'>;
export type GrantShieldedViewInput = Omit<TSPPGrantViewInput, 'account'>;

/** Shielded key calls on `useWallet().shieldedKeys`. Present only when supported by the connected account. */
export interface WalletShieldedKeys {
    getPublicKeys(input?: GetShieldedPublicKeysInput): Promise<TSPPGetPublicKeysOutput>;
    decryptUtxos(input: DecryptShieldedUtxosInput): Promise<TSPPDecryptUtxosOutput>;
    grantView(input: GrantShieldedViewInput): Promise<TSPPGrantViewOutput>;
}

export interface ShieldedKeysWalletAdapterProps<Name extends string = string> extends WalletAdapterProps<Name> {
    getShieldedPublicKeys(input?: GetShieldedPublicKeysInput): Promise<TSPPGetPublicKeysOutput>;
    decryptShieldedUtxos(input: DecryptShieldedUtxosInput): Promise<TSPPDecryptUtxosOutput>;
    grantShieldedView(input: GrantShieldedViewInput): Promise<TSPPGrantViewOutput>;
}

export type ShieldedKeysWalletAdapter<Name extends string = string> = WalletAdapter<Name> &
    ShieldedKeysWalletAdapterProps<Name>;
