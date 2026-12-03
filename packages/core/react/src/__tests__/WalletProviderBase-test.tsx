/**
 * @jest-environment jsdom
 */

'use strict';

import {
    type Adapter,
    BaseWalletAdapter,
    WalletAccountError,
    WalletError,
    type WalletName,
    WalletNotConnectedError,
    WalletNotReadyError,
    WalletReadyState,
} from '@solana/wallet-adapter-base';
import { PublicKey } from '@solana/web3.js';
import React, { act, createRef, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import { useWallet, type WalletContextState } from '../useWallet.js';
import { WalletProviderBase, type WalletProviderBaseProps } from '../WalletProviderBase.js';

type TestRefType = {
    getWalletContextState(): WalletContextState;
};

const TestComponent = forwardRef(function TestComponentImpl(_props, ref) {
    const wallet = useWallet();
    useImperativeHandle(
        ref,
        () => ({
            getWalletContextState() {
                return wallet;
            },
        }),
        [wallet]
    );
    return null;
});

describe('WalletProviderBase', () => {
    let ref: React.RefObject<TestRefType | null>;
    let root: ReturnType<typeof createRoot>;
    let container: HTMLElement;
    let fooWalletAdapter: MockWalletAdapter;
    let barWalletAdapter: MockWalletAdapter;
    let bazWalletAdapter: MockWalletAdapter;
    let adapters: Adapter[];
    let isUnloading: React.MutableRefObject<boolean>;

    function renderTest(
        props: Omit<
            WalletProviderBaseProps,
            'children' | 'wallets' | 'isUnloadingRef' | 'onConnectError' | 'onSelectWallet'
        >
    ) {
        act(() => {
            root.render(
                <WalletProviderBase
                    wallets={adapters}
                    isUnloadingRef={isUnloading}
                    onConnectError={jest.fn()}
                    onSelectWallet={jest.fn()}
                    {...props}
                >
                    <TestComponent ref={ref} />
                </WalletProviderBase>
            );
        });
    }

    abstract class MockWalletAdapter extends BaseWalletAdapter {
        connectionPromise: null | Promise<void> = null;
        disconnectionPromise: null | Promise<void> = null;
        connectedValue = false;
        get connected() {
            return this.connectedValue;
        }
        readyStateValue: WalletReadyState = WalletReadyState.Installed;
        get readyState() {
            return this.readyStateValue;
        }
        connecting = false;
        connect = jest.fn(async () => {
            this.connecting = true;
            if (this.connectionPromise) {
                await this.connectionPromise;
            }
            this.connecting = false;
            this.connectedValue = true;
            act(() => {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                this.emit('connect', this.publicKey!);
            });
        });
        disconnect = jest.fn(async () => {
            this.connecting = false;
            if (this.disconnectionPromise) {
                await this.disconnectionPromise;
            }
            this.connectedValue = false;
            act(() => {
                this.emit('disconnect');
            });
        });
        sendTransaction = jest.fn();
        supportedTransactionVersions = null;
    }
    class FooWalletAdapter extends MockWalletAdapter {
        name = 'FooWallet' as WalletName<'FooWallet'>;
        url = 'https://foowallet.com';
        icon = 'foo.png';
        publicKey = new PublicKey('Foo11111111111111111111111111111111111111111');
    }
    class BarWalletAdapter extends MockWalletAdapter {
        name = 'BarWallet' as WalletName<'BarWallet'>;
        url = 'https://barwallet.com';
        icon = 'bar.png';
        publicKey = new PublicKey('Bar11111111111111111111111111111111111111111');
    }
    class BazWalletAdapter extends MockWalletAdapter {
        name = 'BazWallet' as WalletName<'BazWallet'>;
        url = 'https://bazwallet.com';
        icon = 'baz.png';
        publicKey = new PublicKey('Baz11111111111111111111111111111111111111111');
    }

    beforeEach(() => {
        jest.resetAllMocks();
        container = document.createElement('div');
        document.body.appendChild(container);
        isUnloading = { current: false };
        root = createRoot(container);
        ref = createRef();
        fooWalletAdapter = new FooWalletAdapter();
        barWalletAdapter = new BarWalletAdapter();
        bazWalletAdapter = new BazWalletAdapter();
        adapters = [fooWalletAdapter, barWalletAdapter, bazWalletAdapter];
    });
    afterEach(() => {
        if (root) {
            act(() => {
                root.unmount();
            });
        }
    });
    describe('given a selected wallet', () => {
        beforeEach(async () => {
            fooWalletAdapter.readyStateValue = WalletReadyState.NotDetected;
            renderTest({ adapter: fooWalletAdapter });
            expect(ref.current?.getWalletContextState().wallet?.readyState).toBe(WalletReadyState.NotDetected);
        });
        describe('that then becomes ready', () => {
            beforeEach(() => {
                act(() => {
                    fooWalletAdapter.readyStateValue = WalletReadyState.Installed;
                    fooWalletAdapter.emit('readyStateChange', WalletReadyState.Installed);
                });
            });
            it('sets `ready` to true', () => {
                expect(ref.current?.getWalletContextState().wallet?.readyState).toBe(WalletReadyState.Installed);
            });
        });
        describe('when the wallet disconnects of its own accord', () => {
            beforeEach(() => {
                act(() => {
                    fooWalletAdapter.disconnect();
                });
            });
            it('clears out the state', () => {
                expect(ref.current?.getWalletContextState()).toMatchObject({
                    connected: false,
                    connecting: false,
                    publicKey: null,
                });
            });
        });
        describe('when the wallet disconnects as a consequence of the window unloading', () => {
            beforeEach(() => {
                act(() => {
                    isUnloading.current = true;
                    fooWalletAdapter.disconnect();
                });
            });
            it('should not clear out the state', () => {
                expect(ref.current?.getWalletContextState().wallet?.adapter).toBe(fooWalletAdapter);
                expect(ref.current?.getWalletContextState().publicKey).not.toBeNull();
            });
        });
    });
    describe('given the presence of an unsupported wallet', () => {
        beforeEach(() => {
            bazWalletAdapter.readyStateValue = WalletReadyState.Unsupported;
            renderTest({ adapter: fooWalletAdapter });
        });
        it('filters out the unsupported wallet', () => {
            const adapters = ref.current?.getWalletContextState().wallets.map(({ adapter }) => adapter);
            expect(adapters).not.toContain(bazWalletAdapter);
        });
    });
    describe('when auto connect is disabled', () => {
        beforeEach(() => {
            renderTest({ onAutoConnectRequest: undefined, adapter: fooWalletAdapter });
        });
        it('`autoConnect` is `false` on state', () => {
            expect(ref.current?.getWalletContextState().autoConnect).toBe(false);
        });
    });
    describe('and auto connect is enabled', () => {
        let onAutoConnectRequest: jest.Mock;
        beforeEach(() => {
            onAutoConnectRequest = jest.fn();
            fooWalletAdapter.readyStateValue = WalletReadyState.NotDetected;
            renderTest({ adapter: fooWalletAdapter, onAutoConnectRequest });
        });
        it('`autoConnect` is `true` on state', () => {
            expect(ref.current?.getWalletContextState().autoConnect).toBe(true);
        });
        describe('before the adapter is ready', () => {
            it('does not call `connect` on the adapter', () => {
                expect(fooWalletAdapter.connect).not.toHaveBeenCalled();
            });
            describe('once the adapter becomes ready', () => {
                beforeEach(async () => {
                    await act(async () => {
                        fooWalletAdapter.readyStateValue = WalletReadyState.Installed;
                        fooWalletAdapter.emit('readyStateChange', WalletReadyState.Installed);
                        await Promise.resolve(); // Flush all promises in effects after calling `select()`.
                    });
                });
                it('calls `onAutoConnectRequest`', () => {
                    expect(onAutoConnectRequest).toHaveBeenCalledTimes(1);
                });
                describe('when switching to another adapter', () => {
                    beforeEach(async () => {
                        jest.clearAllMocks();
                        renderTest({ adapter: barWalletAdapter, onAutoConnectRequest });
                    });
                    it('calls `onAutoConnectRequest` despite having called it once before on the old adapter', () => {
                        expect(onAutoConnectRequest).toHaveBeenCalledTimes(1);
                    });
                });
                describe('once the adapter connects', () => {
                    beforeEach(async () => {
                        await act(async () => {
                            await fooWalletAdapter.connect();
                        });
                    });
                    describe('then disconnects', () => {
                        beforeEach(async () => {
                            jest.clearAllMocks();
                            await act(async () => {
                                await fooWalletAdapter.disconnect();
                            });
                        });
                        it('does not make a second attempt to auto connect', () => {
                            expect(onAutoConnectRequest).not.toHaveBeenCalled();
                        });
                    });
                });
            });
        });
    });
    describe('custom error handler', () => {
        const errorToEmit = new WalletError();
        let onError: jest.Mock;
        beforeEach(async () => {
            onError = jest.fn();
            renderTest({ adapter: fooWalletAdapter, onError });
        });
        it('gets called in response to adapter errors', () => {
            act(() => {
                fooWalletAdapter.emit('error', errorToEmit);
            });
            expect(onError).toBeCalledWith(errorToEmit, fooWalletAdapter);
        });
        it('does not get called if the window is unloading', () => {
            const errorToEmit = new WalletError();
            act(() => {
                isUnloading.current = true;
                fooWalletAdapter.emit('error', errorToEmit);
            });
            expect(onError).not.toBeCalled();
        });
        describe('when a wallet is connected', () => {
            beforeEach(async () => {
                await act(() => {
                    ref.current?.getWalletContextState().connect();
                });
                expect(ref.current?.getWalletContextState()).toMatchObject({
                    connected: true,
                });
            });
            describe('then the `onError` function changes', () => {
                beforeEach(async () => {
                    const differentOnError = jest.fn(); /* Some function, different from the one above */
                    renderTest({ adapter: fooWalletAdapter, onError: differentOnError });
                });
                it('does not cause state to be cleared when it changes', () => {
                    // Regression test for https://github.com/anza-xyz/wallet-adapter/issues/636
                    expect(ref.current?.getWalletContextState()).toMatchObject({
                        connected: true,
                    });
                });
            });
        });
    });
    describe('connect()', () => {
        describe('given an adapter that is not ready', () => {
            beforeEach(async () => {
                window.open = jest.fn();
                fooWalletAdapter.readyStateValue = WalletReadyState.NotDetected;
                renderTest({ adapter: fooWalletAdapter });
                expect(ref.current?.getWalletContextState().wallet?.readyState).toBe(WalletReadyState.NotDetected);
                act(() => {
                    expect(ref.current?.getWalletContextState().connect()).rejects.toThrow();
                });
            });
            it("opens the wallet's URL in a new window", () => {
                expect(window.open).toBeCalledWith('https://foowallet.com', '_blank');
            });
            it('throws a `WalletNotReady` error', () => {
                act(() => {
                    expect(ref.current?.getWalletContextState().connect()).rejects.toThrow(new WalletNotReadyError());
                });
            });
        });
        describe('given an adapter that is ready', () => {
            let commitConnection: () => void;
            beforeEach(async () => {
                renderTest({ adapter: fooWalletAdapter });
                fooWalletAdapter.connectionPromise = new Promise<void>((resolve) => {
                    commitConnection = resolve;
                });
                await act(() => {
                    ref.current?.getWalletContextState().connect();
                });
            });
            it('calls connect on the adapter', () => {
                expect(fooWalletAdapter.connect).toHaveBeenCalled();
            });
            it('updates state tracking variables appropriately', () => {
                expect(ref.current?.getWalletContextState()).toMatchObject({
                    connected: false,
                    connecting: true,
                });
            });
            describe('once connected', () => {
                beforeEach(async () => {
                    await act(() => {
                        commitConnection();
                    });
                });
                it('updates state tracking variables appropriately', () => {
                    expect(ref.current?.getWalletContextState()).toMatchObject({
                        connected: true,
                        connecting: false,
                    });
                });
            });
        });
    });
    describe('disconnect()', () => {
        describe('when there is already an adapter supplied', () => {
            let commitDisconnection: () => void;
            beforeEach(async () => {
                window.open = jest.fn();
                renderTest({ adapter: fooWalletAdapter });
                await act(() => {
                    ref.current?.getWalletContextState().connect();
                });
                fooWalletAdapter.disconnectionPromise = new Promise<void>((resolve) => {
                    commitDisconnection = resolve;
                });
                await act(() => {
                    ref.current?.getWalletContextState().disconnect();
                });
            });
            it('updates state tracking variables appropriately', () => {
                expect(ref.current?.getWalletContextState()).toMatchObject({
                    connected: true,
                });
            });
            describe('once disconnected', () => {
                beforeEach(async () => {
                    await act(() => {
                        commitDisconnection();
                    });
                });
                it('clears out the state', () => {
                    expect(ref.current?.getWalletContextState()).toMatchObject({
                        connected: false,
                        connecting: false,
                        publicKey: null,
                    });
                });
            });
        });
    });
    describe.each([
        ['getPublicKeys', 'getPrivacyRingsPublicKeys', []],
        ['decryptUtxos', 'decryptPrivacyRingsUtxos', [{ requests: [] }]],
        ['grantView', 'grantPrivacyRingsView', [{ durationSeconds: 30 * 60 }]],
    ] as const)('privacyRingsKeys.%s()', (method, adapterMethod, args) => {
        function privacyRingsKeys() {
            return ref.current?.getWalletContextState().privacyRingsKeys;
        }
        function getMethod() {
            return privacyRingsKeys()?.[method] as ((...args: readonly unknown[]) => Promise<unknown>) | undefined;
        }
        function installAdapter(call: ReturnType<typeof jest.fn> = jest.fn()) {
            Object.assign(fooWalletAdapter, {
                getPrivacyRingsPublicKeys: jest.fn(),
                decryptPrivacyRingsUtxos: jest.fn(),
                grantPrivacyRingsView: jest.fn(),
                [adapterMethod]: call,
            });
            return call;
        }

        it('is undefined for wallets without the capability', () => {
            renderTest({ adapter: fooWalletAdapter });
            expect(privacyRingsKeys()).toBeUndefined();
        });

        it('is undefined when the adapter defines the capability property as undefined', () => {
            Object.assign(fooWalletAdapter, {
                getPrivacyRingsPublicKeys: jest.fn(),
                decryptPrivacyRingsUtxos: jest.fn(),
                grantPrivacyRingsView: jest.fn(),
                [adapterMethod]: undefined,
            });
            renderTest({ adapter: fooWalletAdapter });
            expect(privacyRingsKeys()).toBeUndefined();
        });

        it('exposes the adapter capability after connecting', async () => {
            const output = { result: method };
            const call = installAdapter(jest.fn().mockResolvedValue(output));
            renderTest({ adapter: fooWalletAdapter });
            await act(async () => {
                await fooWalletAdapter.connect();
            });
            await expect(getMethod()?.(...args)).resolves.toEqual(output);
            expect(call).toHaveBeenCalledWith(...args);
        });

        it('resolves the capability again when the wallet switches accounts', async () => {
            renderTest({ adapter: fooWalletAdapter });
            await act(async () => {
                await fooWalletAdapter.connect();
            });
            expect(privacyRingsKeys()).toBeUndefined();
            const nextPublicKey = new PublicKey('Bar11111111111111111111111111111111111111111');
            fooWalletAdapter.publicKey = nextPublicKey;
            installAdapter();
            act(() => {
                fooWalletAdapter.emit('connect', nextPublicKey);
            });
            expect(privacyRingsKeys()).toBeDefined();
        });

        it('rejects a saved callback after disconnect without contacting the wallet', async () => {
            const call = jest.fn();
            const onError = jest.fn();
            installAdapter(call);
            renderTest({ adapter: fooWalletAdapter, onError });
            await act(async () => {
                await fooWalletAdapter.connect();
            });
            const saved = getMethod();
            await act(async () => {
                await fooWalletAdapter.disconnect();
            });
            await expect(saved?.(...args)).rejects.toThrow(WalletNotConnectedError);
            expect(call).not.toHaveBeenCalled();
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it('rejects a saved callback after an account switch without contacting the wallet', async () => {
            const call = jest.fn();
            const onError = jest.fn();
            installAdapter(call);
            renderTest({ adapter: fooWalletAdapter, onError });
            await act(async () => {
                await fooWalletAdapter.connect();
            });
            const saved = getMethod();
            const nextPublicKey = new PublicKey('Bar11111111111111111111111111111111111111111');
            act(() => {
                fooWalletAdapter.publicKey = nextPublicKey;
                fooWalletAdapter.emit('connect', nextPublicKey);
            });
            await expect(saved?.(...args)).rejects.toThrow(WalletAccountError);
            expect(call).not.toHaveBeenCalled();
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it('discards the result if the account switches during the wallet call', async () => {
            const nextPublicKey = new PublicKey('Bar11111111111111111111111111111111111111111');
            const call = jest.fn(async () => {
                fooWalletAdapter.publicKey = nextPublicKey;
                return { result: method };
            });
            installAdapter(call);
            renderTest({ adapter: fooWalletAdapter });
            await act(async () => {
                await fooWalletAdapter.connect();
            });
            await expect(getMethod()?.(...args)).rejects.toThrow(WalletAccountError);
            expect(call).toHaveBeenCalledTimes(1);
        });
    });
    it('forwards version input to getPrivacyRingsPublicKeys', async () => {
        const output = { privacyRingsAddress: new Uint8Array(99), version: 'v0' as const };
        const getPrivacyRingsPublicKeys = jest.fn().mockResolvedValue(output);
        Object.assign(fooWalletAdapter, {
            getPrivacyRingsPublicKeys,
            decryptPrivacyRingsUtxos: jest.fn(),
            grantPrivacyRingsView: jest.fn(),
        });
        renderTest({ adapter: fooWalletAdapter });
        await act(async () => {
            await fooWalletAdapter.connect();
        });
        await expect(
            ref.current?.getWalletContextState().privacyRingsKeys?.getPublicKeys({ version: 'v0' })
        ).resolves.toEqual(output);
        expect(getPrivacyRingsPublicKeys).toHaveBeenCalledWith({ version: 'v0' });
    });
    describe('when there is no adapter supplied', () => {
        beforeEach(() => {
            renderTest({ adapter: null });
        });
        describe('and one becomes supplied', () => {
            beforeEach(() => {
                renderTest({ adapter: fooWalletAdapter });
            });
            it('sets the state tracking variables', () => {
                expect(ref.current?.getWalletContextState()).toMatchObject({
                    wallet: { adapter: fooWalletAdapter, readyState: fooWalletAdapter.readyState },
                    connected: false,
                    connecting: false,
                    publicKey: null,
                });
            });
        });
    });
    describe('when there is already an adapter supplied', () => {
        let commitFooWalletDisconnection: () => void;
        beforeEach(async () => {
            fooWalletAdapter.disconnectionPromise = new Promise<void>((resolve) => {
                commitFooWalletDisconnection = resolve;
            });
            renderTest({ adapter: fooWalletAdapter });
        });
        describe('when you null out the adapter', () => {
            beforeEach(() => {
                renderTest({ adapter: null });
            });
            it('clears out the state', () => {
                expect(ref.current?.getWalletContextState()).toMatchObject({
                    wallet: null,
                    connected: false,
                    connecting: false,
                    publicKey: null,
                });
            });
        });
        describe('and a different adapter becomes supplied', () => {
            beforeEach(async () => {
                renderTest({ adapter: barWalletAdapter });
            });
            it('the adapter of the new wallet should be set in state', () => {
                expect(ref.current?.getWalletContextState().wallet?.adapter).toBe(barWalletAdapter);
            });
            /**
             * Regression test: a race condition in the wallet name setter could result in the
             * wallet reverting back to an old value, depending on the cadence of the previous
             * wallets' disconnect operation.
             */
            describe('then a different one becomes supplied before the first one has disconnected', () => {
                beforeEach(async () => {
                    renderTest({ adapter: bazWalletAdapter });
                    act(() => {
                        commitFooWalletDisconnection();
                    });
                });
                it('the wallet you selected last should be set in state', () => {
                    expect(ref.current?.getWalletContextState().wallet?.adapter).toBe(bazWalletAdapter);
                });
            });
        });
    });
});
