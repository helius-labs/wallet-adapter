import {
    buildShieldedDerivationMessage,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    ShieldedViewGrantStore,
    WalletConfigError,
} from '@solana/wallet-adapter-base';

const origin = 'https://app.example';
const account = 'Account11111111111111111111111111111111111111';
const protocol = 'tspp-v1' as const;
const now = 1_700_000_000_000;

describe('ShieldedViewGrantStore', () => {
    let store: ShieldedViewGrantStore;

    beforeEach(() => {
        store = new ShieldedViewGrantStore();
    });

    it('clamps a longer request to 30 minutes', () => {
        const grant = store.grant({ origin, account, protocol, durationSeconds: 60 * 60, now });
        expect(grant.expiresAt).toBe(now + SHIELDED_VIEW_GRANT_MAX_SECONDS * 1000);
    });

    it('returns a live grant unchanged', () => {
        const first = store.grant({ origin, account, protocol, durationSeconds: 60, now });
        const again = store.grant({ origin, account, protocol, durationSeconds: 30 * 60, now: now + 1_000 });
        expect(again).toBe(first);
        expect(again.expiresAt).toBe(now + 60 * 1000);
    });

    it('treats a different origin as a different grant', () => {
        store.grant({ origin, account, protocol, durationSeconds: 60, now });
        expect(store.get('https://other.example', account, protocol, now)).toBeNull();
    });

    it('drops the grant at expiresAt', () => {
        const grant = store.grant({ origin, account, protocol, durationSeconds: 60, now });
        expect(store.get(origin, account, protocol, grant.expiresAt - 1)).toBe(grant);
        expect(store.get(origin, account, protocol, grant.expiresAt)).toBeNull();
    });

    it('revokes every origin for an account', () => {
        const other = 'Other111111111111111111111111111111111111111';
        store.grant({ origin, account, protocol, durationSeconds: 60, now });
        store.grant({ origin: 'https://other.example', account, protocol, durationSeconds: 60, now });
        store.grant({ origin, account: other, protocol, durationSeconds: 60, now });
        store.revokeAccount(account);
        expect(store.get(origin, account, protocol, now)).toBeNull();
        expect(store.get('https://other.example', account, protocol, now)).toBeNull();
        expect(store.get(origin, other, protocol, now)).not.toBeNull();
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects duration %s', (durationSeconds) => {
        expect(() => store.grant({ origin, account, protocol, durationSeconds, now })).toThrow(WalletConfigError);
    });

    it('rejects an empty origin', () => {
        expect(() => store.grant({ origin: '', account, protocol, durationSeconds: 60, now })).toThrow(
            WalletConfigError
        );
    });

    it('isolates grants by derivationVersion and defaults to v0', () => {
        const g0 = store.grant({ origin, account, protocol, durationSeconds: 60, now });
        expect(g0.derivationVersion).toBe('v0');
        expect(store.get(origin, account, protocol, now, 'v0')).toBe(g0);
        expect(store.get(origin, account, protocol, now, 'v1')).toBeNull();

        const g1 = store.grant({ origin, account, protocol, derivationVersion: 'v1', durationSeconds: 120, now });
        expect(g1.derivationVersion).toBe('v1');
        expect(store.get(origin, account, protocol, now, 'v1')).toBe(g1);
        expect(store.get(origin, account, protocol, now, 'v0')).toBe(g0);

        store.revokeAccount(account);
        expect(store.get(origin, account, protocol, now, 'v0')).toBeNull();
        expect(store.get(origin, account, protocol, now, 'v1')).toBeNull();
    });

    it('rejects an invalid derivationVersion', () => {
        expect(() =>
            store.grant({
                origin,
                account,
                protocol,
                derivationVersion: 'v2' as 'v0',
                durationSeconds: 60,
                now,
            })
        ).toThrow(WalletConfigError);
    });
});

describe('buildShieldedDerivationMessage', () => {
    const GOLDEN_V0_HEX_07 =
        'ff736f6c616e61206f6666636861696e' +
        '00' +
        '1d32a88533af12d35e5ac6fce817a4cb810bcc4115386b14a78e8b2ef09d864c' +
        '00' +
        '01' +
        '07'.repeat(32) +
        '0e00' +
        '545350502f6465726976652f7631';

    const GOLDEN_V1_HEX_07 =
        'ff736f6c616e61206f6666636861696e' + '01' + '01' + '07'.repeat(32) + '545350502f6465726976652f7631';

    it('builds the 99-byte v0 and 64-byte v1 golden vectors', () => {
        const signer = new Uint8Array(32).fill(0x07);
        const v0Default = buildShieldedDerivationMessage(signer);
        const v0 = buildShieldedDerivationMessage(signer, 'v0');
        const v1 = buildShieldedDerivationMessage(signer, 'v1');

        expect(v0Default.length).toBe(99);
        expect(Buffer.from(v0Default).toString('hex')).toBe(GOLDEN_V0_HEX_07);
        expect(v0).toEqual(v0Default);
        expect(v1.length).toBe(64);
        expect(Buffer.from(v1).toString('hex')).toBe(GOLDEN_V1_HEX_07);
    });

    it('rejects invalid signer length or derivation version', () => {
        expect(() => buildShieldedDerivationMessage(new Uint8Array(31))).toThrow(WalletConfigError);
        expect(() => buildShieldedDerivationMessage(new Uint8Array(32), 'v2' as 'v0')).toThrow(WalletConfigError);
    });
});
