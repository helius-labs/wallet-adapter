import type {
    DecryptUtxosInput,
    DecryptUtxosOutput,
    GetPublicKeysInput,
    GetPublicKeysOutput,
    GrantViewInput,
    GrantViewOutput,
} from '@solana/wallet-standard-features';
import type { WalletAdapter, WalletAdapterProps } from './adapter.js';

export type GetPrivacyRingsPublicKeysInput = Omit<GetPublicKeysInput, 'account'>;
export type DecryptPrivacyRingsUtxosInput = Omit<DecryptUtxosInput, 'account'>;
export type GrantPrivacyRingsViewInput = Omit<GrantViewInput, 'account'>;

/** Privacy Rings key calls on `useWallet().privacyRingsKeys`. Present only when supported by the connected account. */
export interface WalletPrivacyRingsKeys {
    getPublicKeys(input?: GetPrivacyRingsPublicKeysInput): Promise<GetPublicKeysOutput>;
    decryptUtxos(input: DecryptPrivacyRingsUtxosInput): Promise<DecryptUtxosOutput>;
    grantView(input: GrantPrivacyRingsViewInput): Promise<GrantViewOutput>;
}

export interface PrivacyRingsKeysWalletAdapterProps<Name extends string = string> extends WalletAdapterProps<Name> {
    getPrivacyRingsPublicKeys(input?: GetPrivacyRingsPublicKeysInput): Promise<GetPublicKeysOutput>;
    decryptPrivacyRingsUtxos(input: DecryptPrivacyRingsUtxosInput): Promise<DecryptUtxosOutput>;
    grantPrivacyRingsView(input: GrantPrivacyRingsViewInput): Promise<GrantViewOutput>;
}

export type PrivacyRingsKeysWalletAdapter<Name extends string = string> = WalletAdapter<Name> &
    PrivacyRingsKeysWalletAdapterProps<Name>;
