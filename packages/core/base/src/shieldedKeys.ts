import type {
    ShieldedDerivationMessageVersion,
    TSPPDecryptLabel,
    TSPPDecryptRequest,
    TSPPDecryptUtxosInput,
    TSPPDecryptUtxosOutput,
    TSPPGetPublicKeysInput,
    TSPPGetPublicKeysOutput,
    TSPPGrantViewInput,
    TSPPGrantViewOutput,
} from '@solana/wallet-standard-features';
import type { WalletAdapter, WalletAdapterProps } from './adapter.js';

export type { ShieldedDerivationMessageVersion };

export type ShieldedDecryptLabel = TSPPDecryptLabel;
export type ShieldedDecryptRequest = TSPPDecryptRequest;

export type GetShieldedPublicKeysInput = Omit<TSPPGetPublicKeysInput, 'account'>;
export type GetShieldedPublicKeysOutput = TSPPGetPublicKeysOutput;

export type DecryptShieldedUtxosInput = Omit<TSPPDecryptUtxosInput, 'account'>;
export type DecryptShieldedUtxosOutput = TSPPDecryptUtxosOutput;

export type GrantShieldedViewInput = Omit<TSPPGrantViewInput, 'account'>;
export type GrantShieldedViewOutput = TSPPGrantViewOutput;

/** Shielded key calls on `useWallet().shieldedKeys`. Present only when supported by the connected account. */
export interface WalletShieldedKeys {
    getPublicKeys(input?: GetShieldedPublicKeysInput): Promise<GetShieldedPublicKeysOutput>;
    decryptUtxos(input: DecryptShieldedUtxosInput): Promise<DecryptShieldedUtxosOutput>;
    grantView(input: GrantShieldedViewInput): Promise<GrantShieldedViewOutput>;
}

export interface ShieldedKeysWalletAdapterProps<Name extends string = string> extends WalletAdapterProps<Name> {
    getShieldedPublicKeys(input?: GetShieldedPublicKeysInput): Promise<GetShieldedPublicKeysOutput>;
    decryptShieldedUtxos(input: DecryptShieldedUtxosInput): Promise<DecryptShieldedUtxosOutput>;
    grantShieldedView(input: GrantShieldedViewInput): Promise<GrantShieldedViewOutput>;
}

export type ShieldedKeysWalletAdapter<Name extends string = string> = WalletAdapter<Name> &
    ShieldedKeysWalletAdapterProps<Name>;
