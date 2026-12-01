import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { WalletNotConnectedError, WalletSignMessageError } from '@solana/wallet-adapter-base';
import {
    LedgerWalletAdapter,
    getAppConfiguration,
    getDerivationPath,
    signOffchainMessage,
    supportsOffchainV1,
} from '../lib/esm/index.js';

const SW_OK = Buffer.from([0x90, 0x00]);

class MockLedgerTransport extends EventEmitter {
    constructor({
        pubkeyBytes = Buffer.alloc(32, 0x07),
        signatureBytes = Buffer.alloc(64, 0xab),
        appVersion = [1, 17, 1],
        rejectOffchain = false,
    } = {}) {
        super();
        this.pubkeyBytes = pubkeyBytes;
        this.signatureBytes = signatureBytes;
        this.appVersion = appVersion;
        this.rejectOffchain = rejectOffchain;
        this.calls = [];
        this.closed = false;
    }

    async send(cla, ins, p1, p2, data = Buffer.alloc(0)) {
        this.calls.push({ cla, ins, p1, p2, data: Buffer.from(data) });
        if (cla !== 0xe0) throw new Error(`unexpected CLA: 0x${cla.toString(16)}`);
        if (ins === 0x04) {
            const [major, minor, patch] = this.appVersion;
            return Buffer.concat([Buffer.from([0x00, 0x00, major, minor, patch]), SW_OK]);
        }
        if (ins === 0x05) {
            return Buffer.concat([this.pubkeyBytes, SW_OK]);
        }
        if (ins === 0x07) {
            if (this.rejectOffchain) throw new Error('Conditions not satisfied');
            return Buffer.concat([this.signatureBytes, SW_OK]);
        }
        throw new Error(`unexpected INS: 0x${ins.toString(16)}`);
    }

    async close() {
        this.closed = true;
    }
}

describe('@solana/wallet-adapter-ledger off-chain signing', () => {
    it('queries app configuration (INS 0x04) and checks off-chain v1 support', async () => {
        const transport = new MockLedgerTransport({ appVersion: [1, 17, 1] });
        const config = await getAppConfiguration(transport);
        assert.deepEqual(config, {
            blindSigningEnabled: false,
            pubKeyDisplayMode: 0,
            major: 1,
            minor: 17,
            patch: 1,
            version: '1.17.1',
        });

        assert.equal(supportsOffchainV1({ major: 1, minor: 12 }), false);
        assert.equal(supportsOffchainV1({ major: 1, minor: 14 }), false);
        assert.equal(supportsOffchainV1({ major: 1, minor: 15 }), false);
        assert.equal(supportsOffchainV1({ major: 1, minor: 16 }), true);
        assert.equal(supportsOffchainV1({ major: 1, minor: 17 }), true);
        assert.equal(supportsOffchainV1({ major: 2, minor: 0 }), true);
    });

    it('sends INS_SIGN_OFFCHAIN (0xe0 0x07) with single-signer BIP32 prefix', async () => {
        const transport = new MockLedgerTransport();
        const path = getDerivationPath(0, 0);
        const message = Uint8Array.from([0xff, 0x73, 0x6f, 0x6c]);
        const sig = await signOffchainMessage(transport, message, path);

        assert.equal(sig.length, 64);
        assert.equal(transport.calls.length, 1);
        const call = transport.calls[0];
        assert.equal(call.cla, 0xe0);
        assert.equal(call.ins, 0x07);
        assert.equal(call.p1, 0x01);
        assert.equal(call.p2, 0x00);
        assert.deepEqual(call.data, Buffer.concat([Buffer.from([1]), path, Buffer.from(message)]));
    });

    it('exposes getAppConfiguration and signOffchainMessage on LedgerWalletAdapter', async () => {
        const transport = new MockLedgerTransport({ appVersion: [1, 17, 1] });
        const adapter = new LedgerWalletAdapter({
            createTransport: async () => transport,
        });
        adapter.on('error', () => {});

        await assert.rejects(() => adapter.getAppConfiguration(), WalletNotConnectedError);
        await assert.rejects(() => adapter.signOffchainMessage(new Uint8Array([1, 2, 3])), WalletNotConnectedError);

        await adapter.connect();

        const config = await adapter.getAppConfiguration();
        assert.equal(config.version, '1.17.1');

        const message = Uint8Array.from([0xff, 0x01, 0x02]);
        const sig = await adapter.signOffchainMessage(message);
        assert.ok(sig instanceof Uint8Array);
        assert.equal(sig.length, 64);

        await adapter.disconnect();
        assert.equal(transport.closed, true);
    });

    it('wraps transport errors from signOffchainMessage in WalletSignMessageError', async () => {
        const adapter = new LedgerWalletAdapter({
            createTransport: async () => new MockLedgerTransport({ rejectOffchain: true }),
        });
        adapter.on('error', () => {});

        await adapter.connect();
        await assert.rejects(() => adapter.signOffchainMessage(new Uint8Array([1])), WalletSignMessageError);
        await adapter.disconnect();
    });
});
