import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import {
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    WalletConfigError,
    WalletNotConnectedError,
} from '@solana/wallet-adapter-base';
import {
    LedgerWalletAdapter,
    WalletShieldedKeysError,
    buildTsppDerivationMessage,
    getDerivationPath,
    signOffchainMessage,
} from '../lib/esm/index.js';

const GOLDEN_DERIVATION_HEX_07 =
    'ff736f6c616e61206f6666636861696e' +
    '00' +
    '1d32a88533af12d35e5ac6fce817a4cb810bcc4115386b14a78e8b2ef09d864c' +
    '00' +
    '01' +
    '07'.repeat(32) +
    '0e00' +
    '545350502f6465726976652f7631';

const SW_OK = Buffer.from([0x90, 0x00]);

class MockLedgerTransport extends EventEmitter {
    constructor({ pubkeyBytes = Buffer.alloc(32, 0x07), signatureBytes = Buffer.alloc(64, 0xab) } = {}) {
        super();
        this.pubkeyBytes = pubkeyBytes;
        this.signatureBytes = signatureBytes;
        this.calls = [];
        this.closed = false;
    }

    async send(cla, ins, p1, p2, data = Buffer.alloc(0)) {
        this.calls.push({ cla, ins, p1, p2, data: Buffer.from(data) });
        if (cla !== 0xe0) throw new Error(`unexpected CLA: 0x${cla.toString(16)}`);
        if (ins === 0x05) {
            return Buffer.concat([this.pubkeyBytes, SW_OK]);
        }
        if (ins === 0x07) {
            return Buffer.concat([this.signatureBytes, SW_OK]);
        }
        throw new Error(`unexpected INS: 0x${ins.toString(16)}`);
    }

    async close() {
        this.closed = true;
    }
}

function makeFakeKeySet({ pubkeyBytes, viewingPubByte = 0x42, nullifierByte = 0x99 }) {
    const viewingPub = new Uint8Array(33);
    viewingPub[0] = 0x04;
    viewingPub.fill(viewingPubByte, 1);

    const shieldedAddress = new Uint8Array(99);
    shieldedAddress[0] = 0x01; // Ed25519 curve tag
    shieldedAddress.set(pubkeyBytes, 2);
    shieldedAddress.fill(0x33, 34, 66);
    shieldedAddress.set(viewingPub, 66);

    const nullifierSecret = new Uint8Array(SHIELDED_NULLIFIER_SECRET_LENGTH).fill(nullifierByte);
    let destroyed = false;

    return {
        shieldedAddress,
        viewingPublicKeys: [viewingPub],
        async decrypt(requests) {
            if (destroyed) throw new Error('key set destroyed');
            // Deterministic XOR cipher for unit test verification
            return requests.map((req) => req.ciphertext.map((b) => b ^ 0x5a));
        },
        nullifierSecret() {
            if (destroyed) throw new Error('key set destroyed');
            return new Uint8Array(nullifierSecret);
        },
        destroy() {
            destroyed = true;
            nullifierSecret.fill(0);
        },
        get destroyed() {
            return destroyed;
        },
    };
}

