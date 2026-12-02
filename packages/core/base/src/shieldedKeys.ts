import {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_ADDRESS_LENGTH,
    SHIELDED_KEYS_PROTOCOL,
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    TAGGED_X25519_PUBLIC_KEY_LENGTH,
    X25519_PUBLIC_KEY_TAG,
    type ShieldedDerivationMessageVersion,
    type ShieldedKeysProtocol,
    type TSPPDecryptLabel,
    type TSPPDecryptRequest,
    type TSPPDecryptUtxosInput,
    type TSPPDecryptUtxosOutput,
    type TSPPGetPublicKeysInput,
    type TSPPGetPublicKeysOutput,
    type TSPPGrantViewInput,
    type TSPPGrantViewOutput,
} from '@solana/wallet-standard-features';
import type { WalletAdapter, WalletAdapterProps } from './adapter.js';

export {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_ADDRESS_LENGTH,
    SHIELDED_KEYS_PROTOCOL,
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    TAGGED_X25519_PUBLIC_KEY_LENGTH,
    X25519_PUBLIC_KEY_TAG,
    type ShieldedDerivationMessageVersion,
    type ShieldedKeysProtocol,
};

/** Cipher label of a ciphertext. */
export type ShieldedDecryptLabel = TSPPDecryptLabel;

/** One ciphertext to decrypt. */
export type ShieldedDecryptRequest = TSPPDecryptRequest;

export type GetShieldedPublicKeysInput = Omit<TSPPGetPublicKeysInput, 'account'>;
export type GetShieldedPublicKeysOutput = TSPPGetPublicKeysOutput;

export type DecryptShieldedUtxosInput = Omit<TSPPDecryptUtxosInput, 'account'>;
export type DecryptShieldedUtxosOutput = TSPPDecryptUtxosOutput;

export type GrantShieldedViewInput = Omit<TSPPGrantViewInput, 'account'>;
export type GrantShieldedViewOutput = TSPPGrantViewOutput;

/**
 * Shielded key calls on `useWallet().shieldedKeys`. Present only when the connected account
 * supports the whole feature. `decryptUtxos` skips the prompt while a view grant for this
 * origin and account is unexpired.
 */
export interface WalletShieldedKeys {
    getPublicKeys(input?: GetShieldedPublicKeysInput): Promise<GetShieldedPublicKeysOutput>;
    decryptUtxos(input: DecryptShieldedUtxosInput): Promise<DecryptShieldedUtxosOutput>;
    /**
     * Approve `decryptUtxos` for this origin and account until `expiresAt`.
     * A live grant is returned unchanged and is not extended.
     */
    grantView(input: GrantShieldedViewInput): Promise<GrantShieldedViewOutput>;
}

/**
 * The wallet holds the TSPP viewing key. `decryptShieldedUtxos` returns plaintexts and the
 * nullifier secret. It skips the user prompt while a view grant for this origin and
 * account is unexpired.
 */
export interface ShieldedKeysWalletAdapterProps<Name extends string = string> extends WalletAdapterProps<Name> {
    getShieldedPublicKeys(input?: GetShieldedPublicKeysInput): Promise<GetShieldedPublicKeysOutput>;
    /** The wallet asks the user to approve each batch, unless a live view grant covers it. */
    decryptShieldedUtxos(input: DecryptShieldedUtxosInput): Promise<DecryptShieldedUtxosOutput>;
    /**
     * Approve `decryptShieldedUtxos` for this origin and account until `expiresAt`.
     * A live grant is returned unchanged and is not extended.
     */
    grantShieldedView(input: GrantShieldedViewInput): Promise<GrantShieldedViewOutput>;
}

export type ShieldedKeysWalletAdapter<Name extends string = string> = WalletAdapter<Name> &
    ShieldedKeysWalletAdapterProps<Name>;