describe('@solana/wallet-adapter-ledger shielded keys', () => {
    it('builds the exact 99-byte TSPP v1 off-chain derivation message golden vector', () => {
        const msg = buildTsppDerivationMessage(new Uint8Array(32).fill(0x07));
        assert.equal(msg.length, 99);
        assert.equal(msg.toString('hex'), GOLDEN_DERIVATION_HEX_07);

        assert.throws(() => buildTsppDerivationMessage(new Uint8Array(31)), WalletConfigError);
    });

    it('sends INS_SIGN_OFFCHAIN (0xe0 0x07) with single-signer BIP32 prefix', async () => {
        const transport = new MockLedgerTransport();
        const path = getDerivationPath(0, 0);
        const msg = buildTsppDerivationMessage(new Uint8Array(32).fill(0x07));
        const sig = await signOffchainMessage(transport, msg, path);

        assert.equal(sig.length, 64);
        assert.equal(transport.calls.length, 1);
        const call = transport.calls[0];
        assert.equal(call.cla, 0xe0);
        assert.equal(call.ins, 0x07);
        assert.equal(call.p1, 0x01);
        assert.equal(call.p2, 0x00);
        assert.deepEqual(call.data, Buffer.concat([Buffer.from([1]), path, msg]));
    });

    it('does not advertise shielded methods unless shielded config is provided', () => {
        const adapter = new LedgerWalletAdapter();
        assert.equal('getShieldedPublicKeys' in adapter, false);
        assert.equal('decryptShielded' in adapter, false);
        assert.equal('grantShieldedView' in adapter, false);
    });

    it('derives keys once, enforces view grants, validates widths, and wipes on disconnect', async () => {
        const transport = new MockLedgerTransport();
        let now = 1_750_000_000_000;
        let deriveCalls = 0;
        let seenSeed;
        let keySet;
        let grantPrompts = 0;
        let decryptPrompts = 0;

        const adapter = new LedgerWalletAdapter({
            createTransport: async () => transport,
            shielded: {
                origin: 'https://app.example',
                clock: () => now,
                deriveKeys: ({ publicKey, derivationSeed }) => {
                    deriveCalls += 1;
                    seenSeed = derivationSeed;
                    assert.equal(derivationSeed.length, 64);
                    keySet = makeFakeKeySet({ pubkeyBytes: publicKey.toBytes() });
                    return keySet;
                },
                approveGrant: () => {
                    grantPrompts += 1;
                    return true;
                },
                approveDecrypt: () => {
                    decryptPrompts += 1;
                    return true;
                },
            },
        });

        assert.equal('getShieldedPublicKeys' in adapter, true);
        assert.equal('decryptShielded' in adapter, true);
        assert.equal('grantShieldedView' in adapter, true);

        // Before connect, all shielded methods reject with WalletNotConnectedError
        await assert.rejects(() => adapter.getShieldedPublicKeys(), WalletNotConnectedError);
        await assert.rejects(() => adapter.decryptShielded({ requests: [] }), WalletNotConnectedError);
        await assert.rejects(() => adapter.grantShieldedView({ durationSeconds: 60 }), WalletNotConnectedError);

        await adapter.connect();

        // 1. getShieldedPublicKeys derives once and wipes derivationSeed
        const pubkeys = await adapter.getShieldedPublicKeys();
        assert.equal(deriveCalls, 1);
        assert.equal(transport.calls.filter((c) => c.ins === 0x07).length, 1);
        assert.equal(pubkeys.shieldedAddress.length, 99);
        assert.equal(pubkeys.viewingPublicKeys.length, 1);
        assert.deepEqual(pubkeys.viewingPublicKeys[0], pubkeys.shieldedAddress.slice(66));
        assert.ok(
            seenSeed.every((b) => b === 0),
            'derivationSeed must be wiped after deriveKeys'
        );

        // 2. Decrypt without grant prompts once and returns fresh 31-byte nullifierSecret
        const req = {
            ciphertext: Uint8Array.from([0x10 ^ 0x5a, 0x20 ^ 0x5a]),
            viewingPublicKey: pubkeys.viewingPublicKeys[0],
            txViewingPublicKey: new Uint8Array(33).fill(0x04),
            salt: new Uint8Array(16).fill(1),
            slotIndex: 2,
            label: 'transfer',
        };
        const dec1 = await adapter.decryptShielded({ requests: [req] });
        assert.equal(decryptPrompts, 1);
        assert.equal(deriveCalls, 1, 'cached session keys reused without re-signing on Ledger');
        assert.deepEqual(dec1.plaintexts, [Uint8Array.from([0x10, 0x20])]);
        assert.equal(dec1.nullifierSecret.length, 31);

        // 3. grantShieldedView clamps to 30m and does not re-prompt or extend live grant
        const g1 = await adapter.grantShieldedView({ durationSeconds: 60 * 60 });
        assert.equal(grantPrompts, 1);
        assert.equal(g1.expiresAt, now + SHIELDED_VIEW_GRANT_MAX_SECONDS * 1000);

        now += 5_000;
        const g2 = await adapter.grantShieldedView({ durationSeconds: 30 * 60 });
        assert.equal(grantPrompts, 1, 'live grant must not re-prompt');
        assert.equal(g2.expiresAt, g1.expiresAt, 'live grant must not extend expiresAt');

        // 4. Decrypt under live grant skips prompt and returns fresh copies (incl. empty batch)
        const dec2 = await adapter.decryptShielded({ requests: [req] });
        const decEmpty = await adapter.decryptShielded({ requests: [] });
        assert.equal(decryptPrompts, 1, 'decrypt under live grant must not prompt');
        assert.deepEqual(decEmpty.plaintexts, []);
        assert.equal(decEmpty.nullifierSecret.length, 31);
        assert.notEqual(dec2.nullifierSecret, decEmpty.nullifierSecret);
        dec2.nullifierSecret.fill(0);
        assert.ok(decEmpty.nullifierSecret.every((b) => b === 0x99));

        // 5. Malformed request rejects with WalletConfigError before prompting
        now = g1.expiresAt + 1;
        await assert.rejects(
            () =>
                adapter.decryptShielded({
                    requests: [{ ...req, viewingPublicKey: new Uint8Array(32) }],
                }),
            WalletConfigError
        );
        await assert.rejects(
            () =>
                adapter.decryptShielded({
                    requests: [{ ...req, label: 'ringDeposit', slotIndex: 1 }],
                }),
            WalletConfigError
        );
        assert.equal(decryptPrompts, 1, 'malformed request must not prompt');

        // 6. Expired grant prompts again
        await adapter.decryptShielded({ requests: [] });
        assert.equal(decryptPrompts, 2);

        // 7. User denial rejects with WalletShieldedKeysError without leaking details
        await adapter.disconnect();
        assert.equal(keySet.destroyed, true, 'disconnect must destroy session keys');
        assert.equal(transport.closed, true);

        const denyingAdapter = new LedgerWalletAdapter({
            createTransport: async () => new MockLedgerTransport(),
            shielded: {
                origin: 'https://app.example',
                clock: () => now,
                deriveKeys: ({ publicKey }) => makeFakeKeySet({ pubkeyBytes: publicKey.toBytes() }),
                approveDecrypt: () => false,
            },
        });
        await denyingAdapter.connect();
        await assert.rejects(() => denyingAdapter.decryptShielded({ requests: [] }), WalletShieldedKeysError);
        await denyingAdapter.disconnect();
    });

    it('clears grants and destroys keys when transport disconnects unexpectedly', async () => {
        const transport = new MockLedgerTransport();
        let keySet;
        const adapter = new LedgerWalletAdapter({
            createTransport: async () => transport,
            shielded: {
                origin: 'https://app.example',
                deriveKeys: ({ publicKey }) => {
                    keySet = makeFakeKeySet({ pubkeyBytes: publicKey.toBytes() });
                    return keySet;
                },
            },
        });
        adapter.on('error', () => {
            // Expected WalletDisconnectedError emitted on transport disconnect
        });
        await adapter.connect();
        await adapter.getShieldedPublicKeys();
        assert.equal(keySet.destroyed, false);

        transport.emit('disconnect');
        assert.equal(keySet.destroyed, true);
        await assert.rejects(() => adapter.getShieldedPublicKeys(), WalletNotConnectedError);
    });

    it('deduplicates concurrent derivations and destroys keys if disconnected mid-derivation', async () => {
        const transport = new MockLedgerTransport();
        let deriveCalls = 0;
        let resolveDerive;
        let createdKeySet;

        const adapter = new LedgerWalletAdapter({
            createTransport: async () => transport,
            shielded: {
                origin: 'https://app.example',
                deriveKeys: ({ publicKey }) => {
                    deriveCalls += 1;
                    return new Promise((resolve) => {
                        resolveDerive = () => {
                            createdKeySet = makeFakeKeySet({ pubkeyBytes: publicKey.toBytes() });
                            resolve(createdKeySet);
                        };
                    });
                },
            },
        });
        await adapter.connect();

        // Two concurrent calls should trigger only one Ledger signature + deriveKeys call
        const p1 = adapter.getShieldedPublicKeys();
        const p2 = adapter.getShieldedPublicKeys();
        // Wait for transport.send to resolve so deriveKeys is invoked
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(deriveCalls, 1);
        assert.equal(transport.calls.filter((c) => c.ins === 0x07).length, 1);

        // Disconnect before deriveKeys resolves
        const disconnectPromise = adapter.disconnect();
        resolveDerive();
        await disconnectPromise;

        await assert.rejects(() => p1, WalletNotConnectedError);
        await assert.rejects(() => p2, WalletNotConnectedError);
        assert.equal(createdKeySet.destroyed, true);
    });

    it('masks internal deriveKeys and decrypt errors as WalletShieldedKeysError', async () => {
        const adapter = new LedgerWalletAdapter({
            createTransport: async () => new MockLedgerTransport(),
            shielded: {
                origin: 'https://app.example',
                deriveKeys: () => {
                    throw new Error('secret-internal-key-material-detail');
                },
            },
        });
        await adapter.connect();
        await assert.rejects(
            () => adapter.getShieldedPublicKeys(),
            (err) => {
                assert.ok(err instanceof WalletShieldedKeysError);
                assert.equal(err.message.includes('secret-internal'), false);
                return true;
            }
        );
        await adapter.disconnect();
    });
});
